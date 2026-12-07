"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const { FairQueue } = require("../music/fairQueue")
const { SkipVotes } = require("../music/skipVotes")
const track = (id, requesterId) => ({ id, requesterId })
const ids = queue => queue.snapshot().map(t => t.id)
test("upstream fair insertion interleaves requester rounds", () => {
    const q = new FairQueue()
    q.add(track("a1","1")); q.add(track("a2","1")); q.add(track("a3","1"))
    assert.equal(q.add(track("b1","2")),1)
    assert.equal(q.add(track("b2","2")),3)
    assert.equal(q.add(track("c1","3")),2)
    assert.deepEqual(ids(q),["a1","b1","c1","a2","b2","a3"])
})
test("single requester retains order and queue supports removal", () => {
    const q = new FairQueue()
    q.add(track("a","1"));q.add(track("b","1"));q.add(track("c","1"))
    assert.equal(q.shift().id,"a");assert.equal(q.remove(1).id,"c");assert.equal(q.peek().id,"b")
    q.clear();assert.equal(q.shift(),null)
})
test("snowflakes do not lose numeric precision and queue is bounded", () => {
    const q = new FairQueue({maxTracks:3})
    q.add(track("a","123456789012345678"));q.add(track("b","123456789012345678"));q.add(track("c","123456789012345679"))
    assert.deepEqual(ids(q),["a","c","b"])
    assert.throws(()=>q.add(track("d","1")),/full/)
    assert.throws(()=>new FairQueue().add(track("d",1)),TypeError)
})
test("queue snapshots cannot mutate requester identity", () => {
    const q=new FairQueue();const input=track("a","1");q.add(input);input.requesterId="2";q.snapshot()[0].requesterId="3"
    assert.equal(q.peek().requesterId,"1")
})
const members = ["1","2","3","4","5"].map(id=>({id,bot:false,deafened:false}))
test("skip votes round upward, ignore duplicates, and skip at threshold", () => {
    const vote=new SkipVotes();const args={requesterId:"5",listeners:members,ratio:0.5}
    assert.deepEqual(vote.vote({...args,voterId:"1"}),{status:"voted",votes:1,required:3,listeners:5})
    assert.equal(vote.vote({...args,voterId:"1"}).status,"duplicate")
    assert.equal(vote.vote({...args,voterId:"2"}).status,"voted")
    assert.equal(vote.vote({...args,voterId:"3"}).status,"skip")
})
test("requester and zero ratio bypass voting only for eligible listeners", () => {
    const vote=new SkipVotes()
    assert.equal(vote.vote({voterId:"5",requesterId:"5",listeners:members}).status,"skip")
    assert.equal(vote.vote({voterId:"1",requesterId:"5",listeners:members,ratio:0}).status,"skip")
    assert.equal(vote.vote({voterId:"9",requesterId:"9",listeners:members,ratio:0}).status,"ineligible")
})
test("deafened, bot, and departed listeners cannot contribute; reset for next track", () => {
    const vote=new SkipVotes();const args={requesterId:"5",listeners:members,ratio:1}
    vote.vote({...args,voterId:"1"})
    const listeners=[{id:"1",deafened:true},{id:"2"},{id:"3"},{id:"4",bot:true}]
    assert.deepEqual(vote.vote({...args,listeners,voterId:"2"}),{status:"voted",votes:1,required:2,listeners:2})
    assert.equal(vote.vote({...args,listeners,voterId:"4"}).status,"ineligible")
    vote.reset();assert.equal(vote.vote({...args,listeners,voterId:"3"}).votes,1)
    assert.throws(()=>vote.vote({...args,voterId:"2",ratio:2}),RangeError)
})
