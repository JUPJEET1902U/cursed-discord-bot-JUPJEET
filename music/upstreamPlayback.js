"use strict"
const { randomUUID } = require("node:crypto")

/*
 * Portions adapted from Tomato6966 / Milrato Development, Copyright (c) 2022
 * Tomato6966, under the MIT License. Original archive: Multipurpose-discord-bot-main.zip.
 * Source: handlers/functions.js (arrayMove), handlers/playermanagers/song.js and
 * playlist.js (URL vs search and idle-start logic). See licenses/Tomato6966-LICENSE.txt.
 *
 * Time formatting and empty-queue pause reset adapted from JMusicBot,
 * Copyright 2020 John Grosh, Apache-2.0; see licenses/JMusicBot-LICENSE.txt.
 * Source: utils/TimeUtil.java and audio/AudioHandler.java in MusicBot-master.zip.
 */

// Tomato's immutable arrayMove, retaining its negative-index semantics.
function arrayMove(array, from, to) {
    array = [...array]
    const startIndex = from < 0 ? array.length + from : from
    if (startIndex >= 0 && startIndex < array.length) {
        const endIndex = to < 0 ? array.length + to : to
        const [item] = array.splice(from, 1)
        array.splice(endIndex, 0, item)
    }
    return array
}

// Tomato's URL-versus-provider-search distinction adapted to the v4 client's
// advertised source managers. Never allow arbitrary user source prefixes.
class MusicFailure extends Error {
    constructor(category, log = console) {
        const id = randomUUID().slice(0, 8)
        const messages = { format: "The provider has no supported audio format.", restricted: "The provider requires sign-in or restricts this track.", unavailable: "This track is unavailable from the provider.", notfound: "No playable tracks found.", timeout: "The audio provider timed out.", provider: "The audio provider failed.", start: "Audio playback could not start.", node: "No supported text-search provider is enabled on the audio node." }
        super(`${messages[category] || messages.provider} Reference: ${id}`)
        this.category = category; this.status = ["format", "restricted", "unavailable", "notfound"].includes(category) ? 422 : 503
        log.warn?.(`Music failure category=${category} reference=${id}`)
    }
}
function failureCategory(error) {
    const message = String(error?.message || error?.exception?.message || error?.error?.message || "")
    if (/supported formats?|no supported|decoder/i.test(message)) return "format"
    if (/sign.?in|log.?in|private|restricted|forbidden|not authorized|403|401/i.test(message)) return "restricted"
    if (/unavailable|not found|404/i.test(message)) return "unavailable"
    if (/timeout|timed out/i.test(message)) return "timeout"
    return "provider"
}
async function boundedSearch(target, query, source, requester) {
    let timer
    try { return await Promise.race([target.search({ query, source }, requester), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 8000) })]) }
    finally { clearTimeout(timer) }
}
async function searchTracks(target, input, requester, preferred = "scsearch", log = console) {
    if (/^https?:\/\//.test(input.query)) {
        let result
        try { result = await boundedSearch(target, input.query, "link", requester) }
        catch (error) { throw new MusicFailure(failureCategory(error), log) }
        if (result.loadType === "error") throw new MusicFailure(failureCategory(result), log)
        return result
    }
    const sourceManagers = target.node?.info?.sourceManagers ?? target.info?.sourceManagers
    const choices = preferred === "ytsearch" ? ["ytsearch", "scsearch"] : ["scsearch", "ytsearch"]
    const available = Array.isArray(sourceManagers) ? choices.filter(source => sourceManagers.includes(source === "ytsearch" ? "youtube" : "soundcloud")) : [input.source || preferred]
    if (!available.length) throw new MusicFailure("node", log)
    let result, failure
    for (const source of available) {
        try {
            result = await boundedSearch(target, input.query, source, requester)
            if (result.loadType !== "error" && result.tracks?.length) return result
            if (result.loadType === "error") throw result
        } catch (error) {
            failure = new MusicFailure(failureCategory(error), log)
            log.warn?.(`Music search failed provider=${source} category=${failure.category}`)
        }
    }
    if (failure) throw failure
    return result
}

// Only retry a plain-text request, against the other advertised provider, and
// only an exact metadata match. Explicit links and live streams never substitute.
async function alternateTrack(player, track, log) {
    if (!track?.userData?.cursedTextRequest || track.userData.cursedFallbackAttempted || track.info?.isStream) return null
    track.userData.cursedFallbackAttempted = true
    const other = { soundcloud: "ytsearch", youtube: "scsearch" }[track.info.sourceName]
    const provider = other === "ytsearch" ? "youtube" : "soundcloud"
    if (!other || !player.node?.info?.sourceManagers?.includes(provider)) return null
    const { title, author, duration } = track.info
    if (!title || !author || !Number.isFinite(duration) || duration <= 0) return null
    const normalize = value => String(value || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")
    try {
        const result = await boundedSearch(player, `${author} ${title}`.slice(0, 400), other, track.requester)
        const match = result.tracks?.find(item => item.info?.sourceName === provider && !item.info.isStream && normalize(item.info.title) === normalize(title) && normalize(item.info.author) === normalize(author) && Math.abs(item.info.duration - duration) <= 2000)
        if (match) match.userData = { ...match.userData, cursedTextRequest: true, cursedFallbackAttempted: true }
        return match || null
    } catch (error) { log.warn?.(`Music playback fallback provider=${provider} category=${failureCategory(error)}`); return null }
}

// Tomato's song_/playlist_ start condition: the queue's current track, not a
// possibly stale paused/playing flag, decides whether a newly queued track starts.
async function startIdlePlayback(player) {
    if (!player.queue.current && player.queue.tracks.length) {
        await player.play({ paused: false })
        return true
    }
    return false
}

// JMusicBot AudioHandler#onTrackEnd resets pause when all playback ends.
function resetEmptyQueuePause(player) {
    if (!player.queue.current && !player.queue.tracks.length) player.paused = false
}

// JMusicBot TimeUtil#formatTime: round the duration, include total hours, and
// render live tracks explicitly instead of wrapping at 24h.
function formatTime(duration, live = false) {
    if (live) return "LIVE"
    let seconds = Math.round(Math.max(0, Number.isFinite(duration) ? duration : 0) / 1000)
    const hours = Math.floor(seconds / 3600)
    seconds %= 3600
    const minutes = Math.floor(seconds / 60)
    seconds %= 60
    return `${hours > 0 ? `${hours}:` : ""}${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}

module.exports = { arrayMove, searchTracks, startIdlePlayback, resetEmptyQueuePause, formatTime, MusicFailure, failureCategory, boundedSearch, alternateTrack }
