"use strict"
// Exercise the installed Lavalink client and CURSED's real runtime against a
// loopback v4 protocol fixture. No Discord login, provider, or database is used.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const { once, EventEmitter } = require("node:events")
const http = require("node:http")
const { WebSocketServer } = require("ws")
const { createMusic } = require("../music/runtime")

const GUILD="123456789012345678", VOICE="223456789012345678", BOT="323456789012345678", USER="423456789012345678"
const sessionId="isolated-test-session"
function track(name) {return {encoded:`encoded-${name}`,info:{identifier:name,isSeekable:true,author:"Test artist",length:120000,isStream:false,position:0,title:name,uri:`https://soundcloud.com/test/${name}`,artworkUrl:null,isrc:null,sourceName:"soundcloud"},pluginInfo:{},userData:{}}}
const info={version:{semver:"4.2.2",major:4,minor:2,patch:2},buildTime:0,git:{},jvm:"17",lavaplayer:"test",sourceManagers:["youtube"],filters:["volume","equalizer","timescale","karaoke"],plugins:[]}
function json(res,value,status=200){res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(value))}
async function until(predicate,deadline=10000){const start=Date.now();while(!predicate()){if(Date.now()-start>deadline)throw Error("Timed out waiting for protocol state");await new Promise(r=>setTimeout(r,25))}}

test("actual Lavalink v4 client connects, buffers DAVE voice packets, plays and transitions tracks and resumes node", {timeout:25000}, async t=>{
    let socket, connections=0, lastResumeHeader, voicePayload, sessionPatched=false, lastEnd
    const players=new Map(), played=[], identifiers=[]
    function send(value){if(socket?.readyState===1)socket.send(JSON.stringify(value))}
    const server=http.createServer(async(req,res)=>{
        try {
            const url=new URL(req.url,"http://127.0.0.1")
            assert.equal(req.headers.authorization,"fixture-password")
            if(url.pathname==="/v4/info")return json(res,info)
            if(url.pathname==="/v4/loadtracks"){const identifier=url.searchParams.get("identifier");identifiers.push(identifier);return json(res,{loadType:"search",data:[track(identifier.replace(/^(?:scsearch|ytsearch):/,""))]})}
            if(url.pathname===`/v4/sessions/${sessionId}`&&req.method==="PATCH"){sessionPatched=true;return json(res,{resuming:true,timeout:120})}
            if(url.pathname===`/v4/sessions/${sessionId}/players`)return json(res,[...players.values()])
            if(url.pathname===`/v4/sessions/${sessionId}/players/${GUILD}`){
                const old=players.get(GUILD)||{guildId:GUILD,track:null,paused:false,volume:50,state:{time:Date.now(),position:0,connected:true,ping:10},voice:{},filters:{}}
                if(req.method==="DELETE"){players.delete(GUILD);res.writeHead(204);return res.end()}
                const chunks=[];for await(const chunk of req)chunks.push(chunk);const payload=JSON.parse(Buffer.concat(chunks).toString())
                const next={...old,...payload,track:old.track,state:{...old.state,time:Date.now()}}
                if(payload.voice)voicePayload=payload.voice
                if(payload.track){
                    if(payload.track.encoded){const name=payload.track.encoded.replace(/^encoded-/,"");next.track={...track(name),userData:payload.track.userData||{}};played.push(name)}
                    else next.track=null
                }
                players.set(GUILD,next);json(res,next)
                setTimeout(()=>{
                    if(payload.voice)send({op:"playerUpdate",guildId:GUILD,state:next.state})
                    if(payload.track?.encoded)send({op:"event",type:"TrackStartEvent",guildId:GUILD,track:next.track})
                    else if(payload.track&&old.track){ lastEnd={op:"event",type:"TrackEndEvent",guildId:GUILD,track:old.track,reason:"stopped"};send(lastEnd) }
                }, payload.track?.encoded ? 100 : 10)
                return
            }
            json(res,{error:"unknown fixture route"},404)
        } catch(error){json(res,{error:"fixture error"},500)}
    })
    const ws=new WebSocketServer({server,path:"/v4/websocket"})
    ws.on("connection",(client,req)=>{
        socket=client;connections++;lastResumeHeader=req.headers["session-id"]
        assert.equal(req.headers.authorization,"fixture-password")
        const resumed=connections>1
        send({op:"ready",resumed,sessionId})
    })
    server.listen(0,"127.0.0.1");await once(server,"listening")
    t.after(async()=>{for(const client of ws.clients)client.terminate();ws.close();server.closeAllConnections();await new Promise(r=>server.close(r))})
    const client=new EventEmitter();client.user={id:BOT,username:"fixture-bot"}
    client.guilds={cache:new Map([[GUILD,{channels:{cache:new Map()},shard:{send(packet){
        if(packet.op!==4||!packet.d.channel_id)return
        // Server update first deliberately; the runtime must buffer it.
        queueMicrotask(()=>{client.emit("raw",{t:"VOICE_SERVER_UPDATE",d:{guild_id:GUILD,token:"fixture-voice-token",endpoint:"fixture.invalid"}});client.emit("raw",{t:"VOICE_STATE_UPDATE",d:{guild_id:GUILD,user_id:BOT,session_id:"fixture-voice-session",channel_id:VOICE,self_deaf:true,self_mute:false}})})
    }}}]])}
    const music=createMusic(client,{CURSED_MUSIC_ENABLED:"true",LAVALINK_HOST:"127.0.0.1",LAVALINK_PORT:String(server.address().port),LAVALINK_PASSWORD:"fixture-password"},{info(){},warn(){}})
    t.after(()=>music.close())
    await music.init();await until(()=>music.engine.ready()&&sessionPatched)
    await music.engine.search("https://www.youtube.com/watch?v=abcdefghijk",USER)
    assert.equal(identifiers[0],"https://www.youtube.com/watch?v=abcdefghijk")
    const add=query=>music.engine.play({guildId:GUILD,voiceChannelId:VOICE,textChannelId:VOICE,requesterId:USER,query})
    assert.equal((await add("first")).added,1)
    assert.equal(identifiers[1],"ytsearch:first")
    await until(()=>played.includes("first")&&music.engine.snapshot(GUILD).player.status==="playing")
    assert.deepEqual(voicePayload,{token:"fixture-voice-token",endpoint:"fixture.invalid",sessionId:"fixture-voice-session",channelId:VOICE})
    await add("second");await music.engine.action(GUILD,VOICE,"pause");await new Promise(r=>setTimeout(r,150));assert.equal(music.engine.snapshot(GUILD).player.status,"paused")
    await music.engine.action(GUILD,VOICE,"resume");await music.engine.action(GUILD,VOICE,"forceskip")
    await until(()=>played.includes("second")&&music.engine.snapshot(GUILD).player.current?.title==="second")
    assert.ok(lastEnd?.track.userData.cursedPlaybackId)
    send(lastEnd);await new Promise(r=>setTimeout(r,75))
    assert.equal(music.engine.snapshot(GUILD).player.current?.title,"second")
    socket.close(4000,"fixture reconnect")
    await until(()=>connections>1&&music.engine.ready(),12000)
    await until(()=>music.engine.snapshot(GUILD).player.status==="playing")
    assert.equal(lastResumeHeader,sessionId)
    assert.equal(music.engine.snapshot(GUILD).player.current.title,"second")
    await music.engine.action(GUILD,VOICE,"stop")
    assert.equal(music.engine.snapshot(GUILD).player,null)
})
