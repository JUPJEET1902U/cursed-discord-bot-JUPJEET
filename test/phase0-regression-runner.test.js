const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { testEnvironment, discoverTests, runRegression } = require("../scripts/run-regression")
const output = { log() {}, error() {} }
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cursed-runner-"))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    fs.mkdirSync(path.join(root, "test")); return root
}
function file(root, name, contents = "") { fs.writeFileSync(path.join(root, "test", name), contents) }
test("environment excludes secrets and inherited runtime flags", () => {
    const env = testEnvironment({ PATH: "example", BOT_TOKEN: "secret", MONGO_URI: "secret", NODE_OPTIONS: "--require something", DASHBOARD_API_SECRET: "secret" })
    assert.deepEqual(env, { PATH: "example", NODE_ENV: "test", CI: "true" })
})
test("discovers sorted JS and TS tests, ignores non-tests", t => {
    const root = fixture(t); file(root, "z.test.ts"); file(root, "a.test.js"); file(root, "helper.js")
    assert.deepEqual(discoverTests(root), [path.join("test", "a.test.js"), path.join("test", "z.test.ts")])
})
test("runs all discovered tests even on failure and uses TS loader", t => {
    const root = fixture(t); file(root, "a.test.js"); file(root, "b.test.ts"); const calls = []
    const status = runRegression(root, { output, spawn(exe, args, opts) { calls.push({exe,args,opts}); return { status: calls.length === 1 ? 1 : 0 } } })
    assert.equal(status, 1); assert.equal(calls.length, 2)
    assert.deepEqual(calls[1].args.slice(0,2), ["--import", "tsx"]); assert.equal(calls[1].opts.shell, false)
})
test("dotenv guard blocks execution but allows template", t => {
    const root = fixture(t); file(root, "a.test.js"); fs.writeFileSync(path.join(root, ".env.local"), "")
    assert.equal(runRegression(root, { output, spawn() { assert.fail("must not spawn") } }), 1)
    fs.renameSync(path.join(root, ".env.local"), path.join(root, ".env.example"))
    assert.equal(runRegression(root, { output }), 0)
})
test("real subprocess failure is reported and succeeding tests still run", t => {
    const root = fixture(t); file(root, "a.test.js", "process.exitCode = 2"); file(root, "b.test.js", "process.exitCode = 0")
    assert.equal(runRegression(root, { output }), 1)
})
test("empty suite and subprocess timeout fail closed", t => {
    const root = fixture(t); assert.equal(runRegression(root, {output}), 1)
    file(root, "a.test.js"); assert.equal(runRegression(root, {output, spawn(){return {error:{code:"ETIMEDOUT"},status:null}}}), 1)
})
