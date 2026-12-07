"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const { MusicEngine, validatedQuery } = require("../music/engine")
const { arrayMove, searchTracks, formatTime, startIdlePlayback, resetEmptyQueuePause } = require("../music/upstreamPlayback")

test("text search tries the other enabled provider after a load error or rejection; links never substitute", async () => {
    const calls = [], log = { warn() {} }, track = { encoded: "valid" }
    const target = { info: { sourceManagers: ["soundcloud", "youtube"] }, async search({ source }) {
        calls.push(source)
        if (source === "scsearch") return { loadType: "error", exception: { message: "Did not detect any supported formats" }, tracks: [] }
        if (source === "link") throw Error("login required")
        return { loadType: "search", tracks: [track] }
    } }
    assert.equal((await searchTracks(target, { query: "song" }, {}, "scsearch", log)).tracks[0], track)
    assert.deepEqual(calls, ["scsearch", "ytsearch"])
    await assert.rejects(searchTracks(target, { query: "https://soundcloud.com/artist/song" }, {}, "scsearch", log), /requires sign-in/)
    assert.deepEqual(calls, ["scsearch", "ytsearch", "link"])
    target.search = async ({ source }) => { if (source === "scsearch") throw Error("timeout"); return { loadType: "search", tracks: [track] } }
    assert.equal((await searchTracks(target, { query: "song" }, {}, "scsearch", log)).tracks[0], track)
})

test("playback fallback only matches exact metadata on the other provider once", async () => {
    const { alternateTrack } = require("../music/upstreamPlayback")
    const track = { info: { sourceName: "soundcloud", title: "Song", author: "Artist", duration: 10000 }, userData: { cursedTextRequest: true }, requester: { id: "1" } }
    const match = { info: { ...track.info, sourceName: "youtube" }, requester: track.requester }
    const player = { node: { info: { sourceManagers: ["youtube", "soundcloud"] } }, async search() { return { tracks: [{ info: { ...match.info, title: "Song (Remix)" } }, match] } } }
    assert.equal(await alternateTrack(player, track, { warn() {} }), match)
    assert.equal(match.userData.cursedFallbackAttempted, true)
    assert.equal(await alternateTrack(player, track, { warn() {} }), null)
    assert.equal(await alternateTrack(player, { ...track, userData: {} }, { warn() {} }), null)
})

test("playback exception replacement preserves pending tracks and ignores duplicate stale events", async () => {
    const { installEventGuard } = require("../music/eventGuard")
    const { engine, manager } = setup()
    await play(engine, "1", "10", "first")
    await play(engine, "1", "10", "next")
    const player = manager.getPlayer("1"), original = player.queue.current, pending = player.queue.tracks[0]
    original.info.author = "Artist"
    player.node = { info: { sourceManagers: ["youtube", "soundcloud"] } }
    const replacement = { ...original, encoded: "alternate", info: { ...original.info, sourceName: "youtube" }, userData: {} }
    player.search = async () => ({ loadType: "search", tracks: [replacement] })
    let lastUpdate, forwarded = 0
    const node = { async updatePlayer(data) { lastUpdate = data }, async handleEvent() { forwarded++ } }
    installEventGuard(node, () => player, (p) => engine.run(p.guildId, () => engine.recoverPlayback(p, p.queue.current)))
    player.play = async ({ clientTrack }) => { player.queue.current = clientTrack; await node.updatePlayer({ guildId: "1", playerOptions: { track: { encoded: clientTrack.encoded } } }) }
    await node.updatePlayer({ guildId: "1", playerOptions: { track: { encoded: original.encoded } } })
    const failed = { guildId: "1", track: lastUpdate.playerOptions.track, type: "TrackExceptionEvent" }
    await node.handleEvent(failed)
    await node.handleEvent(failed)
    await node.handleEvent({ ...failed, type: "TrackEndEvent" })
    assert.equal(player.queue.current, replacement)
    assert.deepEqual(player.queue.tracks, [pending])
    assert.equal(forwarded, 0)
    await engine.close()
})

test("failed initial playback keeps the remaining playlist available", async () => {
    const { engine, manager } = setup()
    const create = manager.createPlayer
    manager.createPlayer = opts => {
        const player = create(opts)
        const start = player.play
        let reject = true
        player.play = async function(options) {
            if (reject) { reject = false; this.queue.current = this.queue.tracks.shift(); throw Error("failed to start") }
            return start.call(this, options)
        }
        return player
    }
    await assert.rejects(engine.playQueries({ guildId: "1", voiceChannelId: "3", textChannelId: "4", requesterId: "10", queries: ["first", "next"] }), /could not start/)
    const player = manager.getPlayer("1")
    assert.equal(player.queue.current, null)
    assert.deepEqual(player.queue.tracks.map(t => t.encoded), ["next"])
    await play(engine, "1", "10", "later")
    assert.equal(player.queue.current.encoded, "next")
    await engine.close()
})

function setup(options = {}) {
    const manager = new EventEmitter()
    const players = new Map()
    const log = { warn() {} }
    manager.useable = true
    manager.getPlayer = id => players.get(id)
    manager.nodeManager = { nodes: new Map() }
    manager.createPlayer = ({ guildId, voiceChannelId }) => {
        const queue = { current: null, tracks: [], previous: [], async add(track, index) { this.tracks.splice(index ?? this.tracks.length, 0, track) },
            async splice(i, n, items = []) { return this.tracks.splice(i, n, ...items) }, async shuffle() { this.tracks.reverse() } }
        const player = { guildId, voiceChannelId, queue, connected: false, playing: false, paused: false,
            async search({ query }, requester) { return { loadType: "search", tracks: query === "missing" ? [] : [{ encoded: query, info: { title: query, identifier: query, sourceName: "soundcloud", duration: 10000, isSeekable: true }, requester }] } },
            async connect() { this.connected = true }, async play(options = {}) { queue.current = queue.tracks.shift(); this.playing = true; if(options.paused === false)this.paused=false; manager.emit("trackStart", this) },
            async skip() { this.playing = false; queue.current = null; if (queue.tracks.length) await this.play(); else manager.emit("queueEnd", this) },
            async destroy() { players.delete(guildId); manager.emit("playerDestroy", this) }, async pause() { this.paused = true }, async resume() { this.paused = false },
            async setVolume(value) { this.volume = value } }
        players.set(guildId, player)
        return player
    }
    const engine = new MusicEngine(manager, { log, ...options })
    return { engine, manager, players }
}
const play = (engine, guildId, requesterId, query) => engine.play({ guildId, voiceChannelId: "3", textChannelId: "4", requesterId, query })

test("valid search and known URLs, arbitrary schemes and URLs rejected", () => {
    assert.deepEqual(validatedQuery("artist song"), { query: "artist song", source: "scsearch" })
    assert.ok(validatedQuery("https://www.youtube.com/watch?v=abcdefghijk"))
    assert.ok(validatedQuery("https://soundcloud.com/artist/track"))
    assert.equal(validatedQuery("https://youtu.be/abcdefghijk?si=tracking").query,"https://www.youtube.com/watch?v=abcdefghijk")
    assert.throws(()=>validatedQuery("https://soundcloud.com/artist/track?secret_token=private"))
    for (const query of ["file:///song.mp3", "http://example.org/music", "https://example.org/song", "ftp://example.org/song", "ytsearch:song", "www.example.org/song", "https://www.youtube.com@other.example/watch", "https://www.youtube.com:444/watch"]) assert.throws(() => validatedQuery(query))
})

test("creates one player, serializes requests and keeps actual pending queue fair", async () => {
    const { engine, players } = setup()
    await Promise.all([play(engine, "1", "10", "first"), play(engine, "1", "10", "a"), play(engine, "1", "10", "b"), play(engine, "1", "20", "c"), play(engine, "2", "10", "separate")])
    assert.equal(players.size, 2)
    assert.equal(players.get("1").queue.current.info.title, "first")
    assert.deepEqual(players.get("1").queue.tracks.map(t => t.info.title), ["a", "c", "b"])
    assert.equal(players.get("2").queue.current.info.title, "separate")
    await engine.close()
})

test("unavailable nodes, invalid tracks, queue limits and guild voice boundaries", async () => {
    const { engine, manager, players } = setup({ maxTracks: 1 })
    manager.useable = false
    await assert.rejects(play(engine, "1", "10", "first"), /unavailable/)
    manager.useable = true
    await assert.rejects(play(engine, "1", "10", "missing"), /No playable/)
    assert.equal(players.size, 0)
    await play(engine, "1", "10", "first")
    await play(engine, "1", "10", "second")
    await assert.rejects(play(engine, "1", "10", "third"), /full/)
    await assert.rejects(engine.action("1", "9", "pause"), /voice channel/)
    await engine.close()
})

test("pause, resume, requester skip and idle player cleanup", async () => {
    const { engine, players } = setup({ idleMs: 5 })
    await play(engine, "1", "10", "first")
    const player = players.get("1")
    await engine.action("1", "3", "pause")
    assert.equal(player.paused, true)
    await engine.action("1", "3", "resume")
    const actor = { id: "10", listeners: [{ id: "10", bot: false, deafened: false }] }
    await engine.action("1", "3", "skip", null, actor)
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(players.size, 0)
    assert.equal(engine.sessions.size, 0)
    await engine.close()
})

test("settings enforce duplicates, queue limits and max volume, with explicit FIFO option", async () => {
    const { engine, players } = setup({ getSettings: () => ({ allowDuplicates: false, maxQueue: 3, maxVolume: 40, fairQueue: false }) })
    await play(engine, "1", "10", "one")
    await assert.rejects(play(engine, "1", "10", "one"), /No playable/)
    await Promise.all([play(engine, "1", "10", "two"), play(engine, "1", "10", "three"), play(engine, "1", "20", "four")])
    assert.deepEqual(players.get("1").queue.tracks.map(t=>t.encoded), ["two","three","four"])
    await assert.rejects(engine.action("1","3","volume",41), /server limit/)
    await engine.action("1","3","volume",40)
    assert.equal(players.get("1").volume,40)
    await engine.close()
    assert.equal(players.size,0)
})

test("playlist playback loads tracks atomically and rechecks voice authorization", async () => {
    const { engine, players } = setup()
    const base = { guildId:"1",voiceChannelId:"3",textChannelId:"4",requesterId:"10" }
    await assert.rejects(engine.playQueries({...base,queries:["one","missing"]}), /No playable/)
    assert.equal(players.size,0)
    let checks=0
    await assert.rejects(engine.playQueries({...base,queries:["one"],guard:()=>{if(++checks>1)throw Error("voice changed")}}),/voice changed/)
    assert.equal(players.size,0)
    const res=await engine.playQueries({...base,queries:["one","two","three"]})
    assert.equal(res.added,3)
    assert.deepEqual(players.get("1").queue.tracks.map(t=>t.encoded),["two","three"])
    await engine.close()
})

test("24/7 sessions stay connected when idle and queue revision tracks mutations",async()=>{
    const { engine, players } = setup({idleMs:5,getSettings:()=>({stayConnected:true})})
    await engine.join({guildId:"1",voiceChannelId:"3",textChannelId:"4"})
    await new Promise(resolve=>setTimeout(resolve,20))
    assert.equal(players.size,1)
    await play(engine,"1","10","one")
    await play(engine,"1","10","two")
    const before=engine.snapshot("1").player.queueRevision
    await engine.action("1","3","remove",1)
    assert.notEqual(engine.snapshot("1").player.queueRevision,before)
    await engine.close()
    assert.equal(players.size,0)
})

test("player and pending command capacity are bounded and empty voice channels are cleaned", async()=>{
    const {engine,players}=setup({maxGuildSessions:1,idleMs:5})
    await play(engine,"1","10","first")
    await assert.rejects(play(engine,"2","10","second"),/capacity/)
    let release; const gate=new Promise(r=>{release=r})
    const pending=Array.from({length:32},()=>engine.run("2",()=>gate))
    await assert.rejects(engine.run("2",()=>{}),/Too many/)
    release();await Promise.all(pending)
    engine.checkVoiceEmpty(players.get("1"),()=>false)
    await new Promise(r=>setTimeout(r,25));assert.equal(players.size,0)
    await engine.close();assert.equal(engine.pendingCount.size,0)
})

test("Tomato source dispatch selects enabled providers and loads links independently of text-search support", async()=>{
    const calls=[]
    const target={info:{sourceManagers:["youtube"]},async search(input){calls.push(input);return {loadType:"search",tracks:[{}]}}}
    await searchTracks(target,validatedQuery("song"),{id:"1"})
    await searchTracks(target,validatedQuery("https://www.youtube.com/watch?v=abcdefghijk"),{id:"1"})
    assert.deepEqual(calls.map(c=>c.source),["ytsearch","link"])
    target.info.sourceManagers=["soundcloud","youtube"]
    target.search=async input=>{calls.push(input);return {loadType:"search",tracks:input.source==="scsearch"?[]:[{}]}}
    await searchTracks(target,validatedQuery("song"),{id:"1"})
    assert.deepEqual(calls.slice(-2).map(c=>c.source),["scsearch","ytsearch"])
    target.info.sourceManagers=[]
    await assert.rejects(searchTracks(target,validatedQuery("song"),{id:"1"}),/No supported text-search/)
})

test("Tomato idle-start and JMusicBot queue-end reset recover stale pause while preserving an active paused track",async()=>{
    const {engine,manager,players}=setup()
    await engine.join({guildId:"1",voiceChannelId:"3",textChannelId:"4"})
    const player=players.get("1");player.paused=true;player.playing=true
    await play(engine,"1","10","first")
    assert.equal(player.queue.current.info.title,"first");assert.equal(player.paused,false)
    await engine.action("1","3","pause")
    await play(engine,"1","10","second")
    assert.equal(player.queue.current.info.title,"first");assert.equal(player.paused,true)
    player.queue.current=null;player.queue.tracks=[];player.playing=false;manager.emit("queueEnd",player)
    assert.equal(player.paused,false)
    player.connected=false
    assert.equal(await engine.join({guildId:"1",voiceChannelId:"3",textChannelId:"4"}),"Reconnected to voice channel.")
    await engine.close()
})

test("original queue movement and JMusicBot long-duration formatting are preserved",()=>{
    const initial=["a","b","c"];assert.deepEqual(arrayMove(initial,0,2),["b","c","a"]);assert.deepEqual(initial,["a","b","c"])
    assert.deepEqual(arrayMove(initial,-1,0),["c","a","b"])
    assert.equal(formatTime(90061000),"25:01:01");assert.equal(formatTime(500),"00:01");assert.equal(formatTime(0,true),"LIVE")
})
