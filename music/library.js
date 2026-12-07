"use strict"

const mongoose = require("mongoose")
const { validatedQuery } = require("./engine")
const { ID } = require("./settings")

const MAX_PLAYLISTS = 20, MAX_TRACKS = 100, MAX_HISTORY = 100
const schema = new mongoose.Schema({ guildId: { type: String, required: true }, userId: { type: String, required: true },
    revision: { type: Number, default: 0 }, playlists: { type: Array, default: [] }, history: { type: Array, default: [] } },
    { collection: "musicLibraries", minimize: false, versionKey: false })
schema.index({ guildId: 1, userId: 1 }, { unique: true })
const MusicLibrary = mongoose.models.MusicLibrary || mongoose.model("MusicLibrary", schema)

function playlistName(raw) {
    const name = typeof raw === "string" ? raw.trim().toLowerCase() : ""
    if (!/^[a-z0-9][a-z0-9 _-]{0,29}$/.test(name)) throw new Error("Playlist names must contain 1–30 letters, numbers, spaces, dashes or underscores.")
    return name
}
function trackEntry(track) {
    const raw = typeof track === "string" ? track : track?.userData?.cursedQuery || track?.info?.uri || track?.query
    const query = validatedQuery(raw).query
    return { query, title: String(typeof track === "string" || /^(?:radio|direct):/.test(query) ? query : track?.info?.title || track?.title || query).slice(0, 140) }
}
function empty(guildId, userId) { return { guildId, userId, revision: 0, playlists: [], history: [] } }

function applyLibraryMutation(data, operation, args = {}) {
    if (operation === "history") {
        const entry = trackEntry(args.track)
        data.history.unshift({ ...entry, at: new Date(args.at || Date.now()).toISOString() })
        data.history = data.history.slice(0, MAX_HISTORY)
        return data
    }
    const name = operation === "favorite" ? "favorites" : playlistName(args.name)
    const index = data.playlists.findIndex(p => p.name === name)
    let playlist = data.playlists[index]
    if (operation === "create" || operation === "savequeue" || (operation === "favorite" && !playlist)) {
        if (playlist) throw new Error("Playlist already exists.")
        if (data.playlists.length >= MAX_PLAYLISTS) throw new Error("Playlist limit reached.")
        playlist = { name, tracks: [] }; data.playlists.push(playlist)
    }
    if (!playlist) throw new Error("Playlist not found.")
    if (operation === "delete") data.playlists.splice(index, 1)
    else if (["add", "favorite", "savequeue"].includes(operation)) {
        const tracks = operation === "savequeue" ? args.tracks : [args.track]
        if (!Array.isArray(tracks) || tracks.length === 0 || playlist.tracks.length + tracks.length > MAX_TRACKS) throw new Error("Playlist track limit exceeded or queue is empty.")
        const entries = tracks.map(trackEntry)
        if (operation === "favorite" && playlist.tracks.some(t => t.query === entries[0].query)) return data
        playlist.tracks.push(...entries)
    } else if (operation === "remove") {
        if (!Number.isInteger(args.index) || args.index < 1 || args.index > playlist.tracks.length) throw new Error("Invalid playlist track number.")
        playlist.tracks.splice(args.index - 1, 1)
    } else if (operation !== "create") throw new Error("Invalid playlist operation.")
    return data
}

function scope(guildId, userId) {
    if (!ID.test(guildId) || !ID.test(userId)) throw new Error("Invalid library scope.")
    return { guildId, userId }
}
function createLibrary(model = MusicLibrary, ready = () => mongoose.connection.readyState === 1) {
    let indexReady
    async function read(guildId, userId) {
        const filter = scope(guildId, userId)
        if (!ready()) throw new Error("Music library storage is unavailable.")
        if (typeof model.init === "function") {
            if (!indexReady) indexReady = model.init().catch(error => { indexReady = null; throw error })
            await indexReady
        }
        return await model.findOne(filter).lean().maxTimeMS(5000) || empty(guildId, userId)
    }
    async function mutate(guildId, userId, operation, args) {
        const filter = scope(guildId, userId)
        for (let attempt = 0; attempt < 8; attempt++) {
            const current = await read(guildId, userId)
            const revision = current.revision
            const next = applyLibraryMutation(structuredClone({ playlists: current.playlists, history: current.history }), operation, args)
            try {
                const result = await model.updateOne({ ...filter, revision }, { $set: next, $inc: { revision: 1 }, $setOnInsert: filter }, { upsert: revision === 0, maxTimeMS: 5000 })
                if (result.modifiedCount || result.upsertedCount) return next
            } catch (error) { if (error.code !== 11000) throw error }
        }
        throw new Error("Library changed concurrently; try again.")
    }
    return { read, mutate }
}

module.exports = { ...createLibrary(), createLibrary, applyLibraryMutation, playlistName, trackEntry, MAX_PLAYLISTS, MAX_TRACKS, MAX_HISTORY }
