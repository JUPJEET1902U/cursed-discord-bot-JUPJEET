'use strict'

// Process-local protection only. Active deliveries are never expired or evicted.
// A bounded capacity fails closed rather than risk replaying a completed command.
function createDeliveryGate({ ttlMs = 300_000, maxEntries = 100_000, now = Date.now } = {}) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(maxEntries) || maxEntries <= 0) throw new TypeError('Invalid delivery gate limits')
    const active = new Set()
    const completed = new Map()
    const waiters = new Set()
    let closed = false
    function prune(at) {
        for (const [id, expires] of completed) {
            if (expires > at) break
            completed.delete(id)
        }
    }
    async function run(id, handler) {
        if (typeof id !== 'string' || !/^\d{1,20}$/.test(id)) return { accepted: false, reason: 'invalid' }
        if (closed) return { accepted: false, reason: "draining" }
        const at = now()
        prune(at)
        if (active.has(id) || completed.has(id)) return { accepted: false, reason: 'duplicate' }
        if (active.size + completed.size >= maxEntries) return { accepted: false, reason: 'capacity' }
        active.add(id)
        try {
            return { accepted: true, value: await handler() }
        } finally {
            active.delete(id)
            completed.set(id, now() + ttlMs)
            if (active.size === 0) {
                for (const resolve of waiters) resolve()
                waiters.clear()
            }
        }
    }
    function drain() {
        closed = true
        if (!active.size) return Promise.resolve()
        return new Promise(resolve => waiters.add(resolve))
    }
    return { run, drain }
}
module.exports = { createDeliveryGate }
