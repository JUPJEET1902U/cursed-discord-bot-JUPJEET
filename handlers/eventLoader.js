/**
 * Register Discord events with error isolation and identity-based deduplication.
 */
const logger = require("../utils/logger")
const log = logger.child("EventLoader")
const registrations = new WeakMap()

function registerEvent(client, eventName, handler, once = false) {
    if (typeof handler !== "function") throw new TypeError("Event handler must be a function")
    let events = registrations.get(client)
    if (!events) {
        events = new Map()
        registrations.set(client, events)
    }
    let handlers = events.get(eventName)
    if (!handlers) {
        handlers = new Map()
        events.set(eventName, handlers)
    }
    const previous = handlers.get(handler)
    if (previous && (typeof client.listeners !== "function" || client.listeners(eventName).includes(previous.wrapped))) {
        if (previous.once !== Boolean(once)) throw new Error(`Conflicting registration mode for event ${String(eventName)}`)
        return previous.wrapped
    }
    const wrapped = async (...args) => {
        if (once && handlers.get(handler)?.wrapped === wrapped) handlers.delete(handler)
        try {
            await handler(...args)
        } catch (err) {
            log.error(`Unhandled error in event "${String(eventName)}": ${err?.message ?? String(err)}`, { stack: err?.stack })
        }
    }
    handlers.set(handler, { wrapped, once: Boolean(once) })
    try {
        if (once) client.once(eventName, wrapped)
        else client.on(eventName, wrapped)
    } catch (err) {
        handlers.delete(handler)
        throw err
    }
    log.debug(`Registered event: ${String(eventName)} (once=${Boolean(once)})`)
    return wrapped
}

function registerEvents(client, events) {
    for (const { name, handler, once } of events) registerEvent(client, name, handler, once || false)
    log.info(`Processed ${events.length} event registration(s)`)
}

module.exports = { registerEvent, registerEvents }
