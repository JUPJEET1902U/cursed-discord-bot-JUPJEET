const {test}=require("node:test")
const assert=require("node:assert/strict")
const {createPaymentJournal}=require("../utils/paymentJournal")
const key="kofi:"+"a".repeat(64)
function fixture(){
    const records=new Map()
    const db={
        async insertOne(doc){if(records.has(doc._id))throw Object.assign(new Error("duplicate"),{code:11000});records.set(doc._id,{...doc});return {acknowledged:true}},
        async findOne(query){return records.get(query._id)},
        async updateOne(query,update){const doc=records.get(query._id);if(!doc||doc.state!==query.state)return {acknowledged:true,matchedCount:0};Object.assign(doc,update.$set);return {acknowledged:true,matchedCount:1}}
    }
    return {records,make:()=>createPaymentJournal({collection:()=>db})}
}
test("only one instance reserves a payment, completion survives journal recreation",async()=>{
    const f=fixture();const a=f.make(),b=f.make()
    const result=await Promise.all([a.reserve(key),b.reserve(key)])
    assert.deepEqual(result.sort(),["processing","reserved"])
    await a.complete(key);assert.equal(await f.make().reserve(key),"completed")
})
test("uncertain payment remains blocked until manual reconciliation",async()=>{
    const f=fixture();const a=f.make()
    assert.equal(await a.reserve(key),"reserved");await a.review(key)
    assert.equal(f.records.get(key).state,"review");assert.equal(await f.make().reserve(key),"processing")
})
test("database errors and invalid keys never permit a payment",async()=>{
    const journal=createPaymentJournal({collection(){throw Error("offline")}})
    assert.equal(await journal.reserve("invalid"),"invalid")
    await assert.rejects(journal.reserve(key),/offline/)
})
