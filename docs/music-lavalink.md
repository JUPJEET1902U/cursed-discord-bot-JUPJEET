# CURSED music: isolated development setup

CURSED uses its existing Discord identity and `GuildVoiceStates` intent with `lavalink-client` 2.11.2 (MIT). Use Lavalink **4.2.2**; earlier 4.0/4.1 releases do not support Discord DAVE. The runtime rejects a node older than 4.2. Recommended Node 22+ and Discord.js v14 (security-patched lockfile 14.28.1). See [Lavalink releases](https://github.com/lavalink-devs/Lavalink/releases), [Node client source](https://github.com/Tomato6966/lavalink-client), and `music/UPSTREAM.md`.

## Isolated node

Build the checked-in custom image, based on `ghcr.io/lavalink-devs/lavalink:4.2.2` and containing the GPL DizzyBot SoundCloud plugin. GitHub Actions performs Java/Maven/Docker builds remotely; no server software is required on the office PC. Start with the upstream [configuration reference](https://lavalink.dev/configuration/config/file.html). Do not publish its port to the public internet. Use a strong randomly generated test password, restrict network access to the bot, and use TLS for remote transport. Disable request body/header logging, local files and arbitrary HTTP media sources; restrict egress to explicitly enabled media providers and Discord voice endpoints.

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
      soundcloud: false # Custom plugin registers the only SoundCloud manager
      http: false
      local: false
      bandcamp: false
      twitch: false
      vimeo: false
logging:
  request:
    enabled: false
```

The checked-in `deploy/lavalink/compose.yml` binds the test node to loopback. Supply `LAVALINK_PASSWORD` using your isolated configuration and run `docker compose -f deploy/lavalink/compose.yml up` locally. `deploy/lavalink/Dockerfile` can be used in a separate, private Railway test service with that directory as its build context. Do not create or deploy a service until infrastructure and provider permissions are approved. For a private container service, the bot connects to its assigned internal hostname and port; do not expose the Lavalink service publicly. Configure sufficient RAM, CPU and Discord voice egress for the expected active player count. The runtime restores sessions for transient transport outages and attempts in-memory player recovery when a node restarts; the queue is not durably persisted across a bot process restart (personal saved playlists and configuration are).

Phase 1.1: for an approved isolated Railway environment set `LAVALINK_BIND_ADDRESS=::` on the Lavalink service if private networking is IPv6-only, and set `CURSED_REQUIRE_MUSIC_READY=true` on the separate staging bot so `/health` reports unavailable until the node is ready. The health response contains no node hostname, passwords or tokens. Do not copy production bot or Mongo variables into staging. `MUSIC_SEARCH_PROVIDER=soundcloud` (default) or `youtube` chooses the preferred text-search source; the engine selects only a manager actually advertised by the node. Recognized URLs are loaded as links independently of the selected search provider.

### Phase 1.1 development rollout and rollback

1. Confirm the selected Railway project and environment are the owner's authorized development project and environment. Record each existing bot/audio deployment ID, image/commit, root directory, build/start method, service health and non-secret configuration. Do not export credentials or MongoDB records.
2. Check the `cursed-v3` foundation and Lavalink plugin CI results. Deploy the custom audio image with `deploy/lavalink` as build context; retain the existing private network, port and password. Keep the built-in SoundCloud source disabled. Verify authenticated `/v4/info` shows exactly one SoundCloud manager and the DizzyBot plugin, with local and unrestricted HTTP sources disabled. Do not enable new paid services or change the database.
3. Deploy the bot from `cursed-v3` only, verify the deployed commit hash and its node health. If either service fails, roll back to the recorded deployment in the same development environment. Do not touch production.
4. In CURSED_ONE's TESTING SERVER, join an approved voice channel and use `/play` with a user-authorized SoundCloud track URL. Confirm audio is actually audible and `/nowplaying` progresses. Queue another authorized song, then `/pause`, `/resume` and `/skip`; confirm progression to the second song. Test `/play` with `Arz Kiya Hai` and `Chal Diye Tum Kahan` only when an authorized version is available. Record timestamps and diagnostic references for any failure, not tokens or signed media URLs.

The `CURSED V3 Lavalink plugin CI` workflow builds and runs the inherited unit tests, then starts the custom image on a remote runner for registration verification. To exercise real AAC decoding without Discord, manually dispatch it with `authorized_soundcloud_url` set to an authorized public AAC track at least 90 seconds long. It consumes frames in memory and tests seeking; it cannot prove voice audibility in Discord. Explicit URLs never substitute another recording. Plain-text search may try a second enabled provider; a playback error retries at most once on exact matching metadata when both providers are available.

## Audio sources, permissions and limitations

| Source | Implementation | Configuration |
| --- | --- | --- |
| SoundCloud | DizzyBot AAC/fMP4 plugin, default text search | Built-in manager disabled; custom manager enabled. Use only authorized media. |
| YouTube | URL loading with official optional [source plugin 1.18.2](https://github.com/lavalink-devs/youtube-source/releases/tag/1.18.2) | Disabled by default. Enable only with appropriate provider permission; do not work around access restrictions. |
| Spotify / Apple Music | Metadata and matching authorized audio from a supported provider, not native streaming | Optional [LavaSrc 4.8.3](https://github.com/topi314/LavaSrc/releases/tag/4.8.3); configure official developer credentials and provider permissions. |
| Deezer | Evaluated but not enabled | LavaSrc's direct source requires protected access/decryption credentials; CURSED does not use it. Deezer's [developer terms](https://cdn-content.dzcdn.net/pdf/CGU-developers.pdf) prohibit bypassing protection. Official approved integration is an external prerequisite. |
| Internet radio / direct audio | Optional curated HTTPS audio catalog through bot relay | Enable HTTP source only for the private relay, with network egress restrictions as below. Arbitrary URLs, redirects, local files and untrusted hosts are not accepted. |

For optional approved YouTube and metadata sources, the following plugin dependencies are compatible with Lavalink v4. Configure these only when authorized; the base file intentionally does not install them automatically. Root plugin configuration uses the provider's official docs:

```yaml
lavalink:
  plugins:
    - dependency: "dev.lavalink.youtube:youtube-plugin:1.18.2"
      snapshot: false
    - dependency: "com.github.topi314.lavasrc:lavasrc-plugin:4.8.3"
      snapshot: false
plugins:
  youtube:
    enabled: true
  lavasrc:
    providers: ["scsearch:%QUERY%"]
    sources:
      spotify: ${LAVASRC_SPOTIFY_ENABLED:false}
      applemusic: ${LAVASRC_APPLE_ENABLED:false}
      deezer: false
    spotify:
      clientId: ${SPOTIFY_CLIENT_ID:}
      clientSecret: ${SPOTIFY_CLIENT_SECRET:}
      playlistLoadLimit: 1
    applemusic:
      mediaAPIToken: ${APPLE_MUSIC_API_TOKEN:}
      playlistLoadLimit: 1
```

Store provider credentials only in the isolated node's environment, not in the bot, dashboard, logs or repository. Metadata matching may fail or resolve a different version of a track; do not claim that Spotify or Apple Music transmitted the actual audio.

For authorized radio and direct file URLs, configure the bot's `MUSIC_DIRECT_SOURCES_JSON` as a map of `radio:short-name` or `direct:short-name` to fixed public HTTPS media URL, and set `MUSIC_RELAY_BASE_URL` to an internal bot origin accessible only to the audio node (no public route exposure). Enable `LAVALINK_HTTP_SOURCE=true` only in the isolated node. The bot accepts an alias or exact configured URL, signs the internal relay path, resolves and pins public IPv4, rejects redirects and non-audio content, and bounds streams to 16 simultaneous requests, 512 MiB and two hours per connection. The raw relay URL is not returned to users. Configure the node's firewall to permit its authorized media providers, relay and Discord voice endpoint traffic, denying all other network/private addresses. Do not allow arbitrary direct HTTP media requests to the node. A stream beyond the duration or byte cap may need restarting. Test this independently before enabling the optional source.

For a disposable test bot, set `CURSED_MUSIC_ENABLED=true`, `LAVALINK_HOST=127.0.0.1`, `LAVALINK_PORT=2333`, `LAVALINK_PASSWORD` to the matching test password, and `LAVALINK_TLS=false` for same-host loopback. Use `CURSED_COMMAND_REGISTRATION=guild` with a test guild ID. Grant Connect and Speak only in the test voice channel; do not reuse a production token or test against a production guild. The feature is disabled by default.

## Verification

Run `npm run test:music` and `npm test`. The tests include the installed Lavalink client against a loopback REST/WebSocket fixture with out-of-order DAVE voice packets, queue transitions, pause/resume and session reconnection. This proves protocol handling, not audible playback. An isolated test bot must join a private test voice channel, play authorized SoundCloud audio, queue a second track, pause/resume, skip, change volume, leave and reconnect the audio node, and prove actual audio and idle cleanup before any deployment. Test each separately enabled source, including the curated relay, with permitted content. No separate bot identity is required for CURSED operation.

## Troubleshooting

- Audio node unavailable: check the private hostname, port, matching password and Lavalink version; `Music` dashboard reports live connection and enabled sources without credentials.
- Connected but silent: confirm Connect/Speak, voice-channel membership, DAVE-capable server and client, and authorized provider access. Check test node logs only; do not enable credentials/header debug logging.
- No matches: SoundCloud text search is the default; provider URL requires its source manager. Metadata sources need a permitted matching audio provider.
- Library unavailable: check the isolated Mongo database connection and unique `(guildId,userId)` index on `musicLibraries`. No local fallback writes are used for personal libraries.
- Dashboard denied: sign in again; the user must have Manage Server and join the relevant voice channel for player actions. Check configured request/voice channels and internal API secret on both servers.
- Relay errors: catalog entries must be public HTTPS audio with no redirect, credentials or query string; test node must resolve the internal relay origin; keep response and stream limits in mind.
