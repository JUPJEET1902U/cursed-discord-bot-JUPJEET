"use strict"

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
async function searchTracks(target, input, requester, preferred = "scsearch") {
    if (/^https?:\/\//.test(input.query)) return target.search({ query: input.query, source: "link" }, requester)
    const sourceManagers = target.node?.info?.sourceManagers ?? target.info?.sourceManagers
    const choices = preferred === "ytsearch" ? ["ytsearch", "scsearch"] : ["scsearch", "ytsearch"]
    const available = Array.isArray(sourceManagers) ? choices.filter(source => sourceManagers.includes(source === "ytsearch" ? "youtube" : "soundcloud")) : [input.source || preferred]
    if (!available.length) throw new Error("No supported text-search provider is enabled on the audio node.")
    let result
    for (const source of available) {
        result = await target.search({ query: input.query, source }, requester)
        if (result.loadType === "error" || result.tracks?.length) return result
    }
    return result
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

module.exports = { arrayMove, searchTracks, startIdlePlayback, resetEmptyQueuePause, formatTime }
