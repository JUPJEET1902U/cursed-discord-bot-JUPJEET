"use strict"
function readiness({ botReady, mongoReady, mongoRequired, draining }) {
    const bot = Boolean(botReady)
    const database = mongoReady ? "connected" : mongoRequired ? "unavailable" : "optional"
    return { ready: bot && (!mongoRequired || Boolean(mongoReady)) && !draining, bot, database }
}
module.exports = { readiness }
