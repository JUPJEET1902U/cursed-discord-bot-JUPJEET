# CURSED music: isolated development setup

CURSED uses its existing Discord bot identity and `GuildVoiceStates` intent with `lavalink-client` 2.11.2 (MIT). Use Lavalink **4.2.2**; earlier 4.0/4.1 releases do not support Discord's current DAVE voice handshake. The client is compatible with Node >=18 and exposes CommonJS; the existing Discord.js 14.26.4 package is unchanged. See [Lavalink releases](https://github.com/lavalink-devs/Lavalink/releases), [Node client source](https://github.com/Tomato6966/lavalink-client), and `music/UPSTREAM.md`.

## Isolated node

Download the official release and run it on a supported Java 17+ environment, or use the official pinned container image `ghcr.io/lavalink-devs/lavalink:4.2.2`. Start with the upstream [configuration reference](https://lavalink.dev/configuration/config/file.html). Do not publish its port to the public internet. Use a strong randomly generated test password, restrict network access to the bot, and use TLS for remote transport. Disable request body/header logging, local files and arbitrary HTTP media sources; restrict egress to explicitly enabled media providers and Discord voice endpoints.

Example application.yml settings (merge with official defaults):

```yaml
server:
  port: 2333
  address: 127.0.0.1
lavalink:
  server:
    password: "${LAVALINK_PASSWORD}"
    sources:
      youtube: false
      soundcloud: true
      http: false
      local: false
      bandcamp: false
      twitch: false
      vimeo: false
logging:
  request:
    enabled: false
```

SoundCloud search is the default. The client permits recognized SoundCloud and YouTube URLs only; YouTube requires a compatible [YouTube source plugin](https://github.com/lavalink-devs/youtube-source), separately configured and allowed by provider rules. Spotify and Apple Music are metadata services, not direct playable audio; Deezer, Internet radio and direct URLs are not enabled by this initial implementation. Do not enable arbitrary HTTP sources until an isolated outbound media proxy and redirect/DNS validation have been designed and tested.

For a disposable test bot, set `CURSED_MUSIC_ENABLED=true`, `LAVALINK_HOST=127.0.0.1`, `LAVALINK_PORT=2333`, `LAVALINK_PASSWORD` to the matching test password, and `LAVALINK_TLS=false` for same-host loopback. Use `CURSED_COMMAND_REGISTRATION=guild` with a test guild ID. Grant Connect and Speak only in the test voice channel; do not reuse a production token or test against a production guild. The feature is disabled by default.

## Verification

Run `node --test test/phase1-music-core.test.js test/phase1-music-engine.test.js` and `npm test`. These verify queue and lifecycle logic with isolated mocks; they do not establish audible playback. An isolated test bot must join a private test voice channel, play authorized SoundCloud audio, queue a second track, pause/resume, skip, change volume, leave and reconnect the audio node, and prove actual audio and idle cleanup before any deployment. No separate bot identity is required for CURSED operation.
