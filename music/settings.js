"use strict"

const ID = /^\d{17,20}$/
const defaults = Object.freeze({ djRoleId: null, djOnly: false, requestChannelId: null, defaultVolume: 50, maxVolume: 100,
    maxQueue: 100, allowDuplicates: true, skipRatio: 0.5, idleSeconds: 120, allowedVoiceChannelIds: [], stayConnected: false, fairQueue: true, autoplay: false, djOnlyCommands: [] })

function settingsFrom(raw = {}) {
    if (!raw || typeof raw !== "object") raw = {}
    const id = value => typeof value === "string" && ID.test(value) ? value : null
    const number = (key, min, max, integer = true) => typeof raw[key] === "number" && Number.isFinite(raw[key]) && (!integer || Number.isInteger(raw[key])) && raw[key] >= min && raw[key] <= max ? raw[key] : defaults[key]
    const boolean = key => typeof raw[key] === "boolean" ? raw[key] : defaults[key]
    const maxVolume = number("maxVolume", 1, 100)
    return { djRoleId: id(raw.djRoleId), djOnly: boolean("djOnly"), requestChannelId: id(raw.requestChannelId), defaultVolume: Math.min(number("defaultVolume", 0, 100), maxVolume), maxVolume,
        maxQueue: number("maxQueue", 1, 500), allowDuplicates: boolean("allowDuplicates"), skipRatio: number("skipRatio", 0, 1, false),
        idleSeconds: number("idleSeconds", 10, 1800), allowedVoiceChannelIds: Array.isArray(raw.allowedVoiceChannelIds) ? [...new Set(raw.allowedVoiceChannelIds.filter(v => id(v)))].slice(0, 50) : [], stayConnected: boolean("stayConnected"), fairQueue: boolean("fairQueue"), autoplay: boolean("autoplay"),
        djOnlyCommands: Array.isArray(raw.djOnlyCommands) ? [...new Set(raw.djOnlyCommands.filter(v => typeof v === "string" && /^[a-z0-9]{1,24}$/.test(v)))].slice(0, 50) : [] }
}

function validateSettings(raw, current = defaults) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !Object.hasOwn(defaults, key))) throw new Error("Invalid music settings.")
    const merged = { ...current, ...raw }
    const normalized = settingsFrom(merged)
    for (const [key, value] of Object.entries(merged)) if (JSON.stringify(value) !== JSON.stringify(normalized[key])) throw new Error(`Invalid ${key}.`)
    return normalized
}

module.exports = { settingsFrom, validateSettings, defaults, ID }
