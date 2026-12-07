"use strict"

const express = require("express")
const crypto = require("node:crypto")
const rateLimit = require("express-rate-limit")
const { PermissionFlagsBits, ChannelType } = require("discord.js")
const { getGuildConfig, updateGuildConfigAndWait } = require("../utils/serverConfig")
const { settingsFrom, validateSettings, ID } = require("../music/settings")
const { execute, authorize, descriptions, MusicAccessError } = require("../commands/music")
const { publicTrack } = require("../music/engine")
const library = require("../music/library")

function authentication(req, res, next) {
    const secret = process.env.DASHBOARD_API_SECRET
    if (!secret) return res.status(503).json({ error: "Dashboard API is not configured." })
    const supplied = req.get("authorization") || ""
    const left = Buffer.from(supplied), right = Buffer.from(`Bearer ${secret}`)
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return res.status(401).json({ error: "Unauthorized." })
    next()
}

async function resolveActor(getClient, req) {
    const { guildId } = req.params
    const userId = req.get("x-cursed-user-id")
    if (!ID.test(guildId || "") || !ID.test(userId || "")) throw new MusicAccessError("Invalid guild or actor.", 400)
    const client = getClient()
    if (!client?.isReady()) throw new MusicAccessError("Bot is not ready.", 503)
    const guild = client.guilds.cache.get(guildId)
    if (!guild) throw new MusicAccessError("CURSED is not in this server.", 404)
    const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null)
    if (!member || member.guild.id !== guildId || !member.permissions.has(PermissionFlagsBits.ManageGuild)) throw new MusicAccessError("Manage Server is required for this dashboard.")
    const engine = client.cursedMusic?.engine
    if (!engine) throw new MusicAccessError("Music is not enabled on this bot.", 503)
    const settings = settingsFrom(getGuildConfig(guildId).music)
    const candidate = settings.requestChannelId || engine.manager.getPlayer(guildId)?.textChannelId || guild.systemChannelId
    const channel = candidate && guild.channels.cache.get(candidate)
    const channelId = channel?.isTextBased() && channel.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel) ? channel.id : null
    return { client, guild, member, engine, settings, channelId }
}

function validateGuildSettings(guild, current, raw) {
    const next = validateSettings(raw, current)
    if (next.djRoleId && (!guild.roles.cache.has(next.djRoleId) || next.djRoleId === guild.id)) throw new Error("DJ role must belong to this server and cannot be @everyone.")
    if (next.requestChannelId && ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(guild.channels.cache.get(next.requestChannelId)?.type)) throw new Error("Invalid music request channel.")
    if (next.allowedVoiceChannelIds.some(id => guild.channels.cache.get(id)?.type !== ChannelType.GuildVoice)) throw new Error("Invalid allowed voice channel.")
    if (next.djOnlyCommands.some(command => !Object.hasOwn(descriptions, command))) throw new Error("Invalid music command permission.")
    return next
}

function createDashboardMusicRouter(getClient) {
    const router = express.Router()
    const read = rateLimit({ windowMs: 60_000, limit: 180, standardHeaders: true, legacyHeaders: false })
    const write = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
    const route = (handler) => async (req, res) => {
        res.set("Cache-Control", "no-store")
        try { const context = await resolveActor(getClient, req); await handler(context, req, res) }
        catch (error) {
            if (error instanceof MusicAccessError) return res.status(error.status).json({ error: error.message })
            return res.status(422).json({ error: "Music operation could not be completed. Check the request, permissions and audio node." })
        }
    }
    router.get("/guilds/:guildId/music", read, authentication, route(async ({ guild, engine, settings, client }, _req, res) => {
        const state = engine.snapshot(guild.id)
        res.json({ data: { ...state, settings, commands: Object.keys(descriptions), directSources: state.nodes.some(n => n.connected && n.sources.includes("http")) ? client.cursedMusic.relay?.aliases || [] : [],
            roles: [...guild.roles.cache.values()].filter(r => r.id !== guild.id).map(r => ({ id: r.id, name: r.name })),
            channels: [...guild.channels.cache.values()].filter(c => [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice].includes(c.type)).map(c => ({ id: c.id, name: c.name, type: c.type === ChannelType.GuildVoice ? "voice" : "text" })) } })
    }))
    router.get("/guilds/:guildId/music/library", read, authentication, route(async (context, _req, res) => {
        authorize(context, "playlist", { voice: false })
        const data = await library.read(context.guild.id, context.member.id)
        res.json({ data: { playlists: data.playlists, history: data.history } })
    }))
    router.post("/guilds/:guildId/music/search", write, authentication, route(async (context, req, res) => {
        authorize(context, "search")
        if (typeof req.body?.query !== "string" || req.body.query.length > 400) throw new MusicAccessError("Invalid search query.", 422)
        const tracks = await context.engine.search(req.body.query, context.member.id)
        res.json({ data: tracks.map(publicTrack) })
    }))
    router.post("/guilds/:guildId/music/action", write, authentication, route(async (context, req, res) => {
        const { action, value, queueRevision } = req.body || {}
        if (typeof action !== "string" || !Object.hasOwn(descriptions, action) || ["nowplaying", "queue", "search", "history"].includes(action)) throw new MusicAccessError("Unknown music action.", 422)
        if (["move", "remove"].includes(action)) {
            if (typeof queueRevision !== "string" || !/^[a-f0-9]{64}$/.test(queueRevision)) throw new MusicAccessError("Queue revision required.", 422)
            context.expectedQueue = queueRevision
        }
        const message = await execute(context, action, value)
        res.json({ data: { message, ...context.engine.snapshot(context.guild.id) } })
    }))
    router.put("/guilds/:guildId/music/settings", write, authentication, route(async (context, req, res) => {
        const { engine, guild } = context
        const next = await engine.run(guild.id, async () => {
            const settings = validateGuildSettings(guild, settingsFrom(getGuildConfig(guild.id).music), req.body)
            await updateGuildConfigAndWait(guild.id, { music: settings })
            const player = engine.manager.getPlayer(guild.id)
            if (player) {
                if (player.volume > settings.maxVolume) await player.setVolume(settings.maxVolume)
                if (!player.playing && !player.paused) engine.scheduleIdle(player)
            }
            return settings
        })
        res.json({ data: next })
    }))
    return router
}

module.exports = { createDashboardMusicRouter, authentication, resolveActor, validateGuildSettings }
