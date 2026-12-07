"use strict"

const { insertionIndex } = require("./fairQueue")
const { SkipVotes } = require("./skipVotes")

// Only recognized provider URLs are forwarded to the audio node. Arbitrary
// HTTP inputs and source prefixes are deliberately disabled.
function validatedQuery(raw) {
    const query = String(raw ?? "").trim()
    if (!query || query.length > 400 || /[\u0000-\u001f]/.test(query)) throw new Error("Enter a valid track or search query.")
    if (!/^[a-z][a-z\d+.-]*:/i.test(query) && !query.includes("://") && !/^www\./i.test(query)) return { query, source: "scsearch" }
    let url
    try { url = new URL(query) } catch { throw new Error("Invalid track URL.") }
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Unsupported track URL.")
    const host = url.hostname.toLowerCase()
    const allowed = (host === "www.youtube.com" && (url.pathname === "/watch" || url.pathname === "/playlist"))
        || (host === "youtu.be" && /^\/[\w-]{11}$/.test(url.pathname))
        || (host === "soundcloud.com" && /^\/[\w-]+\/(?:sets\/)?[\w-]+\/?$/.test(url.pathname))
    if (!allowed) throw new Error("Only supported YouTube and SoundCloud track or playlist URLs are accepted.")
    return { query: url.href }
}

class MusicEngine {
    constructor(manager, { maxTracks = 100, idleMs = 120000, log = console } = {}) {
        this.manager = manager
        this.maxTracks = maxTracks
        this.idleMs = idleMs
        this.log = log
        this.sessions = new Map()
        this.pending = new Map()
        this.closed = false
        manager.on("trackStart", player => {
            const session = this.sessions.get(player.guildId)
            if (session) { session.votes.reset(); clearTimeout(session.timer) }
        })
        manager.on("queueEnd", player => this.scheduleIdle(player))
        manager.on("playerDestroy", player => this.release(player.guildId, player))
        manager.on("trackError", () => log.warn("Music track failed; Lavalink will advance the queue"))
        manager.on("trackStuck", () => log.warn("Music track stalled; Lavalink will advance the queue"))
    }

    // Serialize guild commands, including load and enqueue, without blocking other guilds.
    run(guildId, task) {
        if (this.closed) return Promise.reject(new Error("Music is shutting down."))
        const previous = this.pending.get(guildId) || Promise.resolve()
        const result = previous.catch(() => {}).then(task)
        const tail = result.catch(() => {})
        this.pending.set(guildId, tail)
        tail.then(() => { if (this.pending.get(guildId) === tail) this.pending.delete(guildId) })
        return result
    }

    release(guildId, player) {
        const session = this.sessions.get(guildId)
        if (!session || (player && player !== session.player)) return
        clearTimeout(session.timer)
        this.sessions.delete(guildId)
    }

    scheduleIdle(player) {
        const session = this.sessions.get(player.guildId)
        if (!session || session.player !== player) return
        clearTimeout(session.timer)
        session.timer = setTimeout(() => {
            this.run(player.guildId, async () => {
                if (this.sessions.get(player.guildId) !== session || player.playing || player.paused || player.queue.tracks.length) return
                await player.destroy("idle timeout")
                this.release(player.guildId, player)
            }).catch(() => this.log.warn("Music idle cleanup failed"))
        }, this.idleMs)
        session.timer.unref?.()
    }

    async play({ guildId, voiceChannelId, textChannelId, requesterId, query }) {
        const input = validatedQuery(query)
        return this.run(guildId, async () => {
            if (!this.manager.useable) throw new Error("Music audio node is unavailable. Try again later.")
            let player = this.manager.getPlayer(guildId)
            if (player && player.voiceChannelId !== voiceChannelId) throw new Error("Join the bot's voice channel first.")
            const created = !player
            if (!player) player = this.manager.createPlayer({ guildId, voiceChannelId, textChannelId, selfDeaf: true, volume: 50 })
            if (!this.sessions.has(guildId)) this.sessions.set(guildId, { player, votes: new SkipVotes() })
            try {
                const result = await player.search(input, { id: requesterId })
                const candidates = result.loadType === "playlist" ? result.tracks : result.tracks.slice(0, 1)
                if (!candidates.length) throw new Error("No playable tracks found.")
                if (player.queue.tracks.length + candidates.length > this.maxTracks) throw new Error("Music queue is full.")
                if (!player.connected) {
                    await player.connect()
                    const deadline = Date.now() + 15000
                    while (!player.connected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
                    if (!player.connected) throw new Error("Discord voice did not connect. Try again later.")
                }
                for (const track of candidates) {
                    // The upstream fair-queue insertion position is computed using
                    // the actual pending queue; the Lavalink client remains its owner.
                    const index = insertionIndex(player.queue.tracks.map(item => ({ requesterId: item.requester.id })), { requesterId })
                    await player.queue.add(track, index)
                }
                if (!player.playing && !player.paused && !player.queue.current) await player.play()
                return { added: candidates.length, title: candidates[0].info.title }
            } catch (err) {
                if (created) { await player.destroy("play failed").catch(() => {}); this.release(guildId, player) }
                throw err
            }
        })
    }

    action(guildId, voiceChannelId, action, value, actor = {}) {
        return this.run(guildId, async () => {
            const player = this.manager.getPlayer(guildId)
            if (!player) throw new Error("Nothing is playing in this server.")
            if (player.voiceChannelId !== voiceChannelId) throw new Error("Join the bot's voice channel first.")
            switch (action) {
                case "pause": await player.pause(); break
                case "resume": await player.resume(); break
                case "skip": {
                    const session = this.sessions.get(guildId)
                    const result = session.votes.vote({ voterId: actor.id, requesterId: player.queue.current?.requester?.id, listeners: actor.listeners || [] })
                    if (result.status !== "skip") return `Skip votes: ${result.votes}/${result.required}.`
                    await player.skip(0, false); break
                }
                case "forceskip": await player.skip(0, false); break
                case "stop": await player.destroy("user stop"); this.release(guildId, player); break
                case "volume": {
                    if (!Number.isInteger(value) || value < 0 || value > 100) throw new Error("Volume must be 0–100.")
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
                default: throw new Error("Unsupported music action.")
            }
            return `${action} complete.`
        })
    }

    async close() {
        this.closed = true
        await Promise.allSettled(this.pending.values())
        for (const [id, session] of this.sessions) this.release(id, session.player)
        // Destroy disconnected/retrying nodes too, to cancel reconnection timers.
        for (const node of [...this.manager.nodeManager.nodes.values()]) node.destroy("shutdown", true, false)
    }
}

module.exports = { MusicEngine, validatedQuery }
