"use strict"

const { MusicEngine } = require("./engine")

function createMusic(client, env, log) {
    if (env.CURSED_MUSIC_ENABLED !== "true") return null
    const { LavalinkManager } = require("lavalink-client")
    const port = Number(env.LAVALINK_PORT || 2333)
    if (!env.LAVALINK_HOST || !env.LAVALINK_PASSWORD || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid Lavalink configuration")
    const manager = new LavalinkManager({
        nodes: [{ id: "cursed-audio", host: env.LAVALINK_HOST, port, authorization: env.LAVALINK_PASSWORD,
            secure: env.LAVALINK_TLS === "true", retryAmount: 30, retryDelay: 5000 }],
        sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard.send(payload),
        autoSkip: true, catchLifeCycleRejections: true,
        playerOptions: { defaultSearchPlatform: "scsearch", onDisconnect: { autoReconnect: false, destroyPlayer: true }, onEmptyQueue: { destroyAfterMs: null }, requesterTransformer: requester => ({ id: requester?.id }) },
        queueOptions: { maxPreviousTracks: 25 },
        linksWhitelist: [/^https:\/\/(?:www\.youtube\.com\/|youtu\.be\/|soundcloud\.com\/)/i],
    })
    manager.nodeManager.on("error", () => log.warn("Music audio node error"))
    manager.nodeManager.on("connect", () => log.info("Music audio node connected"))
    manager.nodeManager.on("disconnect", () => log.warn("Music audio node disconnected"))
    manager.nodeManager.on("reconnecting", () => log.info("Music audio node reconnecting"))
    const engine = new MusicEngine(manager, { log })
    const raw = packet => Promise.resolve(manager.sendRawData(packet)).catch(() => log.warn("Music voice synchronization failed"))
    client.on("raw", raw)
    return { engine, init: () => manager.init({ id: client.user.id, username: client.user.username }),
        close: async () => { client.off("raw", raw); await engine.close() } }
}

module.exports = { createMusic }
