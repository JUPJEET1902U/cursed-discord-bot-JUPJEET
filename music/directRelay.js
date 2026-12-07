"use strict"

const https = require("node:https")
const dns = require("node:dns/promises")
const crypto = require("node:crypto")
const net = require("node:net")
const { Transform, pipeline } = require("node:stream")

const ALIAS = /^(?:radio|direct):[a-z0-9-]{1,32}$/
const AUDIO = /^(?:audio\/(?:mpeg|mp3|aac|aacp|ogg|opus|wav|wave|x-wav|flac|x-flac|mp4|webm)|application\/ogg)(?:\s*;|$)/i

function isPublicIPv4(address) {
    if (net.isIP(address) !== 4) return false
    const [a,b,c] = address.split(".").map(Number)
    return !(a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0 || b === 2 || b === 88 && c === 99) || a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113 || a >= 224)
}

function parseSource(value) {
    if (typeof value !== "string" || value.length > 400) throw new Error("Invalid direct audio source")
    const url = new URL(value)
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash || net.isIP(url.hostname) || !url.hostname.includes(".")) throw new Error("Direct audio sources must use a public HTTPS hostname and no credentials or query string")
    return url
}

function createDirectRelay(env, { resolve4 = dns.resolve4, request = https.request } = {}) {
    const raw = env.MUSIC_DIRECT_SOURCES_JSON
    if (!raw) return null
    const entries = JSON.parse(raw)
    if (!entries || typeof entries !== "object" || Array.isArray(entries) || Object.keys(entries).length > 50) throw new Error("Invalid direct source catalog")
    const catalog = new Map(Object.entries(entries).map(([alias, value]) => { if (!ALIAS.test(alias)) throw new Error("Invalid direct source alias"); return [alias, parseSource(value)] }))
    const base = new URL(env.MUSIC_RELAY_BASE_URL)
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== "/") throw new Error("Invalid internal music relay base URL")
    const key = crypto.randomBytes(32)
    const signature = alias => crypto.createHmac("sha256", key).update(alias).digest("hex")
    let active = 0
    const requests = new Set()
    function resolve(rawQuery) {
        const value = typeof rawQuery === "string" ? rawQuery.trim() : ""
        const alias = catalog.has(value) ? value : [...catalog].find(([, url]) => url.href === value)?.[0]
        if (!alias) return null
        return { query: new URL(`/internal/music-stream/${alias}/${signature(alias)}`, base).href, originalQuery: alias }
    }
    function matches(url) {
        for (const alias of catalog.keys()) if (resolve(alias).query === url) return alias
        return null
    }
    async function serve(req, res) {
        const { alias, token } = req.params
        const expected = signature(alias || "")
        if (!catalog.has(alias) || !/^[a-f0-9]{64}$/.test(token || "") || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return res.sendStatus(404)
        if (active >= 16) return res.sendStatus(503)
        const url = catalog.get(alias)
        active++
        let upstream, timeout, released = false
        const release = () => {
            if (released) return; released = true; active--; clearTimeout(timeout); if (upstream) requests.delete(upstream)
        }
        res.once("close", () => { upstream?.destroy(); release() })
        try {
            let dnsTimer
            const addresses = await Promise.race([resolve4(url.hostname), new Promise((_resolve,reject) => { dnsTimer=setTimeout(()=>reject(new Error("DNS resolution timeout")),5000); dnsTimer.unref?.() })]).finally(()=>clearTimeout(dnsTimer))
            if (!addresses?.length || addresses.some(address => !isPublicIPv4(address))) throw new Error("Invalid destination")
            if (res.destroyed) return release()
            const headers = { Accept: "audio/*, application/ogg", "Accept-Encoding": "identity" }
            const range = req.get("range")
            if (range && /^bytes=\d{1,12}-\d{0,12}$/.test(range)) headers.Range = range
            upstream = request(url, { method: req.method, headers, family: 4, autoSelectFamily: false, lookup: (_host, _options, callback) => callback(null, addresses[0], 4), timeout: 30000 }, response => {
                // Reject all redirects and unknown content types; only an explicit
                // trusted source with DNS pinned to a public address can be streamed.
                if (![200, 206].includes(response.statusCode) || !AUDIO.test(response.headers["content-type"] || "") || response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") {
                    response.destroy(); if (!res.headersSent) res.sendStatus(502); return release()
                }
                res.status(response.statusCode)
                for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) if (response.headers[h]) res.set(h, response.headers[h])
                res.set("Cache-Control", "no-store")
                res.set("X-Content-Type-Options", "nosniff")
                let bytes = 0
                const limiter = new Transform({ transform(chunk, _encoding, done) { bytes += chunk.length; if (bytes > 512 * 1024 * 1024) return done(new Error("Audio stream size limit")); done(null, chunk) } })
                pipeline(response, limiter, res, release)
            })
            requests.add(upstream)
            timeout = setTimeout(() => upstream.destroy(), 2 * 60 * 60 * 1000); timeout.unref?.()
            upstream.on("timeout", () => upstream.destroy())
            upstream.on("error", () => { if (!res.headersSent) res.sendStatus(502); else res.destroy(); release() })
            upstream.end()
        } catch { if (!res.destroyed && !res.headersSent) res.sendStatus(502); release() }
    }
    return { resolve, matches, serve, base, aliases: [...catalog.keys()], close() { for (const req of requests) req.destroy(); requests.clear() } }
}

module.exports = { createDirectRelay, isPublicIPv4, parseSource, ALIAS }
