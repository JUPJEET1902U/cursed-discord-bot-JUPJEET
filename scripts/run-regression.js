"use strict"
const fs = require("node:fs")
const path = require("node:path")
const { spawnSync } = require("node:child_process")

// Pass only platform/runtime essentials, never inherited bot or database secrets.
function testEnvironment(source = process.env) {
    const allowed = new Set(["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LANG", "LC_ALL", "TZ"])
    const env = Object.fromEntries(Object.entries(source).filter(([key]) => allowed.has(key.toUpperCase())))
    return { ...env, NODE_ENV: "test", CI: "true" }
}

function discoverTests(root) {
    return fs.readdirSync(path.join(root, "test"), { withFileTypes: true })
        .filter(entry => entry.isFile() && /\.test\.(js|ts)$/.test(entry.name))
        .map(entry => path.join("test", entry.name)).sort()
}

function runRegression(root, { timeout = 120_000, spawn = spawnSync, output = console } = {}) {
    // The project has dotenv consumers. Refuse a workspace with actual dotenv files.
    const dotenv = fs.readdirSync(root).filter(name => /^\.env(?:\.|$)/i.test(name) && !/^\.env\.(example|sample|template)$/i.test(name))
    if (dotenv.length) {
        output.error("Refusing to run regression tests in a workspace containing live dotenv files. Use a clean disposable checkout.")
        return 1
    }
    const files = discoverTests(root)
    if (!files.length) { output.error("No regression tests found."); return 1 }
    let failed = 0
    for (const file of files) {
        output.log(`\n=== ${file} ===`)
        const args = file.endsWith(".ts") ? ["--import", "tsx", file] : [file]
        const result = spawn(process.execPath, args, { cwd: root, env: testEnvironment(), stdio: "inherit", timeout, windowsHide: true, shell: false })
        if (result.error || result.status !== 0) {
            failed++
            output.error(`FAIL ${file}: ${result.error?.code ?? result.signal ?? result.status}`)
        } else output.log(`PASS ${file}`)
    }
    output.log(`\nRegression summary: ${files.length - failed} passed, ${failed} failed, ${files.length} total files.`)
    return failed ? 1 : 0
}

if (require.main === module) {
    try { process.exitCode = runRegression(path.resolve(__dirname, "..")) }
    catch (err) { console.error(err.message); process.exitCode = 1 }
}
module.exports = { testEnvironment, discoverTests, runRegression }
