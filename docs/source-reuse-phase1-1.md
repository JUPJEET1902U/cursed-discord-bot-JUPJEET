# Phase 1.1 — original archive review and source reuse

The ten supplied ZIPs in `C:\Users\User\OneDrive\CURSED\REFERENCE` were inspected as the primary reference set. Each was extracted separately after checking archive paths and file types, and its SHA-256 was measured before and after extraction. All ten original archives remained unchanged. Review was static; no foreign bot was started or given credentials.

## Archive inventory and disposition

| Original archive | ZIP entries | License evidenced in archive | Inspection and decision |
| --- | ---: | --- | --- |
| `Multipurpose-discord-bot-main.zip` | 1131 | MIT, Copyright 2022 Tomato6966 | Music command trees, `handlers/playermanager.js`, `handlers/playermanagers/song.js`, `playlist.js`, `handlers/erela_events/musicsystem.js`, `handlers/functions.js`, dependency manifest and license. Primary source of reused queue move, URL dispatch and idle-start logic. |
| `MusicBot-master.zip` | 130 | Apache-2.0, John Grosh | `audio/AudioHandler.java`, `audio/PlayerManager.java`, `queue/FairQueue.java`, `commands/music/SkipCmd.java`, `utils/TimeUtil.java`, corresponding tests and Maven dependencies. Primary source of fair queue, voting, idle pause reset and duration format. |
| `Discord-MusicBot-5.zip` | 166 | Custom private/personal-only LICENSE.md; package metadata says Apache-2.0 but explicit restrictions are controlling for this review | `commands/slash/play.js`, `queue.js`, `events/voiceStateUpdate.js`, `util/getLavalink.js`, `lib` and deployment layout. Discord.js 13 and legacy Erela.js; **no source copied**. |
| `Discord-MusicBot-develop.zip` | 360 | Custom private/personal-only LICENSE.md | `djs-bot/lib/MusicManager.js`, `MusicEvents.js`, `djs-bot/util/player.js`, voice event and dashboard player state. Legacy music stack; **no source copied**. |
| `Red-DiscordBot-3-develop (1).zip` | 1926 | GPL-3.0; archive revision `b32d03b3839` | Audio manager, managed-node version pins, queue/player utilities, commands, Lavalink events and audio tests. Python/GPL; **no source copied** into ISC CURSED. |
| `bot-indev-4.0.2.zip` | 569 | GPL-2.0 | GAwesomeBot legacy Discord.js manifest, voice-state events, voice text/statistics modules and web dashboard. No compatible audio playback subsystem identified; **no source copied**. |
| `automod-bot-2.zip` | 67 | CC0 1.0 LICENSE; package declares MIT | Discord.js/MongoDB moderation command and event layout, per-guild models. No music subsystem. No source copied; reconcile license metadata before future reuse. |
| `lune-main.zip` | 109 | MIT stated in package/README; no standalone license found | Anti-abuse and moderation architecture, gateway events, AutoMod manager and SQLite migrations. No music subsystem; no source copied. |
| `cursed-discord-bot-JUPJEET-cursed-v3.zip` | 373 | CURSED package ISC plus existing third-party notices | Compared `music/engine.js`, `runtime.js`, `fairQueue.js`, `skipVotes.js`, `commands/music.js`, `api/dashboardMusic.js` and lockfile against GitHub HEAD `4e99f7a`; all matched. Retained the existing implementation as the integration baseline. |
| `cursed-discord-bot-DASHBOARD-cursed-v3.zip` | 311 | User's existing CURSED dashboard; no standalone license stated | Music page, workspace, types, proxy, API route and lockfile; source hashes for workspace, proxy and lockfile matched `fad5230`. Retained the dashboard without unnecessary edits. |

## Reuse ledger

| Original file / function | CURSED destination | Modifications and justification |
| --- | --- | --- |
| Tomato `handlers/functions.js` → `arrayMove(array, from, to)` | `music/upstreamPlayback.js` → `arrayMove`; `music/engine.js` → `move` action | Copied the immutable array/splice algorithm, preserving negative indexes; omitted legacy colorized console error swallowing. The existing queue index validation and single atomic client queue splice remain. MIT notice and attribution retained. |
| Tomato `handlers/playermanagers/song.js` → `song` URL vs source search | `music/upstreamPlayback.js` → `searchTracks`; engine playback, search and runtime autoplay | Adapted Erela's link-versus-explicit-source routing to Lavalink v4 `source: "link"` and node-advertised SoundCloud/YouTube search managers. Keeps validated URLs and does not allow user-provided arbitrary source prefixes. Avoids applying the wrong text-search provider to a link. |
| Tomato `handlers/playermanagers/song.js` → `song_`; `handlers/playermanagers/playlist.js` → idle branch | `music/upstreamPlayback.js` → `startIdlePlayback`; `music/engine.js` | Preserved the `!queue.current` start condition and explicit unpause when starting new audio. Adapted to `await player.play({ paused: false })` so stale flags cannot leave a queue stuck, without resuming an already-paused current track. |
| JMusicBot `audio/AudioHandler.java` → `onTrackEnd` | `music/upstreamPlayback.js` → `resetEmptyQueuePause`; engine queue-end handler | Ported the empty-queue pause reset to JavaScript. Kept the maintained Lavalink client's own track transition and repeat logic; no competing playback loop. Apache-2.0 retained. |
| JMusicBot `utils/TimeUtil.java` → `formatTime(long)` | `music/upstreamPlayback.js` → `formatTime`; Discord now-playing panel | Preserved rounding, total hours and live rendering; bounded invalid JavaScript durations. Apache-2.0 retained. |
| JMusicBot `queue/FairQueue.java` → insertion algorithm, `commands/music/SkipCmd.java` → voting threshold | Existing `music/fairQueue.js`, `music/skipVotes.js` | Verified against the supplied archive; kept existing ports and license. No rewrite. |

The Tomato reference depends on Discord.js 13 and Erela.js 2.x. Those transport APIs cannot replace Discord.js 14 and DAVE-compatible Lavalink v4 without losing compatibility. The Java JMusicBot transport similarly depends on JDA/Lavaplayer. Reuse is therefore at compatible source-function and behavior boundaries; the maintained 2.11.2 client, security validation, queue ownership, event guard, and dashboard contracts stay intact. The original MIT notice is in `licenses/Tomato6966-LICENSE.txt`, and the existing Apache notice is in `licenses/JMusicBot-LICENSE.txt`.

Compatibility repair discovered by the full regression: a delayed Lavalink `TrackStartEvent` could overturn a pause issued after the adapted idle-start REST request. `music/eventGuard.js` now retains the latest pause intent for the identified playback and restores it after the client's start event if needed. The installed-client loopback test deliberately delays the start frame and checks pause remains active. This is new CURSED compatibility glue, not copied from a restricted reference.

## SHA-256 archive evidence

| Archive | SHA-256 |
| --- | --- |
| `automod-bot-2.zip` | `16d38ec133a44fb31722c820af7e6cd353eb35eff936812fbafcd9d3ea161792` |
| `bot-indev-4.0.2.zip` | `755ed848a822831c3f87e56400e3410c3684401fe0ce2d2deca42b4c88e507b6` |
| `cursed-discord-bot-DASHBOARD-cursed-v3.zip` | `4a65ad9d17c3399dbc76f0fd4168d20f407bde0b57acba6a6f08cfd8784a72ed` |
| `cursed-discord-bot-JUPJEET-cursed-v3.zip` | `774bac5088d92b3d55f5ce5d8f8714c16670b8450afbf4961672050d188be16c` |
| `Discord-MusicBot-5.zip` | `e4d5dc887ca6cb47f6ca27f5699a4066ac44fed1f7aec95d6b5043eaed3e7f85` |
| `Discord-MusicBot-develop.zip` | `9960164d70fafe54a00f8ee8ef66f1a1fbdf625a1e9fe80974926a7d175b80b9` |
| `lune-main.zip` | `314d04311870b95c5bb810ed3c3a28cac874b5e7e2aa36f3af0a81e10da30f95` |
| `Multipurpose-discord-bot-main.zip` | `39acf720fa7e0fd33e2203b4da994372e177eddaa1abf2c3d03f16e584e07d7f` |
| `MusicBot-master.zip` | `2f8dcbf24cbdd8373ea4dd89ea205896ccbf418715bb8b1560d47f80d84fc612` |
| `Red-DiscordBot-3-develop (1).zip` | `fdf2c27eea566ef2507dbcb5314dc2b68bd97eb255b1f53fe3f2e1c68bd4860a` |
# DizzyBot SoundCloud follow-up (Phase 1.1)

Archive: `dizzybot-main.zip`, SHA-256 `8E3C4D412AAA5F19D75823F0154DAD4D9DDDFD0B637BACA1A4AA78EBE62F942A`. Original unchanged. Upstream: https://github.com/john9474/dizzybot, GNU GPL-3.0. Component is housed in `deploy/lavalink/sources-plugin` with full upstream license, separate from the ISC bot.

Each source below retains its original relative location beneath `sources-plugin/src/main/java/io/github/john9474/dizzybot/soundcloud/`:

| File | Reuse and changes |
| --- | --- |
| `AacFormatHandler.java` | HLS AAC selection and legacy fallback; unchanged. |
| `AacPlaylist.java` | Initialization/segment parsing and timeline; unchanged. |
| `RefreshingPlaylist.java` | Signed media playlist refresh; unchanged. |
| `SoundCloudAacTrack.java` | fMP4 playback, seek and audio decode; unchanged. |
| `SoundCloudSource.java` | Source manager and track adaptation; cross-provider replacement disabled by default to preserve explicit links. |
| `SoundCloudTrackFallback.java` | Original strict matching logic retained inside GPL component; not enabled by default. |

Original registration resource and four test classes (`AacPlaylistTest`, `RefreshingPlaylistTest`, `SoundCloudSourceTest`, `LivePlaybackTest`) are retained. POM restricts the LavaSrc dependency to test scope for the original mock classes; it is not packaged or enabled. Container and CI distribution include matching source and license. No Spotify class or unrelated source configuration imported. CURSED's separate Node fallback is independently implemented with strict same-title/author/duration matching and bounded attempts. No provider authentication or regional restrictions are bypassed.
