const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createDeliveryGate } = require('../utils/deliveryGate')
test('concurrent and sequential duplicate deliveries execute once', async () => {
    const gate = createDeliveryGate(); let calls = 0; let release
    const first = gate.run('123', async () => { calls++; await new Promise(r => { release = r }) })
    assert.equal((await gate.run('123', () => calls++)).reason, 'duplicate')
    release(); await first
    assert.equal((await gate.run('123', () => calls++)).reason, 'duplicate')
    assert.equal(calls, 1)
})
test('failed deliveries cannot repeat side effects', async () => {
    const gate = createDeliveryGate(); let calls = 0
    await assert.rejects(gate.run('123', () => { calls++; throw Error('failed') }))
    assert.equal((await gate.run('123', () => calls++)).reason, 'duplicate'); assert.equal(calls, 1)
})
test('active reservations do not expire; completed entries expire', async () => {
    let time = 0; let release; const gate = createDeliveryGate({ttlMs: 10, now: () => time})
    const first = gate.run('123', () => new Promise(r => { release = r }))
    time = 50; assert.equal((await gate.run('123', () => {})).reason, 'duplicate')
    release(); await first; time = 59; assert.equal((await gate.run('123', () => {})).reason, 'duplicate')
    time = 60; assert.equal((await gate.run('123', () => {})).accepted, true)
})
test('capacity is bounded and invalid IDs never execute', async () => {
    let time = 0; const gate = createDeliveryGate({ttlMs: 10,maxEntries: 1,now: () => time})
    assert.equal((await gate.run(undefined, () => assert.fail())).reason, 'invalid')
    await gate.run('1', () => {})
    assert.equal((await gate.run('2', () => assert.fail())).reason, 'capacity')
    time = 10; assert.equal((await gate.run('2', () => {})).accepted, true)
})
