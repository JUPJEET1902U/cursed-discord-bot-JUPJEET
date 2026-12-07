"use strict"

const { insertionIndex } = require("./fairQueue")
const { SkipVotes } = require("./skipVotes")
const { createHash } = require("node:crypto")
const { arrayMove, searchTracks, startIdlePlayback, resetEmptyQueuePause, MusicFailure, alternateTrack } = require("./upstreamPlayback")

// Only recognized provider URLs are forwarded to the audio node. Arbitrary
// HTTP inputs and source prefixes are deliberately disabled.
function validatedQuery(raw) {
    const query = typeof raw === "string" ? raw.trim() : ""
    if (!query || query.length > 400 || /[\u0000-\u001f]/.test(query)) throw new Error("Enter a valid track or search query.")
    if (/^(?:radio|direct):[a-z0-9-]{1,32}$/.test(query)) return { query }
    if (!/^[a-z][a-z\d+.-]*:/i.test(query) && !query.includes("://") && !/^www\./i.test(query)) return { query, source: "scsearch" }
    let url
    try { url = new URL(query) } catch { throw new Error("Invalid track URL.") }
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Unsupported track URL.")
    const host = url.hostname.toLowerCase()
    // Canonical public IDs only; never send tracking parameters, private access
    // tokens, or arbitrary URL parameters to the audio node or dashboard.
    if (["youtube.com", "www.youtube.com", "music.youtube.com", "youtu.be"].includes(host)) {
        const id = host === "youtu.be" ? url.pathname.slice(1) : url.searchParams.get("v")
        const list = url.searchParams.get("list")
        if (host !== "youtu.be" && !["/watch", "/playlist"].includes(url.pathname)) throw new Error("Unsupported YouTube URL.")
        if (url.pathname !== "/playlist" && !/^[\w-]{11}$/.test(id || "")) throw new Error("Invalid YouTube track ID.")
        if (url.pathname === "/playlist" && !/^[\w-]{1,100}$/.test(list || "")) throw new Error("Invalid YouTube playlist ID.")
        url.hostname = "www.youtube.com"; url.pathname = url.pathname === "/playlist" ? "/playlist" : "/watch"; url.search = ""
        if (id && /^[\w-]{11}$/.test(id)) url.searchParams.set("v", id)
        if (list && /^[\w-]{1,100}$/.test(list)) url.searchParams.set("list", list)
    } else if (host === "soundcloud.com" && /^\/[\w-]+\/(?:sets\/)?[\w-]+\/?$/.test(url.pathname)) {
        if (url.searchParams.has("secret_token")) throw new Error("Private SoundCloud links are not supported.")
        url.search = ""
    } else if (host === "open.spotify.com" && /^\/(?:intl-[a-z]{2}\/)?(?:track|album|playlist)\/[a-zA-Z\d]{22}\/?$/.test(url.pathname)) {
        url.pathname = url.pathname.replace(/^\/intl-[a-z]{2}\//, "/"); url.search = ""
    } else if (host === "music.apple.com" && /^\/[a-z]{2}\/(?:album|playlist|song)\/[\w%.-]+\/[\w.\d-]+\/?$/.test(url.pathname)) {
        const id = url.searchParams.get("i"); url.search = ""
        if (id && /^\d{1,20}$/.test(id)) url.searchParams.set("i", id)
    } else throw new Error("Only recognized music provider URLs are accepted.")
    return { query: url.href }
}

class MusicEngine {
    constructor(manager, { maxTracks = 100, maxGuildSessions = 100, idleMs = 120000, log = console, getSettings = () => ({}), resolveQuery = validatedQuery, ready = () => manager.useable, preferredSearch = "scsearch" } = {}) {
        this.manager = manager
        this.maxTracks = maxTracks
        this.maxGuildSessions = maxGuildSessions
        this.idleMs = idleMs
        this.log = log
        this.getSettings = getSettings
        this.resolveQuery = resolveQuery
        this.ready = ready
        this.preferredSearch = preferredSearch
        this.sessions = new Map()
        this.pending = new Map()
        this.pendingCount = new Map()
        this.closed = false
        manager.on("trackStart", player => {
            const session = this.sessions.get(player.guildId)
            if (session) { session.votes.reset(); clearTimeout(session.timer) }
        })
        manager.on("queueEnd", player => { resetEmptyQueuePause(player); this.scheduleIdle(player) })
        manager.on("playerDestroy", player => this.release(player.guildId, player))
        manager.on("trackError", () => log.warn("Music track failed; Lavalink will advance the queue"))
        manager.on("trackStuck", () => log.warn("Music track stalled; Lavalink will advance the queue"))
    }

    // Serialize guild commands, including load and enqueue, without blocking other guilds.
    run(guildId, task) {
        if (this.closed) return Promise.reject(new Error("Music is shutting down."))
        const count = this.pendingCount.get(guildId) || 0
        if (count >= 32) return Promise.reject(new Error("Too many pending music commands; try again later."))
        this.pendingCount.set(guildId, count + 1)
        const previous = this.pending.get(guildId) || Promise.resolve()
        const result = previous.catch(() => {}).then(task)
        const tail = result.catch(() => {})
        this.pending.set(guildId, tail)
        tail.then(() => {
            if (this.pending.get(guildId) === tail) this.pending.delete(guildId)
            const remaining = this.pendingCount.get(guildId) - 1
            if (remaining > 0) this.pendingCount.set(guildId, remaining); else this.pendingCount.delete(guildId)
        })
        return result
    }

    release(guildId, player) {
        const session = this.sessions.get(guildId)
        if (!session || (player && player !== session.player)) return
        clearTimeout(session.timer)
        clearTimeout(session.emptyTimer)
        this.sessions.delete(guildId)
    }

    scheduleIdle(player) {
        const session = this.sessions.get(player.guildId)
        if (!session || session.player !== player) return
        clearTimeout(session.timer)
        const settings = this.getSettings(player.guildId)
        if (settings.stayConnected) return
        session.timer = setTimeout(() => {
            this.run(player.guildId, async () => {
                if (this.getSettings(player.guildId).stayConnected || this.sessions.get(player.guildId) !== session || player.playing || player.paused || player.queue.tracks.length) return
                await player.destroy("idle timeout")
                this.release(player.guildId, player)
            }).catch(() => this.log.warn("Music idle cleanup failed"))
        }, settings.idleSeconds ? settings.idleSeconds * 1000 : this.idleMs)
        session.timer.unref?.()
    }

    checkVoiceEmpty(player, hasListeners) {
        const session = this.sessions.get(player.guildId)
        if (!session || session.player !== player) return
        if (hasListeners() || this.getSettings(player.guildId).stayConnected) { clearTimeout(session.emptyTimer); session.emptyTimer = null; return }
        if (session.emptyTimer) return
        const seconds = this.getSettings(player.guildId).idleSeconds
        session.emptyTimer = setTimeout(() => {
            session.emptyTimer = null
            this.run(player.guildId, async () => {
                if (this.sessions.get(player.guildId) !== session || hasListeners() || this.getSettings(player.guildId).stayConnected) return
                try { await player.destroy("empty voice channel") } finally { this.release(player.guildId, player) }
            }).catch(() => this.log.warn("Empty voice channel cleanup failed"))
        }, seconds ? seconds * 1000 : this.idleMs)
        session.emptyTimer.unref?.()
    }

    async play({ guildId, voiceChannelId, textChannelId, requesterId, query, guard = () => {} }) {
        return this.playQueries({ guildId, voiceChannelId, textChannelId, requesterId, queries: [query], guard })
    }

    async playQueries({ guildId, voiceChannelId, textChannelId, requesterId, queries, guard = () => {} }) {
        if (!Array.isArray(queries) || !queries.length || queries.length > 100) throw new Error("Invalid playlist size.")
        const inputs = queries.map(query => this.resolveQuery(query))
        return this.run(guildId, async () => {
            guard()
            const settings = this.getSettings(guildId)
            const maxTracks = settings.maxQueue ?? this.maxTracks
            if (!this.ready()) throw new Error("Music audio node is unavailable. Try again later.")
            let player = this.manager.getPlayer(guildId)
            if (player && player.voiceChannelId !== voiceChannelId) throw new Error("Join the bot's voice channel first.")
            const created = !player
            if (created && this.sessions.size >= this.maxGuildSessions) throw new Error("Music player capacity reached.")
            if (!player) player = this.manager.createPlayer({ guildId, voiceChannelId, textChannelId, selfDeaf: true, volume: settings.defaultVolume ?? 50 })
            if (!this.sessions.has(guildId)) this.sessions.set(guildId, { player, votes: new SkipVotes() })
            try {
                let candidates = []
                for (let offset = 0; offset < inputs.length; offset += 4) {
                    const batch = await Promise.all(inputs.slice(offset, offset + 4).map(async ({ originalQuery, ...searchInput }) => {
                        const result = await searchTracks(player, searchInput, { id: requesterId }, this.preferredSearch, this.log)
                        const tracks = result.loadType === "playlist" ? result.tracks : result.tracks.slice(0, 1)
                        if (!originalQuery && searchInput.source && !/^https?:\/\//i.test(searchInput.query)) for (const track of tracks) track.userData = { ...track.userData, cursedTextRequest: true }
                        if (originalQuery) for (const track of tracks) markDirectTrack(track, originalQuery)
                        if (!tracks.length) throw new MusicFailure("notfound", this.log)
                        return tracks
                    }))
                    for (const tracks of batch) {
                        if (candidates.length + tracks.length > maxTracks) throw new Error("Music queue is full.")
                        candidates.push(...tracks)
                    }
                }
                guard()
                if (settings.allowDuplicates === false) {
                    const existing = new Set([player.queue.current, ...player.queue.tracks].filter(Boolean).map(t => `${t.info.sourceName}:${t.info.identifier}`))
                    candidates = candidates.filter(t => { const key = `${t.info.sourceName}:${t.info.identifier}`; if (existing.has(key)) return false; existing.add(key); return true })
                }
                if (!candidates.length) throw new Error("No playable tracks found.")
                if (player.queue.tracks.length + candidates.length > maxTracks) throw new Error("Music queue is full.")
                if (!player.connected) {
                    await player.connect()
                    const deadline = Date.now() + 15000
                    while (!player.connected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
                    if (!player.connected) throw new Error("Discord voice did not connect. Try again later.")
                }
                guard()
                for (const track of candidates) {
                    // The upstream fair-queue insertion position is computed using
                    // the actual pending queue; the Lavalink client remains its owner.
                    const index = settings.fairQueue === false ? player.queue.tracks.length : insertionIndex(player.queue.tracks.map(item => ({ requesterId: item.requester.id })), { requesterId })
                    await player.queue.add(track, index)
                }
                try { await startIdlePlayback(player) }
                catch {
                    if (!await this.recoverPlayback(player, player.queue.current)) {
                        // Do not destroy a playlist's remaining tracks because its first
                        // REST start was rejected. Leave pending tracks intact for retry.
                        player.queue.current = null
                        this.scheduleIdle(player)
                        throw new MusicFailure("start", this.log)
                    }
                }
                return { added: candidates.length, title: candidates[0].info.title }
            } catch (err) {
                if (created && !(err instanceof MusicFailure && err.category === "start" && player.queue.tracks.length)) { await player.destroy("play failed").catch(() => {}); this.release(guildId, player) }
                throw err
            }
        })
    }

    async recoverPlayback(player, track) {
        if (!track || player.queue.current !== track) return false
        const replacement = await alternateTrack(player, track, this.log)
        if (!replacement || player.queue.current !== track || this.manager.getPlayer(player.guildId) !== player) return false
        try { await player.play({ clientTrack: replacement, paused: false }); return true }
        catch { if (player.queue.current === replacement) player.queue.current = track; return false }
    }

    async search(query, requesterId) {
        const node = this.manager.nodeManager.leastUsedNodes()[0]
        if (!this.ready() || !node?.connected) throw new Error("Music audio node is unavailable.")
        const { originalQuery, ...input } = this.resolveQuery(query)
        const tracks = (await searchTracks(node, input, { id: requesterId }, this.preferredSearch, this.log)).tracks.slice(0, 5)
        if (originalQuery) for (const track of tracks) markDirectTrack(track, originalQuery)
        return tracks
    }

    snapshot(guildId) {
        const player = this.manager.getPlayer(guildId)
        const nodes = [...this.manager.nodeManager.nodes.values()].map(node => ({ connected: Boolean(node.connected && node.sessionId), players: node.stats?.players ?? null, playingPlayers: node.stats?.playingPlayers ?? null, uptime: node.stats?.uptime ?? null, sources: (node.info?.sourceManagers || []).filter(v => ["youtube", "soundcloud", "spotify", "applemusic", "http"].includes(v)) }))
        return { available: Boolean(this.ready()), nodes, player: player ? { voiceChannelId: player.voiceChannelId, textChannelId: player.textChannelId, connected: Boolean(player.connected),
            status: player.paused ? "paused" : player.playing ? "playing" : "idle", position: Number(player.position) || 0, volume: player.volume, loop: player.repeatMode || "off",
            current: publicTrack(player.queue.current), queue: player.queue.tracks.map(publicTrack), queueRevision: queueRevision(player), previous: player.queue.previous.map(publicTrack),
            filters: { ...player.filterManager?.filters }, equalizer: player.filterManager?.equalizerBands || [] } : null }
    }

    async join({ guildId, voiceChannelId, textChannelId, guard = () => {} }) {
        return this.run(guildId, async () => {
            guard()
            if (!this.ready()) throw new Error("Music audio node is unavailable.")
            let player = this.manager.getPlayer(guildId)
            if (player) {
                if (player.voiceChannelId !== voiceChannelId) throw new Error("Join the bot's voice channel first.")
                if (player.connected) return "Already joined."
                await player.connect()
                const deadline = Date.now() + 15000
                while (!player.connected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
                if (!player.connected) throw new Error("Discord voice did not reconnect.")
                if (!player.queue.current) this.scheduleIdle(player)
                return "Reconnected to voice channel."
            }
            if (this.sessions.size >= this.maxGuildSessions) throw new Error("Music player capacity reached.")
            player = this.manager.createPlayer({ guildId, voiceChannelId, textChannelId, selfDeaf: true, volume: this.getSettings(guildId).defaultVolume ?? 50 })
            this.sessions.set(guildId, { player, votes: new SkipVotes() })
            try {
                await player.connect()
                const deadline = Date.now() + 15000
                while (!player.connected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
                if (!player.connected) throw new Error("Discord voice did not connect.")
                this.scheduleIdle(player)
                return "Joined voice channel."
            } catch (err) { await player.destroy("join failed").catch(() => {}); this.release(guildId, player); throw err }
        })
    }

    action(guildId, voiceChannelId, action, value, actor = {}) {
        return this.run(guildId, async () => {
            const player = this.manager.getPlayer(guildId)
            if (!player) throw new Error("Nothing is playing in this server.")
            if (!this.ready() && !["stop", "disconnect"].includes(action)) throw new Error("Music audio node is unavailable.")
            if (action !== "movechannel" && player.voiceChannelId !== voiceChannelId) throw new Error("Join the bot's voice channel first.")
            actor.guard?.()
            const settings = this.getSettings(guildId)
            switch (action) {
                case "pause": await player.pause(); break
                case "resume": await player.resume(); break
                case "skip": {
                    const session = this.sessions.get(guildId)
                    if (!session) throw new Error("Player session is unavailable.")
                    const result = session.votes.vote({ voterId: actor.id, requesterId: player.queue.current?.requester?.id, listeners: typeof actor.listeners === "function" ? actor.listeners() : actor.listeners || [], ratio: settings.skipRatio ?? 0.5 })
                    if (result.status !== "skip") return `Skip votes: ${result.votes}/${result.required}.`
                    await player.skip(0, false); break
                }
                case "forceskip": await player.skip(0, false); break
                case "stop": case "disconnect": try { await player.destroy("user stop") } finally { this.release(guildId, player) } break
                case "movechannel": {
                    if (player.voiceChannelId === voiceChannelId) return "Already in your voice channel."
                    player.connected = false
                    await player.changeVoiceState({ voiceChannelId, selfDeaf: true })
                    const deadline = Date.now() + 15000
                    while (!player.connected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
                    if (!player.connected) throw new Error("Voice move did not connect.")
                    break
                }
                case "volume": {
                    if (!Number.isInteger(value) || value < 0 || value > (settings.maxVolume ?? 100)) throw new Error("Volume exceeds the server limit.")
                    await player.setVolume(value); break
                }
                case "shuffle": await player.queue.shuffle(); break
                case "clearqueue": await player.queue.splice(0, player.queue.tracks.length); break
                case "seek": {
                    if (!Number.isInteger(value) || value < 0 || !player.queue.current?.info?.isSeekable || value > player.queue.current.info.duration / 1000) throw new Error("Invalid seek position in seconds.")
                    await player.seek(value * 1000); break
                }
                case "loop": {
                    if (!["off", "track", "queue"].includes(value)) throw new Error("Loop must be off, track or queue.")
                    await player.setRepeatMode(value); break
                }
                case "remove": {
                    if (!Number.isInteger(value) || value < 1 || value > player.queue.tracks.length) throw new Error("Invalid queue track number.")
                    await player.queue.splice(value - 1, 1); break
                }
                case "move": {
                    if (!Array.isArray(value) || value.length !== 2 || value.some(i => !Number.isInteger(i) || i < 1 || i > player.queue.tracks.length)) throw new Error("Invalid queue positions.")
                    const [from, to] = value
                    const reordered = arrayMove(player.queue.tracks, from - 1, to - 1)
                    await player.queue.splice(0, player.queue.tracks.length, reordered); break
                }
                case "forward": case "rewind": case "replay": {
                    if (!player.queue.current?.info?.isSeekable || (action !== "replay" && (!Number.isInteger(value) || value < 1 || value > 3600))) throw new Error("Invalid seek duration.")
                    const position = action === "replay" ? 0 : player.position + (action === "forward" ? 1 : -1) * value * 1000
                    await player.seek(Math.max(0, Math.min(player.queue.current.info.duration, position))); break
                }
                case "previous": {
                    const track = player.queue.previous[0]
                    if (!track) throw new Error("No previous track.")
                    if (player.queue.current && player.queue.tracks.length >= (settings.maxQueue ?? this.maxTracks)) throw new Error("Queue is full.")
                    if (player.queue.current) await player.queue.add(player.queue.current, 0)
                    player.queue.previous.shift()
                    await player.play({ clientTrack: track, paused: false, volume: player.volume }); break
                }
                case "nightcore": await player.filterManager.toggleNightcore(); break
                case "vaporwave": await player.filterManager.toggleVaporwave(); break
                case "karaoke": await player.filterManager.toggleKaraoke(); break
                case "tremolo": await player.filterManager.toggleTremolo(); break
                case "vibrato": await player.filterManager.toggleVibrato(); break
                case "rotation": await player.filterManager.toggleRotation(); break
                case "resetfilters": await player.filterManager.resetFilters(); break
                case "bassboost": await player.filterManager.setEQ([{ band: 0, gain: 0.25 }, { band: 1, gain: 0.20 }, { band: 2, gain: 0.10 }]); break
                case "equalizer": {
                    if (!Array.isArray(value) || value.length !== 2 || !Number.isInteger(value[0]) || value[0] < 0 || value[0] > 14 || !Number.isFinite(value[1]) || value[1] < -0.25 || value[1] > 1) throw new Error("Invalid equalizer band or gain.")
                    await player.filterManager.setEQ({ band: value[0], gain: value[1] }); break
                }
                default: throw new Error("Unsupported music action.")
            }
            return `${action} complete.`
        })
    }

    async close() {
        this.closed = true
        await Promise.allSettled(this.pending.values())
        await Promise.allSettled([...this.sessions.values()].map(session => session.player.destroy("shutdown")))
        for (const [id, session] of this.sessions) this.release(id, session.player)
        // Destroy disconnected/retrying nodes too, to cancel reconnection timers.
        for (const node of [...this.manager.nodeManager.nodes.values()]) node.destroy("shutdown", true, false)
    }
}

function publicTrack(track) {
    if (!track) return null
    const info = track.info || {}
    let uri = null, artwork = null
    try { const value = validatedQuery(info.uri); if (value.query.startsWith("https://")) uri = value.query } catch {}
    try {
        const url = new URL(info.artworkUrl)
        const trusted = ["ytimg.com", "sndcdn.com", "scdn.co", "mzstatic.com", "dzcdn.net"].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))
        if (trusted && url.protocol === "https:" && !url.username && !url.password && !url.port && url.href.length <= 1000) artwork = url.href
    } catch {}
    const alias = /^(?:radio|direct):[a-z0-9-]{1,32}$/.test(track.userData?.cursedQuery || "") ? track.userData.cursedQuery : null
    const safeLabel = (value, fallback) => String(value || "").includes("/internal/music-stream/") ? fallback : String(value || fallback)
    return { title: safeLabel(alias || info.title, "Unknown track").slice(0, 140), artist: alias ? "Configured direct source" : safeLabel(info.author, "Unknown artist").slice(0, 120), uri, query: alias || uri, artwork, duration: Number(info.duration) || 0, isStream: Boolean(info.isStream), requesterId: track.requester?.id || null }
}

function markDirectTrack(track, alias) {
    track.userData = { ...track.userData, cursedQuery: alias }
    // Lavalink HTTP metadata may include the private relay URL in its title.
    // Never retain that URL as a user-facing title.
    track.info.title = alias
    track.info.author = "Configured direct source"
}

function queueRevision(player) {
    return createHash("sha256").update(JSON.stringify((player?.queue?.tracks || []).map(track => [track.encoded, track.requester?.id]))).digest("hex")
}

module.exports = { MusicEngine, validatedQuery, publicTrack, queueRevision }
