"use strict"
// Messaging permissions only; administrators grant module-specific permissions separately.
// ViewChannel, SendMessages, EmbedLinks, AttachFiles, ReadMessageHistory.
const basicInvitePermissions = String(1024n | 2048n | 16384n | 32768n | 65536n)
function registrationMode(env) {
    const mode = String(env.CURSED_COMMAND_REGISTRATION || "off").toLowerCase()
    if (!["off", "guild", "global"].includes(mode)) throw new Error("Invalid command registration mode")
    if (mode === "guild" && !/^\d{17,20}$/.test(env.CURSED_COMMAND_GUILD_ID || "")) throw new Error("Test guild ID required")
    if (mode === "global" && env.CURSED_ALLOW_GLOBAL_REGISTRATION !== "true") throw new Error("Explicit global registration authorization required")
    return mode
}
async function registerConfiguredCommands({env, applicationId, commands, createRest, routes}) {
    const mode = registrationMode(env)
    if (mode === "off") return { mode, count: 0 }
    const route = mode === "guild" ? routes.applicationGuildCommands(applicationId, env.CURSED_COMMAND_GUILD_ID) : routes.applicationCommands(applicationId)
    const rest = createRest()
    // POST upserts each command by name and type. Never bulk-delete unrelated commands.
    let count = 0
    for (const command of commands) {
        const body = command.toJSON()
        await rest.post(route, { body })
        count++
    }
    return { mode, count }
}
module.exports = { registrationMode, registerConfiguredCommands, basicInvitePermissions }
