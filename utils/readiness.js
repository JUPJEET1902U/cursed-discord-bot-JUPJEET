"use strict"
function readiness({ botReady, mongoReady, mongoRequired, draining }) {
    const bot = Boolean(botReady)
    const database = mongoReady ? "connected" : mongoRequired ? "unavailable" : "optional"
    return { ready: bot && (!mongoRequired || Boolean(mongoReady)) && !draining, bot, database }
}
function audioReadiness({ enabled, required, engineReady }) {
    const connected = Boolean(enabled && engineReady)
    return { ready: !required || connected, music: enabled ? (connected ? "connected" : "unavailable") : "disabled" }
}
module.exports = { readiness, audioReadiness }
