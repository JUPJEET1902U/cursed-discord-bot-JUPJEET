/*
 * Copyright 2016 John Grosh (jagrosh).
 * Licensed under the Apache License, Version 2.0.
 * You may obtain a copy at https://www.apache.org/licenses/LICENSE-2.0
 * Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
 * See licenses/JMusicBot-LICENSE.txt for the full license.
 *
 * Modified for CURSED: Java-to-JavaScript adaptation, 2026-12-07.
 * Upstream commit: 859e5c5862decf433f8face5eaca3372d7d27b22
 */
"use strict"

// Port of JMusicBot queue/FairQueue.java:add. Discord snowflakes stay strings.
function requester(item) {
    if (!item || typeof item.requesterId !== "string" || !/^\d{1,20}$/.test(item.requesterId)) {
        throw new TypeError("Track requesterId must be a Discord ID string")
    }
    return item.requesterId
}

function insertionIndex(list, item) {
    const id = requester(item)
    let lastIndex = list.length - 1
    for (; lastIndex > -1; lastIndex--) if (requester(list[lastIndex]) === id) break
    lastIndex++
    const set = new Set()
    for (; lastIndex < list.length; lastIndex++) {
        const existing = requester(list[lastIndex])
        if (set.has(existing)) break
        set.add(existing)
    }
    return lastIndex
}

class FairQueue {
    #list = []
    constructor({ maxTracks = 1000 } = {}) {
        if (!Number.isSafeInteger(maxTracks) || maxTracks < 1) throw new RangeError("Invalid queue limit")
        this.maxTracks = maxTracks
    }
    get size() { return this.#list.length }
    snapshot() { return this.#list.map(item => ({ ...item })) }
    peek() { return this.#list[0] ? { ...this.#list[0] } : null }
    shift() { return this.#list.shift() ?? null }
    clear() { this.#list.length = 0 }
    remove(index) {
        if (!Number.isInteger(index) || index < 0 || index >= this.size) throw new RangeError("Invalid queue index")
        return this.#list.splice(index, 1)[0]
    }
    add(item) {
        requester(item)
        if (this.size >= this.maxTracks) throw new RangeError("Queue is full")
        // Preserve upstream insertion: find last entry for this requester,
        // then move through one round of distinct requesters.
        const lastIndex = insertionIndex(this.#list, item)
        this.#list.splice(lastIndex, 0, { ...item })
        return lastIndex
    }
}
module.exports = { FairQueue, insertionIndex }
