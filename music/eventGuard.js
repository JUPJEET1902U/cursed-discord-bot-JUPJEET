"use strict"
const { randomUUID } = require("node:crypto")

// lavalink-client 2.11.2 owns the queue transition logic. Its node dispatch
// currently looks up the active track rather than comparing the TrackEnd
// payload's track to the active playback. Guard the pinned instance boundary
// so a delayed/duplicate frame cannot advance a different track. This is an
// intentionally narrow compatibility adapter, covered by the real-client
// loopback test. No package files or global prototypes are modified.
function installEventGuard(node, getPlayer = () => null, onFailure = async () => false) {
    if (typeof node.updatePlayer !== "function" || typeof node.handleEvent !== "function") throw new Error("Unsupported Lavalink event API")
    const active = new Map()
    const originalUpdate = node.updatePlayer.bind(node), originalEvent = node.handleEvent.bind(node)
    const types = new Set(["TrackStartEvent", "TrackEndEvent", "TrackStuckEvent", "TrackExceptionEvent"])
    node.updatePlayer = async data => {
        const track = data.playerOptions?.track
        if (!track || !track.encoded) {
            const state = active.get(data.guildId)
            if (!state || typeof data.playerOptions?.paused !== "boolean") return originalUpdate(data)
            // A TrackStart frame can arrive after a pause request. Preserve the
            // latest requested pause state rather than letting the delayed frame
            // overwrite it in the client. Revert the marker if REST rejects.
            const previous = state.desiredPaused, revision = Symbol("pause-update")
            state.desiredPaused = data.playerOptions.paused
            state.pauseRevision = revision
            try { return await originalUpdate(data) }
            catch(error) {
                if (active.get(data.guildId) === state && state.pauseRevision === revision) state.desiredPaused = previous
                throw error
            }
        }
        const previous = active.get(data.guildId)
        const next = { id: randomUUID(), encoded: track.encoded, seen: new Set(), desiredPaused: data.playerOptions.paused === true }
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
        if (state?.failurePending && payload?.type === "TrackEndEvent") {
            await state.failurePending
            if (active.get(payload.guildId) !== state) return
        }
        if (state && types.has(payload?.type)) {
            const id = payload.track?.userData?.cursedPlaybackId
            if (id && id !== state.id) return
            if (payload.track?.encoded && payload.track.encoded !== state.encoded) return
            if (state.seen.has(payload.type)) return
            state.seen.add(payload.type)
        }
        if (state && ["TrackExceptionEvent", "TrackStuckEvent"].includes(payload.type)) {
            const player = getPlayer(payload.guildId)
            if (state.failurePending) return
            state.failurePending = player ? Promise.resolve().then(() => onFailure(player, payload)).catch(() => false) : Promise.resolve(false)
            if (await state.failurePending) return
            if (active.get(payload.guildId) !== state) return
        }
        const result = await originalEvent(payload)
        if (state && payload.type === "TrackStartEvent" && active.get(payload.guildId) === state && state.desiredPaused) {
            const player = getPlayer(payload.guildId)
            if (player) { player.paused = true; player.playing = false }
        }
        return result
    }
    return guildId => active.delete(guildId)
}

module.exports = { installEventGuard }
