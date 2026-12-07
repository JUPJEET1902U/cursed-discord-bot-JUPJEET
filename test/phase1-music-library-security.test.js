"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const { PermissionFlagsBits, ChannelType, Collection } = require("discord.js")
const { createLibrary, applyLibraryMutation, MAX_PLAYLISTS, MAX_TRACKS, MAX_HISTORY } = require("../music/library")
const { settingsFrom, validateSettings, parseSettingValue } = require("../music/settings")
const { authorize, nowPlaying, commands } = require("../commands/music")
const { authentication, resolveActor, validateGuildSettings, createDashboardMusicRouter } = require("../api/dashboardMusic")
const { createDirectRelay, isPublicIPv4, parseSource } = require("../music/directRelay")
const { publicTrack } = require("../music/engine")
const { compatibleNode } = require("../music/runtime")
const { EventEmitter } = require("node:events")
const { PassThrough, Writable } = require("node:stream")
const { once } = require("node:events")
const express = require("express")
const A="123456789012345678", B="223456789012345678", USER="323456789012345678", OTHER="423456789012345678", VOICE="523456789012345678", ROLE="623456789012345678", TEXT="723456789012345678"

function fakeModel() {
    const rows=new Map(), key=f=>`${f.guildId}:${f.userId}`
    return { findOne(filter) { return { lean(){return this}, async maxTimeMS(){return structuredClone(rows.get(key(filter))||null)} } },
        async updateOne(filter, update, options) {
            const id=key(filter), old=rows.get(id)
            if(old && old.revision!==filter.revision) {if(options.upsert)throw Object.assign(Error("duplicate"),{code:11000});return {modifiedCount:0}}
            if(!old&&!options.upsert)return {modifiedCount:0}
            rows.set(id,{...filter,...structuredClone(update.$set),revision:filter.revision+1})
            return {modifiedCount:old?1:0,upsertedCount:old?0:1}
        } }
}
test("Mongo music libraries are isolated by guild and user with optimistic concurrent mutations",async()=>{
    const model=fakeModel(), lib=createLibrary(model,()=>true)
    await lib.mutate(A,USER,"create",{name:"mix"})
    await Promise.all([lib.mutate(A,USER,"add",{name:"mix",track:"first"}),lib.mutate(A,USER,"add",{name:"mix",track:"second"})])
    assert.equal((await lib.read(A,USER)).playlists[0].tracks.length,2)
    assert.deepEqual((await lib.read(A,OTHER)).playlists,[])
    assert.deepEqual((await lib.read(B,USER)).playlists,[])
    const reloaded=createLibrary(model,()=>true)
    assert.equal((await reloaded.read(A,USER)).playlists[0].name,"mix")
    await reloaded.mutate(A,USER,"favorite",{track:"first"}); await reloaded.mutate(A,USER,"favorite",{track:"first"})
    assert.equal((await reloaded.read(A,USER)).playlists.find(p=>p.name==="favorites").tracks.length,1)
    await assert.rejects(createLibrary(model,()=>false).read(A,USER),/unavailable/)
})
test("library limits, invalid inputs, bounded history and queue saving",()=>{
    const data={playlists:[],history:[]}
    for(let i=0;i<MAX_PLAYLISTS;i++)applyLibraryMutation(data,"create",{name:`list${i}`})
    assert.throws(()=>applyLibraryMutation(data,"create",{name:"too-many"}),/limit/)
    for(let i=0;i<MAX_TRACKS;i++)applyLibraryMutation(data,"add",{name:"list0",track:`track ${i}`})
    assert.throws(()=>applyLibraryMutation(data,"add",{name:"list0",track:"one more"}),/limit/)
    assert.throws(()=>applyLibraryMutation(data,"add",{name:"list1",track:"file:///local.mp3"}))
    for(let i=0;i<MAX_HISTORY+4;i++)applyLibraryMutation(data,"history",{track:`track ${i}`})
    assert.equal(data.history.length,MAX_HISTORY)
    assert.equal(data.history[0].title,`track ${MAX_HISTORY+3}`)
    applyLibraryMutation(data,"delete",{name:"list1"});applyLibraryMutation(data,"savequeue",{name:"saved",tracks:["one","two"]})
    assert.equal(data.playlists.find(p=>p.name==="saved").tracks.length,2)
})
function actor({manager=false,dj=false,voiceId=VOICE}={}){
    const guild={id:A,members:{me:{id:"bot"},cache:new Collection()},roles:{cache:new Collection()},channels:{cache:new Collection()},systemChannelId:TEXT}
    const voice={id:voiceId,type:ChannelType.GuildVoice,permissionsFor:()=>({has:()=>true})}
    const member={id:USER,guild,voice:{channel:voice},permissions:{has:flag=>manager&&flag===PermissionFlagsBits.ManageGuild},roles:{cache:new Collection(dj?[[ROLE,{}]]:[])}}
    guild.members.cache.set(USER,member);guild.members.fetch=async()=>member
    guild.roles.cache.set(ROLE,{id:ROLE});guild.channels.cache.set(VOICE,voice);guild.channels.cache.set(TEXT,{id:TEXT,type:ChannelType.GuildText,isTextBased:()=>true,permissionsFor:()=>({has:()=>true})})
    const player={voiceChannelId:VOICE,queue:{current:{requester:{id:OTHER}},tracks:[],previous:[]}}
    const engine={manager:{getPlayer:()=>player}}
    const client={isReady:()=>true,guilds:{cache:new Collection([[A,guild]])},cursedMusic:{engine}}
    return {guild,member,client,channelId:TEXT,player,engine}
}
test("DJ roles, command permissions, voice boundaries and manager controls",()=>{
    const ordinary=actor(), dj=actor({dj:true}), manager=actor({manager:true}), outside=actor({voiceId:B})
    assert.throws(()=>authorize(ordinary,"pause",{control:true},{}),/Only a DJ/)
    assert.doesNotThrow(()=>authorize(dj,"pause",{control:true},{music:{djRoleId:ROLE}}))
    assert.doesNotThrow(()=>authorize(manager,"forceskip",{control:true},{}))
    assert.throws(()=>authorize(outside,"pause",{control:true},{}),/bot's voice channel/)
    assert.throws(()=>authorize(ordinary,"play",{}, {music:{djOnly:true}}),/DJ role/)
    assert.throws(()=>authorize(ordinary,"play",{}, {music:{djOnlyCommands:["play"]}}),/DJ role/)
    assert.throws(()=>authorize(ordinary,"play",{}, {music:{requestChannelId:B}}),/request channel/)
    assert.throws(()=>authorize(ordinary,"play",{}, {music:{allowedVoiceChannelIds:[B]}}),/not enabled/)
    assert.throws(()=>authorize(manager,"play",{}, {disabledCommands:["!play"]}),/disabled/)
    assert.throws(()=>authorize(manager,"play",{}, {disabledModules:["music"]}),/disabled/)
})
test("dashboard requires bearer token, live guild membership and Manage Guild",async()=>{
    const old=process.env.DASHBOARD_API_SECRET;process.env.DASHBOARD_API_SECRET="test-only"
    try {
        const run=token=>{let status=200,next=false;const response={status(code){status=code;return this},json(){return this}};authentication({get:()=>token},response,()=>next=true);return {status,next}}
        assert.deepEqual(run("Bearer incorrect"),{status:401,next:false});assert.deepEqual(run("Bearer test-only"),{status:200,next:true})
        const valid=actor({manager:true}), req={params:{guildId:A},get:()=>USER}
        assert.equal((await resolveActor(()=>valid.client,req)).member.id,USER)
        await assert.rejects(resolveActor(()=>actor().client,req),/Manage Server/)
        await assert.rejects(resolveActor(()=>valid.client,{...req,params:{guildId:B}}),/not in this server/)
        valid.guild.members.fetch=async()=>({...valid.member,guild:{id:B}})
        await assert.rejects(resolveActor(()=>valid.client,req),/Manage Server/)
    } finally {if(old===undefined)delete process.env.DASHBOARD_API_SECRET;else process.env.DASHBOARD_API_SECRET=old}
})
test("settings are validated and role/channel references cannot cross servers",()=>{
    const {guild}=actor()
    const defaults=settingsFrom()
    assert.equal(validateGuildSettings(guild,defaults,{djRoleId:ROLE,allowedVoiceChannelIds:[VOICE],requestChannelId:TEXT}).djRoleId,ROLE)
    assert.throws(()=>validateGuildSettings(guild,defaults,{djRoleId:B}),/DJ role/)
    assert.throws(()=>validateGuildSettings(guild,defaults,{allowedVoiceChannelIds:[B]}),/voice channel/)
    assert.throws(()=>validateSettings({maxVolume:101},defaults),/maxVolume/)
    assert.throws(()=>validateSettings({unknown:true},defaults),/Invalid/)
    assert.equal(parseSettingValue("djRoleId",`<@&${ROLE}>`),ROLE)
    assert.equal(parseSettingValue("requestChannelId","none"),null)
    assert.equal(parseSettingValue("djOnly","on"),true)
    assert.equal(parseSettingValue("skipRatio","0.6"),0.6)
    assert.deepEqual(parseSettingValue("allowedVoiceChannelIds",`<#${VOICE}>`),[VOICE])
    assert.deepEqual(parseSettingValue("djOnlyCommands","!play,/pause"),["play","pause"])
})
test("actual Express music routes reject unauthenticated and cross-guild operations and pass an authenticated voice control",async t=>{
    const old=process.env.DASHBOARD_API_SECRET;process.env.DASHBOARD_API_SECRET="fixture-only"
    t.after(()=>{if(old===undefined)delete process.env.DASHBOARD_API_SECRET;else process.env.DASHBOARD_API_SECRET=old})
    const context=actor({manager:true}), calls=[]
    context.engine.snapshot=()=>({available:true,player:null,nodes:[{connected:true,sources:["soundcloud"]}]})
    context.engine.action=async(guildId,voiceId,action,value,actor)=>{actor.guard();calls.push({guildId,voiceId,action,value,userId:actor.id});return "Paused."}
    const app=express();app.use(express.json());app.use(createDashboardMusicRouter(()=>context.client))
    const server=app.listen(0,"127.0.0.1");await once(server,"listening")
    t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))})
    const base=`http://127.0.0.1:${server.address().port}/guilds/`
    const headers={authorization:"Bearer fixture-only","x-cursed-user-id":USER,"content-type":"application/json"}
    assert.equal((await fetch(`${base}${A}/music`)).status,401)
    assert.equal((await fetch(`${base}${B}/music`,{headers})).status,404)
    const state=await fetch(`${base}${A}/music`,{headers});assert.equal(state.status,200);assert.equal((await state.json()).data.available,true)
    const stale=await fetch(`${base}${A}/music/action`,{method:"POST",headers,body:JSON.stringify({action:"remove",value:1})});assert.equal(stale.status,422)
    const action=await fetch(`${base}${A}/music/action`,{method:"POST",headers,body:JSON.stringify({action:"pause",userId:OTHER})});assert.equal(action.status,200)
    assert.deepEqual(calls,[{guildId:A,voiceId:VOICE,action:"pause",value:undefined,userId:USER}])
})
test("direct catalog rejects unapproved sources, private destinations and keeps relay tokens out of public data",()=>{
    assert.equal(isPublicIPv4("8.8.8.8"),true);assert.equal(isPublicIPv4("10.20.30.40"),false);assert.equal(isPublicIPv4("127.0.0.1"),false);assert.equal(isPublicIPv4("::1"),false)
    assert.throws(()=>parseSource("http://audio.example.com/radio"));assert.throws(()=>parseSource("https://127.0.0.1/radio"))
    const relay=createDirectRelay({MUSIC_DIRECT_SOURCES_JSON:JSON.stringify({"radio:radio1":"https://audio.example.com/radio"}),MUSIC_RELAY_BASE_URL:"http://127.0.0.1:3000"})
    const result=relay.resolve("radio:radio1")
    assert.ok(result.query.startsWith("http://127.0.0.1:3000/internal/music-stream/"));assert.equal(relay.resolve("radio:unknown"),null)
    const publicData=publicTrack({info:{uri:result.query,title:result.query},userData:{cursedQuery:"radio:radio1"}})
    assert.equal(publicData.title,"radio:radio1");assert.equal(publicData.uri,null);assert.equal(publicData.query,"radio:radio1");assert.ok(!JSON.stringify(publicData).includes(result.query))
    relay.close()
})
test("direct relay denies invalid authorization or non-public DNS without opening an upstream connection",async()=>{
    let requested=0
    const relay=createDirectRelay({MUSIC_DIRECT_SOURCES_JSON:JSON.stringify({"radio:test":"https://audio.example.com/radio"}),MUSIC_RELAY_BASE_URL:"http://127.0.0.1:3000"},{resolve4:async()=>["10.0.0.1"],request(){requested++;throw Error("Unexpected upstream")}})
    const token=relay.resolve("radio:test").query.split("/").at(-1)
    const response=()=>Object.assign(new EventEmitter(),{code:200,sendStatus(code){this.code=code;return this}})
    const req={params:{alias:"radio:test",token:"0".repeat(64)},get:()=>null,method:"GET"}
    let res=response();await relay.serve(req,res);assert.equal(res.code,404)
    res=response();req.params.token=token;await relay.serve(req,res);assert.equal(res.code,502);assert.equal(requested,0)
    relay.close()
})
test("direct relay pins a public DNS result, accepts bounded audio and declines redirects",async()=>{
    let mode="audio", requested=0
    const relay=createDirectRelay({MUSIC_DIRECT_SOURCES_JSON:JSON.stringify({"direct:test":"https://audio.example.com/song.mp3"}),MUSIC_RELAY_BASE_URL:"http://127.0.0.1:3000"},{resolve4:async()=>["8.8.8.8"],request(_url,options,callback){
        requested++;options.lookup("audio.example.com",{},(_error,address,family)=>{assert.equal(address,"8.8.8.8");assert.equal(family,4)})
        const req=new EventEmitter();req.destroy=()=>{};req.end=()=>queueMicrotask(()=>{const upstream=new PassThrough();upstream.statusCode=mode==="audio"?200:302;upstream.headers={"content-type":"audio/mpeg"};callback(upstream);upstream.end(Buffer.from("audio fixture"))});return req
    }})
    const token=relay.resolve("direct:test").query.split("/").at(-1)
    const req={params:{alias:"direct:test",token},get:()=>null,method:"GET"}
    const makeRes=()=>{const pieces=[];const res=new Writable({write(chunk,_encoding,done){pieces.push(chunk);done()}});res.code=200;res.set=()=>res;res.status=code=>{res.code=code;return res};res.sendStatus=code=>{res.code=code;res.end();return res};return {res,pieces}}
    let {res,pieces}=makeRes();const finish=new Promise(r=>res.on("finish",r));await relay.serve(req,res);await finish;assert.equal(Buffer.concat(pieces).toString(),"audio fixture")
    mode="redirect";({res}=makeRes());const denied=new Promise(r=>res.on("finish",r));await relay.serve(req,res);await denied;assert.equal(res.code,502);assert.equal(requested,2)
    relay.close()
})
test("Discord command registration preserves the moderator history command, player panel has native controls and DAVE compatibility",()=>{
    assert.ok(commands.some(c=>c.toJSON().name==="musichistory"));assert.ok(!commands.some(c=>c.toJSON().name==="history"))
    assert.ok(commands.some(c=>c.toJSON().name==="musicsettings"&&c.toJSON().options.length===2))
    const panel=nowPlaying({queue:{current:{info:{title:"Track",author:"Artist",duration:120000},requester:{id:USER}},tracks:[]},position:30000,volume:50,paused:false})
    assert.equal(panel.embeds[0].toJSON().title,"Track");assert.equal(panel.components.flatMap(row=>row.toJSON().components).length,7)
    assert.equal(compatibleNode({info:{version:{major:4,minor:2}}}),true);assert.equal(compatibleNode({info:{version:{major:4,minor:1}}}),false)
})
