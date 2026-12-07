"use strict"

const { MusicEngine, validatedQuery } = require("./engine")
const { createDirectRelay, ALIAS } = require("./directRelay")
const { settingsFrom } = require("./settings")
const { getGuildConfig } = require("../utils/serverConfig")
const { mutate } = require("./library")
const { installEventGuard } = require("./eventGuard")
const { searchTracks, MusicFailure, failureCategory } = require("./upstreamPlayback")

function compatibleNode(node) {
    const version = node.info?.version
    return version?.major === 4 && version.minor >= 2
}

function createMusic(client, env, log) {
    if (env.CURSED_MUSIC_ENABLED !== "true") return null
    const { LavalinkManager } = require("lavalink-client")
    const port = Number(env.LAVALINK_PORT || 2333)
    const maxGuildSessions = Number(env.MUSIC_MAX_GUILD_SESSIONS || 100)
    const preferredSearch = env.MUSIC_SEARCH_PROVIDER === "youtube" ? "ytsearch" : "scsearch"
    if (!env.LAVALINK_HOST || !env.LAVALINK_PASSWORD || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid Lavalink configuration")
    if (!Number.isInteger(maxGuildSessions) || maxGuildSessions < 1 || maxGuildSessions > 1000) throw new Error("Invalid music player capacity")
    const getSettings = guildId => settingsFrom(getGuildConfig(guildId).music)
    const relay = createDirectRelay(env)
    const resolveQuery = raw => {
        const direct = relay?.resolve(raw)
        if (direct) return direct
        const input = validatedQuery(raw)
        if (ALIAS.test(input.query)) throw new Error("This direct source is not configured.")
        return input
    }
    const nodeOptions = { id: "cursed-audio", host: env.LAVALINK_HOST, port, authorization: env.LAVALINK_PASSWORD,
        secure: env.LAVALINK_TLS === "true", retryAmount: 30, retryDelay: 5000 }
    const manager = new LavalinkManager({
        nodes: [nodeOptions],
        sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard.send(payload),
        autoSkip: true, catchLifeCycleRejections: true,
        playerOptions: { defaultSearchPlatform: "scsearch", onDisconnect: { autoReconnect: false, destroyPlayer: true }, onEmptyQueue: { destroyAfterMs: null, autoPlayFunction: async (player, track) => {
            if (!getSettings(player.guildId).autoplay || !track?.info?.author || !track.requester?.id) return
            const channel = client.guilds.cache.get(player.guildId)?.channels.cache.get(player.voiceChannelId)
            if (!channel?.members?.some(member => !member.user.bot && !member.voice.deaf)) return
            try {
                const result = await searchTracks(player, { query: String(track.info.author).replace(/[^\p{L}\p{N} ]/gu, " ").slice(0, 100) }, track.requester, preferredSearch)
                const seen = new Set([track, ...player.queue.previous].map(t => t.info.identifier))
                const next = result.tracks.find(t => !seen.has(t.info.identifier))
                if (next && !player.queue.tracks.length && !player.queue.current && getSettings(player.guildId).autoplay) await player.queue.add(next)
            } catch { log.warn("Music autoplay search failed") }
        } }, requesterTransformer: requester => ({ id: requester?.id }) },
        queueOptions: { maxPreviousTracks: 25 },
        linksWhitelist: [/^https:\/\/(?:www\.youtube\.com\/|youtu\.be\/|soundcloud\.com\/|open\.spotify\.com\/|music\.apple\.com\/)/i, ...(relay ? [new RegExp(`^${relay.base.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/internal/music-stream/(?:radio|direct):[a-z0-9-]{1,32}/[a-f0-9]{64}$`)] : [])],
    })
    const guards = new WeakMap()
    const guardNode = node => { if(!guards.has(node)) guards.set(node,installEventGuard(node, guildId => manager.getPlayer(guildId), async (player, payload) => {
        const track = player.queue.current
        const recovered = await engine.run(player.guildId, () => engine.recoverPlayback(player, track)).catch(() => false)
        if (!recovered) {
            const failure = new MusicFailure(payload.type === "TrackStuckEvent" ? "timeout" : failureCategory(payload.exception), log)
            const channel = client.guilds.cache.get(player.guildId)?.channels.cache.get(player.textChannelId)
            if (channel?.isTextBased?.()) channel.send({ content: failure.message, allowedMentions: { parse: [] } }).catch(() => {})
        }
        return recovered
    })); return node }
    for (const node of manager.nodeManager.nodes.values()) guardNode(node)
    manager.on("playerDestroy", player => guards.get(player.node)?.(player.guildId))
    manager.nodeManager.on("error", () => log.warn("Music audio node error"))
    manager.nodeManager.on("connect", node => {
        if (!compatibleNode(node)) { log.warn("Music node is incompatible; use a Lavalink 4.2+ DAVE-capable release"); node.destroy("unsupported version"); return }
        log.info("Music audio node connected")
    })
    manager.nodeManager.on("disconnect", () => log.warn("Music audio node disconnected"))
    manager.nodeManager.on("reconnecting", () => log.info("Music audio node reconnecting"))
    const engine = new MusicEngine(manager, { log, getSettings, resolveQuery, maxGuildSessions, preferredSearch, ready: () => manager.useable && [...manager.nodeManager.nodes.values()].some(node => node.connected && node.sessionId && compatibleNode(node)) })
    let closing = false, retryTimer
    manager.nodeManager.on("destroy", () => {
        if (closing || retryTimer) return
        retryTimer = setTimeout(() => {
            retryTimer = null
            if (!closing && !manager.nodeManager.nodes.has(nodeOptions.id)) guardNode(manager.nodeManager.createNode({ ...nodeOptions })).connect()
        }, 30000)
        retryTimer.unref?.()
    })
    manager.nodeManager.on("raw", (node, payload) => {
        if (payload?.op !== "ready") return
        const previousSession = node.options.sessionId
        setImmediate(async () => {
            if (closing || node.sessionId !== payload.sessionId) return
            node.options.sessionId = payload.sessionId
            await node.updateSession(true, 120).catch(() => log.warn("Music session resume configuration failed"))
            if (!previousSession || payload.resumed) return
            // A restarted server lost its old players. Re-send voice state and
            // restore the current track from the client-owned queue if possible.
            for (const [guildId, session] of engine.sessions) {
                void engine.run(guildId, async () => {
                    const player = session.player
                    if (player.node !== node || !player.queue.current) return
                    const track = player.queue.current, position = player.position, paused = player.paused
                    player.connected = false
                    const { token, endpoint, sessionId, channelId } = player.voice
                    if (token && endpoint && sessionId && channelId) {
                        await node.updatePlayer({ guildId, playerOptions: { voice: { token, endpoint, sessionId, channelId } } })
                    } else await player.connect()
                    const deadline = Date.now() + 15000
                    while (!player.connected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
                    if (!player.connected) throw new Error("Voice recovery failed")
                    await player.play({ clientTrack: track, position: track.info.isSeekable ? Math.max(0, Math.min(position, track.info.duration - 1)) : 0, paused })
                }).catch(() => log.warn("Music playback recovery failed"))
            }
        })
    })
    manager.nodeManager.on("resumed", (node, _payload, players) => {
        if (!Array.isArray(players)) return
        for (const state of players) {
            const session = engine.sessions.get(state.guildId)
            if (!session || session.player.node !== node) continue
            void engine.run(state.guildId, async () => {
                const player = session.player
                player.connected = Boolean(state.state?.connected)
                player.lastPosition = state.state?.position || 0
                player.lastPositionChange = Date.now()
                player.paused = Boolean(state.paused)
                player.playing = Boolean(state.track) && !player.paused
                if (!state.track && player.queue.current) {
                    player.queue.previous.unshift(player.queue.current)
                    player.queue.previous.splice(25)
                    player.queue.current = null
                    if (player.queue.tracks.length) await player.play()
                    else engine.scheduleIdle(player)
                }
            }).catch(() => log.warn("Music resumed player recovery failed"))
        }
    })
    const historyWrites = new Set()
    manager.on("trackStart", (player, track) => {
        const session = engine.sessions.get(player.guildId)
        if (!session || !track || session.lastHistory?.encoded === track.encoded && Date.now() - session.lastHistory.at < 1500) return
        session.lastHistory = { encoded: track.encoded, at: Date.now() }
        const channel = client.guilds.cache.get(player.guildId)?.channels.cache.get(player.voiceChannelId)
        for (const member of [...(channel?.members?.values() || [])].filter(m => !m.user.bot && !m.voice.deaf).slice(0, 100)) {
            if (historyWrites.size >= 500) break
            const task = mutate(player.guildId, member.id, "history", { track }).catch(() => log.warn("Music history write failed"))
            historyWrites.add(task)
            void task.then(() => historyWrites.delete(task))
        }
    })
    // Discord does not guarantee VOICE_STATE_UPDATE precedes VOICE_SERVER_UPDATE.
    // Buffer at most one server packet per active guild and replay when state arrives.
    const voicePackets = new Map(), voiceTails = new Map()
    manager.on("playerDestroy", player => voicePackets.delete(player.guildId))
    const raw = packet => {
        const guildId = packet?.d?.guild_id
        if (!guildId || !["VOICE_SERVER_UPDATE", "VOICE_STATE_UPDATE"].includes(packet.t)) {
            if (packet?.t === "CHANNEL_DELETE") void manager.sendRawData(packet).catch(() => log.warn("Music voice synchronization failed")); return
        }
        if (!manager.getPlayer(guildId)) return
        const tail = (voiceTails.get(guildId) || Promise.resolve()).then(async () => {
            const player = manager.getPlayer(guildId)
            if (!player) return
            if (packet.t === "VOICE_SERVER_UPDATE" && (!player.voice.sessionId || player.voice.channelId !== player.voiceChannelId)) {
                voicePackets.set(guildId, packet); return
            }
            await manager.sendRawData(packet)
            if (packet.t === "VOICE_STATE_UPDATE" && packet.d.user_id === client.user?.id) {
                const pending = voicePackets.get(guildId)
                voicePackets.delete(guildId)
                if (pending && packet.d.channel_id && manager.getPlayer(guildId) === player) await manager.sendRawData(pending)
            }
        }).catch(() => log.warn("Music voice synchronization failed"))
        voiceTails.set(guildId, tail)
        void tail.then(() => { if (voiceTails.get(guildId) === tail) voiceTails.delete(guildId) })
    }
    client.on("raw", raw)
    const voiceState = guildId => {
        const player = manager.getPlayer(guildId)
        if (!player) return
        engine.checkVoiceEmpty(player, () => Boolean(client.guilds.cache.get(guildId)?.channels.cache.get(player.voiceChannelId)?.members?.some(m => !m.user.bot)))
    }
    return { engine, relay, voiceState, init: () => manager.init({ id: client.user.id, username: client.user.username }),
        close: async () => { closing = true; clearTimeout(retryTimer); client.off("raw", raw); relay?.close(); await Promise.allSettled(voiceTails.values()); voicePackets.clear(); await engine.close(); await Promise.allSettled(historyWrites) } }
}

module.exports = { createMusic, compatibleNode }
