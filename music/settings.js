"use strict"

const ID = /^\d{17,20}$/
const { ChannelType } = require("discord.js")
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

function validateGuildSettings(guild, current, raw, commandNames) {
    const next = validateSettings(raw, current)
    if (next.djRoleId && (!guild.roles.cache.has(next.djRoleId) || next.djRoleId === guild.id)) throw new Error("DJ role must belong to this server and cannot be @everyone.")
    if (next.requestChannelId && ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(guild.channels.cache.get(next.requestChannelId)?.type)) throw new Error("Invalid music request channel.")
    if (next.allowedVoiceChannelIds.some(id => guild.channels.cache.get(id)?.type !== ChannelType.GuildVoice)) throw new Error("Invalid allowed voice channel.")
    if (next.djOnlyCommands.some(command => !commandNames.includes(command))) throw new Error("Invalid music command permission.")
    return next
}

function parseSettingValue(name, raw) {
    if (!Object.hasOwn(defaults, name) || typeof raw !== "string") throw new Error("Invalid music setting.")
    const value = raw.trim()
    if (typeof defaults[name] === "boolean") {
        if (!["on", "off", "true", "false"].includes(value.toLowerCase())) throw new Error("Use on or off.")
        return ["on", "true"].includes(value.toLowerCase())
    }
    if (typeof defaults[name] === "number") {
        if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error("Use a valid number.")
        return Number(value)
    }
    if (name === "djRoleId" || name === "requestChannelId") {
        if (["none", "clear", "off"].includes(value.toLowerCase())) return null
        const id = value.replace(/^<[@#]&?(\d{17,20})>$/, "$1")
        if (!ID.test(id)) throw new Error("Use a valid role or channel ID.")
        return id
    }
    if (Array.isArray(defaults[name])) {
        if (["none", "clear", "all"].includes(value.toLowerCase())) return []
        const values = value.split(",").map(item => item.trim()).filter(Boolean)
        return name === "allowedVoiceChannelIds" ? values.map(item => item.replace(/^<#(\d{17,20})>$/, "$1")) : values.map(item => item.toLowerCase().replace(/^[!/]/,""))
    }
    throw new Error("Invalid music setting.")
}

module.exports = { settingsFrom, validateSettings, validateGuildSettings, parseSettingValue, defaults, ID }
