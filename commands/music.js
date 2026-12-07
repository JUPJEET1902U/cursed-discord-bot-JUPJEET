"use strict"

const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js")
const { isModuleEnabled, isCommandEnabled } = require("../utils/dashboardControl")
const { getServerConfig, updateGuildConfigAndWait, isChannelAllowed } = require("../utils/serverConfig")
const { settingsFrom, validateGuildSettings, parseSettingValue, defaults } = require("../music/settings")
const library = require("../music/library")
const { publicTrack, queueRevision } = require("../music/engine")
const { formatTime, MusicFailure } = require("../music/upstreamPlayback")
const log = require("../utils/logger").child("Music")

const descriptions = {
    play: "Play a track or playlist", pause: "Pause audio", resume: "Resume audio", skip: "Vote to skip the current track",
    forceskip: "Skip without a vote", stop: "Stop playback and disconnect", volume: "Set the volume (0–100)",
    queue: "Show the pending queue", nowplaying: "Show the current track", shuffle: "Shuffle pending tracks",
    clearqueue: "Clear pending tracks", seek: "Seek to a position in seconds", loop: "Set the loop mode", remove: "Remove a queued track",
    search: "Find matching tracks", join: "Join your voice channel", disconnect: "Disconnect the music player", move: "Move a pending track",
    replay: "Replay the current track", previous: "Play the previous track", forward: "Seek forward by seconds", rewind: "Seek backward by seconds",
    nightcore: "Toggle nightcore", vaporwave: "Toggle vaporwave", karaoke: "Toggle karaoke", tremolo: "Toggle tremolo", vibrato: "Toggle vibrato",
    rotation: "Toggle rotation", resetfilters: "Reset audio filters", bassboost: "Apply bass boost", equalizer: "Set an equalizer band",
    "247": "Toggle staying in the voice channel when idle", fairqueue: "Toggle fair queue insertion", autoplay: "Toggle related-track autoplay", movechannel: "Move the player to your voice channel",
    playlist: "Manage your personal playlists", savequeue: "Save the current queue to a playlist", favorites: "View or save favorite tracks", history: "View your personal listening history",
    musicsettings: "View or change server music settings",
}
const commands = Object.entries(descriptions).map(([name, description]) => {
    // /history belongs to moderation already. Do not replace a deployed command.
    const command = new SlashCommandBuilder().setName(name === "history" ? "musichistory" : name).setDescription(description)
    if (["play", "search"].includes(name)) command.addStringOption(o => o.setName("query").setDescription("Track, artist or supported URL").setRequired(true).setMaxLength(400))
    if (["volume", "seek", "remove", "forward", "rewind"].includes(name)) command.addIntegerOption(o => o.setName("value").setDescription("Value").setRequired(true).setMinValue(["remove", "forward", "rewind"].includes(name) ? 1 : 0))
    if (name === "loop") command.addStringOption(o => o.setName("mode").setDescription("Loop mode").setRequired(true).addChoices(...["off", "track", "queue"].map(v => ({ name: v, value: v }))))
    if (name === "move") command.addIntegerOption(o => o.setName("from").setDescription("Track number").setRequired(true).setMinValue(1)).addIntegerOption(o => o.setName("to").setDescription("New track number").setRequired(true).setMinValue(1))
    if (name === "equalizer") command.addIntegerOption(o => o.setName("band").setDescription("Frequency band 0–14").setRequired(true).setMinValue(0).setMaxValue(14)).addNumberOption(o => o.setName("gain").setDescription("Gain −0.25 to 1").setRequired(true).setMinValue(-0.25).setMaxValue(1))
    if (["247", "fairqueue", "autoplay"].includes(name)) command.addBooleanOption(o => o.setName("enabled").setDescription("Enable or disable the setting").setRequired(true))
    if (name === "playlist") {
        for (const op of ["create", "add", "remove", "delete", "list", "play"]) command.addSubcommand(sub => {
            sub.setName(op).setDescription(`${op[0].toUpperCase() + op.slice(1)} a playlist`)
            sub.addStringOption(o => o.setName("name").setDescription("Playlist name").setRequired(op !== "list").setMaxLength(30))
            if (op === "add") sub.addStringOption(o => o.setName("query").setDescription("Track URL or search").setRequired(true).setMaxLength(400))
            if (op === "remove") sub.addIntegerOption(o => o.setName("index").setDescription("Track number").setRequired(true).setMinValue(1))
            return sub
        })
    }
    if (name === "savequeue") command.addStringOption(o => o.setName("name").setDescription("New playlist name").setRequired(true).setMaxLength(30))
    if (name === "favorites") command.addStringOption(o => o.setName("action").setDescription("Show favorites or add a track").addChoices({name:"list",value:"list"},{name:"add",value:"add"})).addStringOption(o => o.setName("query").setDescription("Track URL or query; omit to save the current track").setMaxLength(400))
    if (name === "musicsettings") {
        command.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        command.addSubcommand(sub=>sub.setName("view").setDescription("View server music configuration"))
        command.addSubcommand(sub=>sub.setName("set").setDescription("Change a server music setting")
            .addStringOption(o=>o.setName("setting").setDescription("Setting to change").setRequired(true).addChoices(...Object.keys(defaults).map(key=>({name:key,value:key}))))
            .addStringOption(o=>o.setName("value").setDescription("Value, ID, on/off, or comma-separated IDs/commands").setRequired(true).setMaxLength(1200)))
    }
    return command
})
const aliases = { p: "play", np: "nowplaying", q: "queue", leave: "disconnect", musichistory: "history" }
if (process.env.CURSED_MUSIC_ENABLED === "true") {
    const { COMMAND_REGISTRY } = require("../utils/helpGenerator")
    const usage = { play: "<query or URL>", search: "<query>", volume: "<0–100>", seek: "<seconds>", forward: "<seconds>", rewind: "<seconds>", remove: "<track number>", move: "<from> <to>", loop: "<off|track|queue>", equalizer: "<band> <gain>", playlist: "<create|add|remove|delete|list|play> [name] [query/index]", savequeue: "<name>", favorites: "[list|add] [query]", "247": "<on|off>", fairqueue: "<on|off>", autoplay: "<on|off>",musicsettings:"view | set <setting> <value>" }
    COMMAND_REGISTRY.music = { name: "Music", emoji: "🎵", color: 0x35415b, description: "Music playback, queue controls, filters and personal playlists.", commands: Object.entries(descriptions).map(([name, description]) => ({ name: `!${name}`, usage: `!${name}${usage[name] ? ` ${usage[name]}` : ""}`, description: `${description}. Also available as /${name === "history" ? "musichistory" : name}.`, examples: [], aliases: Object.keys(aliases).filter(alias => aliases[alias] === name), cooldown: "2s", permissions: ["Voice channel membership or personal library access; some controls require DJ or Manage Server"] })) }
}
const recent = new Map()
function cooldown(guildId, memberId) {
    const now = Date.now()
    for (const [key, timestamp] of recent) if (now - timestamp > 2000) recent.delete(key)
    const key = `${guildId}:${memberId}`
    if (recent.has(key) || recent.size >= 10000) return false
    recent.set(key, now)
    return true
}
const safeReply = content => ({ ...(typeof content === "string" ? { content } : content), allowedMentions: { parse: [], repliedUser: false } })
const title = track => (publicTrack(track)?.title || "Unknown track").replace(/[\r\n]/g, " ").slice(0, 120)
class MusicAccessError extends Error { constructor(message, status = 403) { super(message); this.status = status } }

function authorize(context, name, { voice = true, control = false } = {}, configOverride) {
    const guild = context.guild, engine = context.client.cursedMusic?.engine
    if (!engine) throw new MusicAccessError("Music is unavailable.", 503)
    if (!guild) throw new MusicAccessError("Use music in a server.")
    const config = configOverride || getServerConfig(guild.id).config
    const commandName = name === "history" ? "musichistory" : name
    if (!isModuleEnabled(config, "music") || !isCommandEnabled(config, `!${commandName}`) || !isCommandEnabled(config, `/${commandName}`)) throw new MusicAccessError("Music command is disabled in this server.")
    const settings = settingsFrom(config.music)
    const member = guild.members.cache?.get(context.member?.id) || context.member
    if (!member || member.guild?.id && member.guild.id !== guild.id) throw new MusicAccessError("Server membership is required.")
    const manager = member.permissions.has(PermissionFlagsBits.ManageGuild)
    const dj = manager || Boolean(settings.djRoleId && member.roles.cache.has(settings.djRoleId))
    if ((settings.djOnly || settings.djOnlyCommands.includes(name)) && !dj) throw new MusicAccessError("This server requires the DJ role for this music command.")
    if (name !== "musicsettings" && settings.requestChannelId && settings.requestChannelId !== context.channelId) throw new MusicAccessError("Use the configured music request channel.")
    if (context.channelId && !isChannelAllowed(guild.id, context.channelId)) throw new MusicAccessError("Music commands are not allowed in this channel.")
    const player = engine.manager.getPlayer(guild.id), channel = member.voice?.channel
    if (voice) {
        if (!channel || channel.type !== ChannelType.GuildVoice) throw new MusicAccessError("Join a voice channel first.")
        if (settings.allowedVoiceChannelIds.length && !settings.allowedVoiceChannelIds.includes(channel.id)) throw new MusicAccessError("Music is not enabled in this voice channel.")
        const bot = guild.members.me
        if (!bot || !channel.permissionsFor(bot)?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) throw new MusicAccessError("I need Connect and Speak permissions in your voice channel.")
        if (player && player.voiceChannelId !== channel.id && name !== "movechannel") throw new MusicAccessError("Join the bot's voice channel first.")
    }
    if (control && name !== "skip" && !dj && (name === "forceskip" || name === "movechannel" || player?.queue.current?.requester?.id !== member.id)) throw new MusicAccessError("Only a DJ, server manager or the current requester may use this control.")
    return { guild, engine, settings, member, manager, dj, player, channel }
}

function formatLibrary(data, name) {
    if (!name) return data.playlists.length ? data.playlists.map(p => `${p.name} — ${p.tracks.length} tracks`).join("\n").slice(0, 1900) : "No saved playlists."
    const playlist = data.playlists.find(p => p.name === library.playlistName(name))
    return playlist?.tracks.length ? playlist.tracks.slice(0, 12).map((t, i) => `${i + 1}. ${t.title}`).join("\n").slice(0, 1900) : "Playlist is empty or not found."
}

function nowPlaying(player) {
    const track = publicTrack(player?.queue.current)
    if (!track) return "Nothing is playing."
    const duration = ms => formatTime(ms)
    const progress = Math.max(0, Math.min(12, Math.floor((player.position || 0) / Math.max(track.duration, 1) * 12)))
    const embed = new EmbedBuilder().setColor(0x35415b).setTitle(track.title).setDescription(`${track.artist}\n\n${track.isStream ? "Live stream" : `${duration(player.position || 0)}  ${"━".repeat(progress)}${"─".repeat(12 - progress)}  ${duration(track.duration)}`}`)
        .addFields({ name: "Status", value: player.paused ? "Paused" : player.playing ? "Playing" : "Idle", inline: true }, { name: "Volume", value: `${player.volume}%`, inline: true }, { name: "Queue", value: `${player.queue.tracks.length} pending`, inline: true }, {name:"Requested by", value: track.requesterId ? `<@${track.requesterId}>` : "Unknown",inline:true})
    if (track.uri) embed.setURL(track.uri)
    if (track.artwork) embed.setThumbnail(track.artwork)
    const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`cursed-music:${id}`).setLabel(label).setStyle(style)
    return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button("previous", "Previous"), button(player.paused ? "resume" : "pause", player.paused ? "Resume" : "Pause", ButtonStyle.Primary), button("skip", "Next"), button("loop", "Loop"), button("shuffle", "Shuffle")), new ActionRowBuilder().addComponents(button("queue", "Queue"), button("stop", "Stop", ButtonStyle.Danger))] }
}

async function execute(context, name, value) {
    if (!Object.hasOwn(descriptions, name)) throw new MusicAccessError("Unknown music command.", 422)
    const toggles = ["247", "fairqueue", "autoplay"]
    const personal = ["playlist", "favorites", "history"].includes(name) && !(name === "playlist" && value?.op === "play") && !(name === "favorites" && value?.op === "add" && !value?.query)
    const voice = !personal && !toggles.includes(name) && name !== "musicsettings"
    const control = !["play", "join", "search", "queue", "nowplaying", "playlist", "favorites", "savequeue", "history", "musicsettings", ...toggles].includes(name)
    const { guild, engine, settings, member, manager, player, channel } = authorize(context, name, { voice, control })
    const guard = () => { const current = authorize(context, name, { voice, control }); if (voice && current.channel.id !== channel.id) throw new MusicAccessError("Voice channel changed; try again."); if (context.expectedQueue && context.expectedQueue !== queueRevision(current.player)) throw new MusicAccessError("Queue changed; refresh and try again.", 409) }
    if (!cooldown(guild.id, member.id)) throw new MusicAccessError("Wait a moment before using another music command.", 429)
    log.debug(`Music command: ${name}`, { guildId: guild.id, userId: member.id })
    if (name === "musicsettings") {
        if (!manager) throw new MusicAccessError("Manage Server is required to change music settings.")
        if (value?.op === "view") return Object.entries(settings).map(([key,v])=>`${key}: ${Array.isArray(v)?v.join(", ")||"none":v??"none"}`).join("\n").slice(0,1900)
        if (value?.op !== "set") throw new MusicAccessError("Use musicsettings view or set <setting> <value>.",422)
        await engine.run(guild.id, async()=>{
            guard()
            if (!authorize(context,name,{voice:false}).manager) throw new MusicAccessError("Manage Server is required.")
            const latest=settingsFrom(getServerConfig(guild.id).config.music)
            const next=validateGuildSettings(guild,latest,{[value.setting]:parseSettingValue(value.setting,value.raw)},Object.keys(descriptions))
            await updateGuildConfigAndWait(guild.id,{music:next})
            const current=engine.manager.getPlayer(guild.id)
            if(current){if(current.volume>next.maxVolume)await current.setVolume(next.maxVolume);if(!current.playing&&!current.paused)engine.scheduleIdle(current)}
        })
        return "Music settings saved."
    }
    if (toggles.includes(name)) {
        if (!manager || typeof value !== "boolean") throw new MusicAccessError("A server manager must specify on or off.")
        const key = name === "247" ? "stayConnected" : name === "autoplay" ? "autoplay" : "fairQueue"
        await engine.run(guild.id, async () => {
            guard()
            if (!authorize(context,name,{voice:false}).manager) throw new MusicAccessError("Manage Server is required.")
            const latest = settingsFrom(getServerConfig(guild.id).config.music)
            await updateGuildConfigAndWait(guild.id, { music: { ...latest, [key]: value } })
            const current = engine.manager.getPlayer(guild.id)
            if (current && !current.playing && !current.paused) engine.scheduleIdle(current)
        })
        return `${name}: ${value ? "enabled" : "disabled"}.`
    }
    if (name === "history") {
        const data = await library.read(guild.id, member.id)
        return data.history.length ? data.history.slice(0, 12).map((t, i) => `${i + 1}. ${t.title}`).join("\n").slice(0, 1900) : "No listening history."
    }
    if (name === "playlist") {
        const { op, name: playlist, query, index } = value || {}
        if (op === "list") return formatLibrary(await library.read(guild.id, member.id), playlist)
        if (op === "play") {
            const data = await library.read(guild.id, member.id)
            const saved = data.playlists.find(p => p.name === library.playlistName(playlist))
            if (!saved?.tracks.length) return "Playlist is empty or not found."
            const result = await engine.playQueries({ guildId: guild.id, voiceChannelId: channel.id, textChannelId: context.channelId, requesterId: member.id, queries: saved.tracks.map(t => t.query), guard })
            return `Added ${result.added} tracks.`
        }
        if (!["create", "add", "remove", "delete"].includes(op)) throw new MusicAccessError("Choose a valid playlist operation.", 422)
        const savedQuery = op === "add" ? engine.resolveQuery(query) : null
        await library.mutate(guild.id, member.id, op, { name: playlist, track: savedQuery?.originalQuery || savedQuery?.query, index })
        return "Playlist updated."
    }
    if (name === "favorites") {
        if (value?.op === "add") {
            const savedQuery = value.query ? engine.resolveQuery(value.query) : null
            await library.mutate(guild.id, member.id, "favorite", { track: savedQuery?.originalQuery || savedQuery?.query || player?.queue.current })
            return "Saved to favorites."
        }
        return formatLibrary(await library.read(guild.id, member.id), "favorites")
    }
    if (name === "savequeue") {
        if (!player) return "Nothing is playing."
        await library.mutate(guild.id, member.id, "savequeue", { name: value, tracks: [player.queue.current, ...player.queue.tracks].filter(Boolean) })
        return "Queue saved."
    }
    if (name === "join") return engine.join({ guildId: guild.id, voiceChannelId: channel.id, textChannelId: context.channelId, guard })
    if (name === "search") {
        const tracks = await engine.search(value, member.id)
        return tracks.length ? tracks.map((track, i) => `${i + 1}. ${title(track)} — ${String(track.info.author || "Unknown artist").slice(0, 80)}`).join("\n") : "No tracks found."
    }
    if (name === "play") {
        const result = await engine.play({ guildId: guild.id, voiceChannelId: channel.id, textChannelId: context.channelId,
            requesterId: member.id, query: value, guard })
        return `Added ${result.added === 1 ? title({ info: { title: result.title } }) : `${result.added} tracks`}.`
    }
    if (!player) return "Nothing is playing in this server."
    if (name === "queue") return player.queue.tracks.length ? player.queue.tracks.slice(0, 12).map((track, index) => `${index + 1}. ${title(track)}`).join("\n") + `\n${player.queue.tracks.length} pending tracks` : "The queue is empty."
    if (name === "nowplaying") return nowPlaying(player)
    const listeners = () => [...channel.members.values()].map(m => ({ id: m.id, bot: m.user.bot, deafened: Boolean(m.voice.deaf) }))
    return engine.action(guild.id, channel.id, name, value, { id: member.id, listeners, guard })
}

async function handle(message) {
    if (!message.client.cursedMusic) return false
    const [raw, ...args] = message.content.slice(1).trim().split(/\s+/)
    const name = aliases[raw?.toLowerCase()] || raw?.toLowerCase()
    if (!Object.hasOwn(descriptions, name)) return false
    const value = ["volume", "seek", "remove", "forward", "rewind"].includes(name) ? (args.length === 1 && /^\d+$/.test(args[0]) ? Number(args[0]) : NaN)
        : ["move", "equalizer"].includes(name) ? args.map(Number) : ["247", "fairqueue", "autoplay"].includes(name) ? (args[0] === "on" ? true : args[0] === "off" ? false : undefined)
        : name === "playlist" ? { op: args[0], name: args[1], query: args.slice(2).join(" "), index: Number(args[2]) } : name === "favorites" ? { op: args[0] || "list", query: args.slice(1).join(" ") } : name === "musicsettings" ? {op:args[0]||"view",setting:args[1],raw:args.slice(2).join(" ")} : args.join(" ")
    const result = await execute(message, name, value).catch(error => error instanceof MusicAccessError || error instanceof MusicFailure ? error.message : "Unable to complete the music request. Check the track, voice channel and audio node.")
    await message.reply(safeReply(result))
    return true
}

async function handleInteraction(interaction) {
    if (interaction.isButton?.() && interaction.customId.startsWith("cursed-music:")) {
        if (interaction.message.author.id !== interaction.client.user.id) return false
        const name = interaction.customId.slice("cursed-music:".length)
        const allowed = ["previous", "pause", "resume", "skip", "loop", "shuffle", "queue", "stop"]
        if (!allowed.includes(name)) return false
        await interaction.deferReply({ ephemeral: true })
        const old = interaction.client.cursedMusic.engine.manager.getPlayer(interaction.guildId)
        const value = name === "loop" ? ({ off: "track", track: "queue", queue: "off" }[old?.repeatMode || "off"]) : undefined
        try {
            const result = await execute(interaction, name, value)
            void require("../utils/activityTracker").trackDetailedCommand(interaction.guildId, interaction.user.id, interaction.channelId, interaction.channel?.type).catch(() => {})
            await interaction.editReply(safeReply(result))
            if (name !== "queue") {
                const fresh = nowPlaying(interaction.client.cursedMusic.engine.manager.getPlayer(interaction.guildId))
                await interaction.message.edit(typeof fresh === "string" ? { content: fresh, embeds: [], components: [] } : fresh).catch(() => {})
            }
        } catch (error) { await interaction.editReply(safeReply(error instanceof MusicAccessError || error instanceof MusicFailure ? error.message : "Unable to complete the music request.")) }
        return true
    }
    if (!interaction.isChatInputCommand() || interaction.commandName === "history" || !Object.hasOwn(descriptions, interaction.commandName === "musichistory" ? "history" : interaction.commandName)) return false
    await interaction.deferReply()
    const name = interaction.commandName === "musichistory" ? "history" : interaction.commandName
    const value = ["play", "search"].includes(name) ? interaction.options.getString("query") : name === "loop" ? interaction.options.getString("mode") : ["volume", "seek", "remove", "forward", "rewind"].includes(name) ? interaction.options.getInteger("value")
        : name === "move" ? [interaction.options.getInteger("from"), interaction.options.getInteger("to")] : name === "equalizer" ? [interaction.options.getInteger("band"), interaction.options.getNumber("gain")] : ["247", "fairqueue", "autoplay"].includes(name) ? interaction.options.getBoolean("enabled")
        : name === "playlist" ? { op: interaction.options.getSubcommand(), name: interaction.options.getString("name"), query: interaction.options.getString("query"), index: interaction.options.getInteger("index") }
        : name === "favorites" ? { op: interaction.options.getString("action") || "list", query: interaction.options.getString("query") } : name === "savequeue" ? interaction.options.getString("name")
        : name === "musicsettings" ? {op:interaction.options.getSubcommand(),setting:interaction.options.getString("setting"),raw:interaction.options.getString("value")} : undefined
    const result = await execute(interaction, name, value).catch(error => error instanceof MusicAccessError || error instanceof MusicFailure ? error.message : "Unable to complete the music request. Check the track, voice channel and audio node.")
    await interaction.editReply(safeReply(result))
    if (interaction.guildId) void require("../utils/activityTracker").trackDetailedCommand(interaction.guildId, interaction.user.id, interaction.channelId, interaction.channel?.type).catch(() => {})
    return true
}

module.exports = { commands, descriptions, handle, handleInteraction, execute, authorize, MusicAccessError, nowPlaying }
