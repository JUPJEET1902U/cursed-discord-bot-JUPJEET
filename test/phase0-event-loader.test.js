const { test } = require("node:test")
const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const { registerEvent, registerEvents } = require("../handlers/eventLoader")

test("same handler and event only register once, including batch registration", () => {
    const client = new EventEmitter(); let calls = 0
    const handler = () => { calls++ }
    const first = registerEvent(client, "message", handler)
    assert.equal(registerEvent(client, "message", handler), first)
    registerEvents(client, [{ name: "message", handler }])
    assert.equal(client.listenerCount("message"), 1)
    client.emit("message"); assert.equal(calls, 1)
})
test("different handlers, events and clients remain independent", () => {
    const a = new EventEmitter(), b = new EventEmitter(); let calls = 0
    const f = () => { calls++ }, g = () => { calls += 10 }
    registerEvent(a, "x", f); registerEvent(a, "x", g); registerEvent(a, "y", f); registerEvent(b, "x", f)
    a.emit("x"); a.emit("y"); b.emit("x"); assert.equal(calls, 13)
})
test("once registration is deduplicated and can be registered after firing", () => {
    const client = new EventEmitter(); let calls = 0
    const f = () => { calls++ }
    registerEvent(client, "ready", f, true); registerEvent(client, "ready", f, true)
    client.emit("ready"); client.emit("ready"); assert.equal(calls, 1)
    registerEvent(client, "ready", f, true); client.emit("ready"); assert.equal(calls, 2)
})
test("conflicting mode is rejected and manually removed listeners can be reattached", () => {
    const client = new EventEmitter(); const f = () => {}
    const wrapped = registerEvent(client, "x", f)
    assert.throws(() => registerEvent(client, "x", f, true), /Conflicting/)
    client.off("x", wrapped)
    registerEvent(client, "x", f, true); assert.equal(client.listenerCount("x"), 1)
})
test("failed registration rolls back bookkeeping", () => {
    const client = new EventEmitter(); const f = () => {}
    const on = client.on; client.on = () => { throw new Error("failed") }
    assert.throws(() => registerEvent(client, "x", f), /failed/)
    client.on = on; registerEvent(client, "x", f); assert.equal(client.listenerCount("x"), 1)
})
test("async handler failures are contained", async () => {
    const client = new EventEmitter()
    const wrapped = registerEvent(client, "x", async () => { throw new Error("expected test error") })
    await assert.doesNotReject(wrapped())
})
