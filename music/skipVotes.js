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

// Adapted from commands/music/SkipCmd.java. Preserve requester bypass and
// ceil(listeners * ratio). CURSED counts only currently eligible voters,
// including when listeners leave or deafen. One instance per playing track.
class SkipVotes {
    #votes = new Set()
    vote({ voterId, requesterId, listeners, ratio = 0.5 }) {
        if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) throw new RangeError("Invalid skip ratio")
        const eligible = new Set(listeners.filter(m => !m.bot && !m.deafened).map(m => m.id))
        for (const id of this.#votes) if (!eligible.has(id)) this.#votes.delete(id)
        const required = Math.ceil(eligible.size * ratio)
        const result = status => ({ status, votes: this.#votes.size, required, listeners: eligible.size })
        if (!eligible.has(voterId)) return result("ineligible")
        if (voterId === requesterId || ratio === 0) return result("skip")
        const duplicate = this.#votes.has(voterId)
        this.#votes.add(voterId)
        if (this.#votes.size >= required) return result("skip")
        return result(duplicate ? "duplicate" : "voted")
    }
    reset() { this.#votes.clear() }
}
module.exports = { SkipVotes }
