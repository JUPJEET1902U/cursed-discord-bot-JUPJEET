const { test } = require("node:test")
const assert = require("node:assert/strict")
const { readiness, audioReadiness } = require("../utils/readiness")
const { registrationMode, registerConfiguredCommands, basicInvitePermissions } = require("../utils/commandRegistration")
const { createDeliveryGate } = require("../utils/deliveryGate")
test("readiness requires Discord and configured database; shutdown fails closed", () => {
    assert.equal(readiness({ botReady:false, mongoReady:true, mongoRequired:true }).ready,false)
    assert.equal(readiness({ botReady:true, mongoReady:false, mongoRequired:true }).ready,false)
    assert.equal(readiness({ botReady:true, mongoReady:false, mongoRequired:false }).ready,true)
    assert.equal(readiness({ botReady:true, mongoReady:true, mongoRequired:true, draining:true }).ready,false)
})
test("staging may require audio readiness without making optional music take down core features",()=>{
    assert.deepEqual(audioReadiness({enabled:false,required:false,engineReady:false}),{ready:true,music:"disabled"})
    assert.deepEqual(audioReadiness({enabled:true,required:false,engineReady:false}),{ready:true,music:"unavailable"})
    assert.deepEqual(audioReadiness({enabled:true,required:true,engineReady:false}),{ready:false,music:"unavailable"})
    assert.deepEqual(audioReadiness({enabled:true,required:true,engineReady:true}),{ready:true,music:"connected"})
    assert.equal(audioReadiness({enabled:false,required:true,engineReady:true}).ready,false)
})
test("registration is off by default, global requires explicit opt-in", async () => {
    assert.deepEqual(await registerConfiguredCommands({env:{},createRest(){assert.fail("REST must not start")}}),{mode:"off",count:0})
    assert.throws(()=>registrationMode({CURSED_COMMAND_REGISTRATION:"global"}))
    assert.throws(()=>registrationMode({CURSED_COMMAND_REGISTRATION:"guild"}))
    assert.equal(registrationMode({CURSED_COMMAND_REGISTRATION:"global",CURSED_ALLOW_GLOBAL_REGISTRATION:"true"}),"global")
    assert.equal(BigInt(basicInvitePermissions)&8n,0n)
})
test("guild-scoped registration upserts without bulk deletion", async () => {
    const calls=[]
    const result=await registerConfiguredCommands({env:{CURSED_COMMAND_REGISTRATION:"guild",CURSED_COMMAND_GUILD_ID:"123456789012345678"},applicationId:"app",commands:[{toJSON:()=>({name:"ping"})}],routes:{applicationGuildCommands:(a,b)=>a+"/"+b},createRest:()=>({post:async(route,data)=>calls.push([route,data])})})
    assert.deepEqual(result,{mode:"guild",count:1})
    assert.deepEqual(calls,[["app/123456789012345678",{body:{name:"ping"}}]])
})
test("draining stops new deliveries and waits for active ones",async()=>{
    const gate=createDeliveryGate();let release
    const pending=gate.run("1",()=>new Promise(r=>release=r))
    let drained=false;const drain=gate.drain().then(()=>drained=true)
    assert.equal((await gate.run("2",()=>assert.fail())).reason,"draining")
    assert.equal(drained,false);release();await pending;await drain;assert.equal(drained,true)
})
