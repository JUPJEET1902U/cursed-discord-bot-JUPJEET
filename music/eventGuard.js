"use strict"
const { randomUUID } = require("node:crypto")

// lavalink-client 2.11.2 owns the queue transition logic. Its node dispatch
// currently looks up the active track rather than comparing the TrackEnd
// payload's track to the active playback. Guard the pinned instance boundary
// so a delayed/duplicate frame cannot advance a different track. This is an
// intentionally narrow compatibility adapter, covered by the real-client
// loopback test. No package files or global prototypes are modified.
function installEventGuard(node) {
    if (typeof node.updatePlayer !== "function" || typeof node.handleEvent !== "function") throw new Error("Unsupported Lavalink event API")
    const active = new Map()
    const originalUpdate = node.updatePlayer.bind(node), originalEvent = node.handleEvent.bind(node)
    const types = new Set(["TrackStartEvent", "TrackEndEvent", "TrackStuckEvent", "TrackExceptionEvent"])
    node.updatePlayer = async data => {
        const track = data.playerOptions?.track
        if (!track || !track.encoded) return originalUpdate(data)
        const previous = active.get(data.guildId)
        const next = { id: randomUUID(), encoded: track.encoded, seen: new Set() }
        active.set(data.guildId, next)
        const payload = { ...data, playerOptions: { ...data.playerOptions, track: { ...track, userData: { ...track.userData, cursedPlaybackId: next.id } } } }
        try { return await originalUpdate(payload) }
        catch(error) {
            if (active.get(data.guildId) === next) { if(previous)active.set(data.guildId,previous);else active.delete(data.guildId) }
            throw error
        }
    }
    node.handleEvent = async payload => {
        const state = active.get(payload?.guildId)
        if (state && types.has(payload?.type)) {
            const id = payload.track?.userData?.cursedPlaybackId
            if (id && id !== state.id) return
            if (payload.track?.encoded && payload.track.encoded !== state.encoded) return
            if (state.seen.has(payload.type)) return
            state.seen.add(payload.type)
        }
        return originalEvent(payload)
    }
    return guildId => active.delete(guildId)
}

module.exports = { installEventGuard }
