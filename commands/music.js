"use strict"

const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require("discord.js")
const { isModuleEnabled } = require("../utils/dashboardControl")
const { getServerConfig } = require("../utils/serverConfig")

const descriptions = {
    play: "Play a track or playlist", pause: "Pause audio", resume: "Resume audio", skip: "Vote to skip the current track",
    forceskip: "Skip without a vote", stop: "Stop playback and disconnect", volume: "Set the volume (0–100)",
    queue: "Show the pending queue", nowplaying: "Show the current track", shuffle: "Shuffle pending tracks",
    clearqueue: "Clear pending tracks", seek: "Seek to a position in seconds", loop: "Set the loop mode", remove: "Remove a queued track",
}
const commands = Object.entries(descriptions).map(([name, description]) => {
    const command = new SlashCommandBuilder().setName(name).setDescription(description)
    if (name === "play") command.addStringOption(o => o.setName("query").setDescription("Track, artist or supported URL").setRequired(true).setMaxLength(400))
    if (["volume", "seek", "remove"].includes(name)) command.addIntegerOption(o => o.setName("value").setDescription("Value").setRequired(true).setMinValue(name === "remove" ? 1 : 0))
    if (name === "loop") command.addStringOption(o => o.setName("mode").setDescription("Loop mode").setRequired(true).addChoices(...["off", "track", "queue"].map(v => ({ name: v, value: v }))))
    return command
})
const aliases = { p: "play", np: "nowplaying", q: "queue" }
const safeReply = content => ({ content, allowedMentions: { parse: [], repliedUser: false } })
const title = track => String(track?.info?.title || "Unknown track").replace(/[\r\n]/g, " ").slice(0, 120)

async function execute(context, name, value) {
    const engine = context.client.cursedMusic?.engine
    if (!engine) return "Music is unavailable."
    const guild = context.guild
    if (!guild || !isModuleEnabled(getServerConfig(guild.id).config, "music")) return "Music is disabled in this server."
    const member = context.member
    const channel = member?.voice?.channel
    if (!channel || channel.type !== ChannelType.GuildVoice) return "Join a voice channel first."
    const bot = guild.members.me
    if (!bot || !channel.permissionsFor(bot)?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) return "I need Connect and Speak permissions in your voice channel."
    const player = engine.manager.getPlayer(guild.id)
    if (player && player.voiceChannelId !== channel.id) return "Join the bot's voice channel first."
    const manager = member.permissions.has(PermissionFlagsBits.ManageGuild)
    if (name === "play") {
        const result = await engine.play({ guildId: guild.id, voiceChannelId: channel.id, textChannelId: context.channelId,
            requesterId: member.id, query: value })
        return `Added ${result.added === 1 ? title({ info: { title: result.title } }) : `${result.added} tracks`}.`
    }
    if (!player) return "Nothing is playing in this server."
    if (name === "queue") return player.queue.tracks.length ? player.queue.tracks.slice(0, 12).map((track, index) => `${index + 1}. ${title(track)}`).join("\n") + `\n${player.queue.tracks.length} pending tracks` : "The queue is empty."
    if (name === "nowplaying") {
        const track = player.queue.current
        return track ? `${title(track)} — ${String(track.info.author || "Unknown artist").slice(0, 100)}\n${player.paused ? "Paused" : "Playing"} · ${Math.floor(player.position / 1000)}s / ${Math.floor(track.info.duration / 1000)}s · Volume ${player.volume}%` : "Nothing is playing."
    }
    if (name !== "skip" && !manager && (name === "forceskip" || player.queue.current?.requester?.id !== member.id)) return "Only a server manager or the current requester may use this control."
    const listeners = [...channel.members.values()].map(m => ({ id: m.id, bot: m.user.bot, deafened: Boolean(m.voice.deaf) }))
    return engine.action(guild.id, channel.id, name, value, { id: member.id, listeners })
}

async function handle(message) {
    if (!message.client.cursedMusic) return false
    const [raw, ...args] = message.content.slice(1).trim().split(/\s+/)
    const name = aliases[raw?.toLowerCase()] || raw?.toLowerCase()
    if (!Object.hasOwn(descriptions, name)) return false
    const value = ["volume", "seek", "remove"].includes(name) ? (args.length === 1 && /^\d+$/.test(args[0]) ? Number(args[0]) : NaN) : args.join(" ")
    const result = await execute(message, name, value).catch(() => "Unable to complete the music request. Check the track, voice channel and audio node.")
    await message.reply(safeReply(result))
    return true
}

async function handleInteraction(interaction) {
    if (!interaction.isChatInputCommand() || !Object.hasOwn(descriptions, interaction.commandName)) return false
    await interaction.deferReply()
    const name = interaction.commandName
    const value = name === "play" ? interaction.options.getString("query") : name === "loop" ? interaction.options.getString("mode") : ["volume", "seek", "remove"].includes(name) ? interaction.options.getInteger("value") : undefined
    const result = await execute(interaction, name, value).catch(() => "Unable to complete the music request. Check the track, voice channel and audio node.")
    await interaction.editReply(safeReply(result))
    return true
}

module.exports = { commands, handle, handleInteraction, execute }
