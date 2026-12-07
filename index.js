const { Client, Events, GatewayIntentBits, REST, Routes, ChannelType } = require("discord.js")
require("dotenv/config")
const mongoose = require("mongoose")

// ── Environment validation ─────────────────────────────────────────────────────
const REQUIRED_ENV = ["BOT_TOKEN"]
const missingEnv = REQUIRED_ENV.filter(k => !process.env[k])
if (missingEnv.length) {
    console.error(`❌ Missing required environment variables: ${missingEnv.join(", ")}`)
    process.exit(1)
}

async function connectDatabase() {
    if (!process.env.MONGO_URI) {
        if (process.env.NODE_ENV === "production" || process.env.RAILWAY_ENVIRONMENT_ID) throw new Error("MONGO_URI is required for deployed operation")
        console.warn("MONGO_URI not set; using local fallback storage")
        return
    }
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 })
    console.log("MongoDB connected")
}

// ── Optional feature availability ─────────────────────────────────────────────
if (!process.env.HF_TOKEN) {
    console.warn("⚠️  HF_TOKEN not set — !imagine and !meme commands will be disabled")
}
if (!process.env.DISCORD_REDIRECT_URI) {
    console.warn("⚠️  DISCORD_REDIRECT_URI not set — dashboard OAuth login will not work")
}

const { callAI, getStatus: getAIStatus } = require("./utils/ai")
const { getUserMemory, appendUserMemory, cleanupMemory } = require("./utils/memory")
require("./utils/antiSpam") // side-effect: registers the 30s messageLog cleanup interval
const { getUser, saveEconomy, addXP, incrementStat, updateQuestProgress } = require("./utils/economy")
const { checkRateLimit } = require("./utils/cooldowns")
const { getProfile } = require("./utils/profiles")
const { isChannelAllowed, getServerConfig, saveConfig } = require("./utils/serverConfig")
const { normalizeControlConfig, isCommandEnabled } = require("./utils/dashboardControl")
const { startWebhookServer, stopWebhookServer, setClient } = require("./webhook")
const { setClient: setModLogClient } = require("./utils/modlog")
const { runAutoMod } = require("./utils/automod")
const { sendSafe, replySafe } = require("./utils/mentionSanitizer")
const { sanitizeUserInput, sanitizeAIOutput, sanitizeName } = require("./utils/sanitizer")
const { buildSystemPrompt } = require("./utils/prompts")
const { getUserPersonality } = require("./utils/personalities")
const { extractAndStoreMemories, buildMemoryContext } = require("./utils/longTermMemory")
const { needsDiscordContext, buildDiscordContext } = require("./utils/discordContext")
const { trackMessage, trackCommand, startVoiceSession, endVoiceSession, getActivity } = require("./utils/activityTracker")
const { formatError } = require("./utils/errorFormatter")
const logger = require("./utils/logger")
const log = logger.child("Index")
const { loadCommands, dispatchCommand } = require("./handlers/commandLoader")
const { registerEvent } = require("./handlers/eventLoader")
const { createDeliveryGate } = require("./utils/deliveryGate")
const { registerConfiguredCommands, basicInvitePermissions } = require("./utils/commandRegistration")
const messageDeliveries = createDeliveryGate()
const interactionDeliveries = createDeliveryGate()
const moderationCmd = require("./commands/moderation")
const { sendWelcome, getWelcome } = require("./utils/welcome")
const { getAutorole } = require("./utils/autorole")

const RAGE_TRIGGERS = ["randi"]
const MODERATION_SLASH_COMMANDS = new Set([
    "warn", "warnings", "clearwarns", "mute", "unmute", "kick", "ban",
    "welcome", "autorole",
])
const LEVELING_SLASH_COMMANDS = new Set(["rank", "levels", "leveling"])

// Load all command modules once at startup
const commandModules = loadCommands()

let memoryCleanupTimer
let shutdownPromise
let shuttingDown = false
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildModeration,
        GatewayIntentBits.GuildInvites,
        GatewayIntentBits.GuildExpressions,
    ]
})

if (process.env.CURSED_MUSIC_ENABLED === "true") {
    try { client.cursedMusic = require("./music/runtime").createMusic(client, process.env, log) }
    catch { log.error("Music configuration invalid; other bot features remain available. Check the staging node settings.") }
}

registerEvent(client, Events.ClientReady, async (clientUser) => {
    console.log(`Logged in as ${clientUser.user.tag}`)
    console.log(`Serving ${clientUser.guilds.cache.size} server(s)`)

    const ai = getAIStatus()
    console.log(`AI: Groq=${ai.groqConfigured} | Gemini=${ai.geminiConfigured}`)

    const inviteLink = `https://discord.com/oauth2/authorize?client_id=${clientUser.user.id}&permissions=${basicInvitePermissions}&scope=bot%20applications.commands`
    log.info(`Bot invitation (basic messaging permissions): ${inviteLink}`)
    setModLogClient(client)

    if (client.cursedMusic) client.cursedMusic.init().catch(() => log.error("Music audio initialization failed"))

    try {
        const result = await registerConfiguredCommands({
            env: process.env,
            applicationId: clientUser.user.id,
            commands: client.cursedMusic ? [...moderationCmd.commands, ...require("./commands/music").commands] : moderationCmd.commands,
            createRest: () => new REST({ version: "10" }).setToken(process.env.BOT_TOKEN),
            routes: Routes,
        })
        log.info(`Slash-command registration: ${result.mode} (${result.count} commands)`)
    } catch {
        log.error("Slash-command registration failed; check configured scope")
    }

    if (shuttingDown) return
    cleanupMemory()
    memoryCleanupTimer = setInterval(cleanupMemory, 60 * 60 * 1000)
    memoryCleanupTimer.unref?.()
    log.info("Startup cleanup complete. Periodic cleanup intervals registered.")
}, true)

registerEvent(client, Events.GuildCreate, async (guild) => {
    log.info(`Joined new server: ${guild.name} (${guild.memberCount} members)`)

    try {
        const { data } = getServerConfig(guild.id)
        saveConfig(data)
    } catch (err) {
        log.error(`Failed to initialize server config for ${guild.id}: ${err.message}`)
    }

    const channel = guild.systemChannel
        || guild.channels.cache.find(c => c.isTextBased() && c.permissionsFor(guild.members.me)?.has("SendMessages"))
    if (channel) {
        await sendSafe(channel,
            "**CURSED is ready.**\n" +
            "Use `!help` to view commands. Admins can use `!addchannel` to restrict bot channels."
        ).catch(() => {})
    }
})

registerEvent(client, Events.GuildMemberAdd, async (member) => {
    const rawConfig = getServerConfig(member.guild.id).config

    const { autoroleId } = getAutorole(member.guild.id)
    const roleToAdd = autoroleId || process.env.DEFAULT_ROLE_ID || null
    let assignedRoleId = null
    if (roleToAdd) {
        try {
            await member.roles.add(roleToAdd)
            assignedRoleId = roleToAdd
        } catch (err) {
            log.warn(`[${member.guild.name}] Autorole ${roleToAdd} was not assigned: ${err.message}`)
        }
    }

    // An explicit dashboard or slash-command disable must not fall back to the
    // default AI welcome.
    if (rawConfig.welcomeEnabled === false) return

    const welcomeConfig = getWelcome(member.guild.id)
    if (welcomeConfig.welcomeChannelId) {
        const welcomeArgs = [member, welcomeConfig, callAI]
        if (assignedRoleId) welcomeArgs.push(assignedRoleId)
        sendWelcome(...welcomeArgs).catch(err =>
            log.error(`[Welcome] Error: ${err.message}`)
        )
    } else {
        const channel = member.guild.systemChannel
            || member.guild.channels.cache.find(c => c.isTextBased() && c.permissionsFor(member.guild.members.me)?.has("SendMessages"))
        if (!channel) return

        const name = sanitizeName(member.displayName || member.user.username)
        try {
            const result = await callAI([
                {
                    role: "system",
                    content: "You are CURSED, a Discord bot. Welcome new members warmly but roast them gently. Keep it to 2-3 sentences, funny but not mean. Never use @mentions or Discord IDs."
                },
                { role: "user", content: `Welcome this new member: ${name}` }
            ], { maxTokens: 150 })
            const safeWelcome = sanitizeAIOutput(result.content)
            await sendSafe(channel, `👋 **Welcome, ${name}!** ${safeWelcome}`)
        } catch {
            await sendSafe(channel, `👋 **Welcome to the server, ${name}!** CURSED is watching you. 👀`)
        }
    }
})

registerEvent(client, Events.VoiceStateUpdate, (oldState, newState) => {
    const guildId = newState.guild.id
    client.cursedMusic?.voiceState(guildId)
    const userId = newState.member?.user?.bot ? null : (newState.id || oldState.id)
    if (!userId) return

    const joinedChannel = !oldState.channelId && newState.channelId
    const leftChannel = oldState.channelId && !newState.channelId
    const switchedChannel = oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId

    if (joinedChannel) {
        startVoiceSession(guildId, userId)
    } else if (leftChannel) {
        endVoiceSession(guildId, userId).catch(err =>
            log.error(`endVoiceSession (leave) failed: ${err.message}`)
        )
    } else if (switchedChannel) {
        endVoiceSession(guildId, userId).catch(err =>
            log.error(`endVoiceSession (switch) failed: ${err.message}`)
        )
        startVoiceSession(guildId, userId)
    }
})

registerEvent(client, Events.InteractionCreate, async (interaction) => {
    if (shuttingDown) return
    const delivery = await interactionDeliveries.run(interaction.id, async () => {
    try {
        if (interaction.inGuild() && interaction.isChatInputCommand()) {
            const control = normalizeControlConfig(getServerConfig(interaction.guildId).config)
            const slashName = `/${interaction.commandName}`
            const levelingDisabled = LEVELING_SLASH_COMMANDS.has(interaction.commandName)
                && control.disabledModules.includes("leveling")
            const moderationDisabled = MODERATION_SLASH_COMMANDS.has(interaction.commandName)
                && !control.moderationCommandsEnabled

            if (!isCommandEnabled(control, slashName) || levelingDisabled || moderationDisabled) {
                await interaction.reply({
                    content: "That command is disabled in this server.",
                    ephemeral: true,
                    allowedMentions: { parse: [], users: [], roles: [], repliedUser: false },
                }).catch(() => {})
                return
            }
        }

        if (client.cursedMusic && await require("./commands/music").handleInteraction(interaction)) return
        await moderationCmd.handleInteraction(interaction)
    } catch (err) {
        console.error("Interaction error:", err.message)
        const reply = { content: "Unable to process that command. Please try again.", ephemeral: true }
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp(reply).catch(() => {})
        } else {
            await interaction.reply(reply).catch(() => {})
        }
    }
    })
    if (delivery.reason === "capacity") log.warn("Interaction delivery capacity exceeded")
})

registerEvent(client, Events.MessageCreate, async (message) => {
    if (message.author.bot) return
    if (!message.guild || shuttingDown) return
    const delivery = await messageDeliveries.run(message.id, async () => {

    const guildId = message.guild.id
    const channelId = message.channel.id
    const control = normalizeControlConfig(getServerConfig(guildId).config)

    try {
        if (await runAutoMod(message)) return
    } catch (err) {
        log.error(`runAutoMod failed: ${err.message}`, { stack: err.stack, guildId, channelId })
    }

    try {
        if (await moderationCmd.handlePrefixCommand(message)) return
    } catch (err) {
        log.error(`handlePrefixCommand failed: ${err.message}`, { stack: err.stack, guildId, channelId })
        await replySafe(message, "Unable to process that command. Please try again.").catch(() => {})
        return
    }

    if (!isChannelAllowed(guildId, channelId)) return

    const senderName = sanitizeName(message.member?.displayName || message.author.username)
    const userId = message.author.id

    trackMessage(guildId, message.author.id).catch(() => {})

    const handled = await dispatchCommand(message, commandModules)
    if (handled) {
        trackCommand(guildId, message.author.id).catch(() => {})
        return
    }

    const botMentioned = message.mentions.users.has(client.user.id)
    const repliedToBot = message.reference?.messageId
        ? await message.fetchReference()
            .then(ref => ref.author.id === client.user.id)
            .catch(() => false)
        : false

    if (!botMentioned && !repliedToBot) return
    if (!control.aiEnabled) {
        await replySafe(message, "⛔ AI chat is disabled in this server.")
        return
    }

    message.channel.sendTyping().catch(() => {})

    const aiInput = botMentioned
        ? message.content.replace(new RegExp(`<@!?${client.user.id}>`, "g"), "").trim()
        : message.content

    if (!aiInput) {
        await replySafe(message, "You called? What do you need?")
        return
    }

    const msgLower = aiInput.toLowerCase()
    const rl = checkRateLimit(userId, {
        limit: control.aiRateLimit,
        windowMs: control.aiRateWindowSeconds * 1000,
        scope: guildId,
    })
    if (!rl.ok) {
        await replySafe(message,
            `⏳ **${senderName}**, slow down! Wait **${rl.remaining}s** before sending another message. 😤`)
        return
    }

    const { safe, sanitized: sanitizedInput } = sanitizeUserInput(aiInput)
    if (!safe) {
        await replySafe(message, `🛡️ Nice try, **${senderName}**. I see what you're doing. 😏`)
        return
    }

    const isRageMode = RAGE_TRIGGERS.some(t => msgLower.includes(t))
    if (isRageMode) log.info("RAGE MODE ACTIVATED")

    const { data: ecoData, user: ecoUser } = getUser(userId, senderName)
    const hasShield = (ecoUser.roastShield || 0) > 0
    if (hasShield) {
        ecoUser.roastShield--
        ecoUser.stats = ecoUser.stats || {}
        ecoUser.stats.shieldUsed = (ecoUser.stats.shieldUsed || 0) + 1
        saveEconomy(ecoData)
    }

    const userProfile = getProfile(userId)
    const personality = await getUserPersonality(userId)
    const memoryContext = control.aiLongTermMemoryEnabled
        ? await buildMemoryContext(userId)
        : ""

    let systemPrompt = buildSystemPrompt({
        personality,
        profileInstruction: userProfile?.personality || null,
        hasShield,
        rageMode: isRageMode,
    }) + memoryContext

    if (control.aiCustomPrompt) {
        systemPrompt += `\n\nSERVER-SPECIFIC INSTRUCTIONS:\n${control.aiCustomPrompt}`
    }

    if (needsDiscordContext(sanitizedInput)) {
        try {
            const selfActivity = await getActivity(guildId, userId)
            const mentionedMember = message.mentions.members?.first()
            const mentionedActivity = (mentionedMember && mentionedMember.id !== userId)
                ? await getActivity(guildId, mentionedMember.id)
                : null
            systemPrompt += buildDiscordContext({ message, selfActivity, mentionedActivity })
        } catch (err) {
            log.error(`Discord context injection failed: ${err.message}`)
        }
    }

    const userHistory = control.aiMemoryEnabled ? getUserMemory(guildId, userId) : []
    const chatMessages = [{ role: "system", content: systemPrompt }, ...userHistory]
    const currentUserMsg = `${senderName}: ${sanitizedInput}`
    chatMessages.push({ role: "user", content: currentUserMsg })

    log.info(`[${message.guild.name}] #${message.channel.name} | ${senderName}: ${message.content.slice(0, 50)}`)

    let safeOutput = null
    try {
        const result = await callAI(chatMessages, { maxTokens: control.aiMaxTokens })
        log.info(`[${result.provider}] response: ${result.content.slice(0, 60)}...`)

        safeOutput = sanitizeAIOutput(result.content)
        await replySafe(message, safeOutput)
    } catch (err) {
        const userMessage = formatError(err, "ai-chat", {
            guildId,
            channelId,
            userId,
        })
        await replySafe(message, userMessage)
        return
    }

    if (control.aiMemoryEnabled) {
        try {
            appendUserMemory(guildId, userId, currentUserMsg, safeOutput)
        } catch (err) {
            log.error(`appendUserMemory failed: ${err.message}`, { stack: err.stack, userId })
        }
    }

    if (control.aiLongTermMemoryEnabled) {
        extractAndStoreMemories(userId, sanitizedInput, safeOutput).catch(err => {
            log.error(`extractAndStoreMemories failed: ${err.message}`, { stack: err.stack, userId })
        })
    }

    try {
        incrementStat(userId, senderName, "chat")
        updateQuestProgress(userId, senderName, "chat")
    } catch (err) {
        log.error(`chat stat/quest update failed: ${err.message}`, { stack: err.stack, userId })
    }

    if (control.legacyEconomyXpEnabled) {
        try {
            let xpGain = Math.floor(Math.random() * 11) + 5
            const freshEco = getUser(userId, senderName)
            if ((freshEco.user.xpBoost || 0) > 0) {
                xpGain *= 2
                freshEco.user.xpBoost--
                freshEco.user.stats = freshEco.user.stats || {}
                freshEco.user.stats.xpBoostUsed = (freshEco.user.stats.xpBoostUsed || 0) + 1
                saveEconomy(freshEco.data)
            }
            addXP(userId, senderName, xpGain)
        } catch (err) {
            log.error(`XP post-processing failed: ${err.message}`, { stack: err.stack, userId })
        }
    }
    })
    if (delivery.reason === "capacity") log.warn("Message delivery capacity exceeded")
})

async function shutdown(signal, exitCode = 0) {
    if (shutdownPromise) return shutdownPromise
    shuttingDown = true
    shutdownPromise = (async () => {
        const deadline = setTimeout(() => process.exit(1), 12000)
        try {
            clearInterval(memoryCleanupTimer)
            // Stop accepting HTTP requests and new command deliveries, then drain
            // while Discord and MongoDB are still available to in-flight work.
            const outcomes = await Promise.allSettled([
                stopWebhookServer(),
                messageDeliveries.drain(),
                interactionDeliveries.drain(),
            ])
            if (outcomes.some(outcome => outcome.status === "rejected")) exitCode = 1
            if (client.cursedMusic) await client.cursedMusic.close()
            await client.destroy()
            if (mongoose.connection.readyState !== 0) await mongoose.connection.close()
        } catch {
            exitCode = 1
            log.error("Shutdown failed")
        } finally {
            clearTimeout(deadline)
            process.exit(exitCode)
        }
    })()
    return shutdownPromise
}

process.on("SIGTERM", () => shutdown("SIGTERM"))
process.on("SIGINT", () => shutdown("SIGINT"))

process.on("unhandledRejection", (err) => {
    log.error(`Unhandled rejection: ${err?.message || err}`, { stack: err?.stack })
})

process.on("uncaughtException", (err) => {
    log.error("Uncaught exception; stopping the bot")
    void shutdown("uncaught exception", 1)
})

async function start() {
    await connectDatabase()
    if (shuttingDown) return
    setClient(client)
    startWebhookServer()
    await client.login(process.env.BOT_TOKEN)
}

start().catch(() => {
    log.error("Startup failed; check Discord and database configuration")
    void shutdown("startup failure", 1)
})
