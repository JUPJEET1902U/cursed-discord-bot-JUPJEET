"use strict"
// Durable at-most-one reservation per event key, backed by MongoDB's unique _id.
// No automatic lease expiry: a crash after granting Premium but before recording
// completion is ambiguous. Leave it blocked for operator reconciliation instead
// of risking a duplicate grant. No secrets or raw payment bodies are stored.
function createPaymentJournal({ collection, now = () => new Date() }) {
    const writeConcern = { w: "majority" }
    const validKey = key => typeof key === "string" && /^[a-z0-9:_-]{1,128}:[a-f0-9]{64}$/.test(key)
    async function reserve(key) {
        if (!validKey(key)) return "invalid"
        const db = collection()
        try {
            const result = await db.insertOne({ _id: key, state: "processing", createdAt: now(), updatedAt: now() }, { writeConcern })
            if (!result.acknowledged) throw new Error("Unacknowledged payment reservation")
            return "reserved"
        } catch (err) {
            if (err?.code !== 11000) throw err
            const record = await db.findOne({ _id: key }, { readPreference: "primary", readConcern: { level: "majority" } })
            return record?.state === "completed" ? "completed" : "processing"
        }
    }
    async function transition(key, state) {
        if (!validKey(key)) throw new Error("Invalid payment key")
        const result = await collection().updateOne({ _id: key, state: "processing" }, { $set: { state, updatedAt: now() } }, { writeConcern })
        if (!result.acknowledged || result.matchedCount !== 1) throw new Error("Payment state transition unavailable")
    }
    return { reserve, complete: key => transition(key, "completed"), review: key => transition(key, "review") }
}
module.exports = { createPaymentJournal }
