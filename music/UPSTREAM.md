# Music subsystem — source provenance

Phase 1 uses actual source-level ports from [JMusicBot](https://github.com/jagrosh/MusicBot/tree/859e5c5862decf433f8face5eaca3372d7d27b22) and the maintained `lavalink-client` dependency.

- `fairQueue.js` ports [FairQueue.java](https://github.com/jagrosh/MusicBot/blob/859e5c5862decf433f8face5eaca3372d7d27b22/src/main/java/com/jagrosh/jmusicbot/queue/FairQueue.java), preserving the insertion algorithm. Adaptations: JavaScript arrays and sets, string snowflakes, queue limits, snapshots and removal.
- `skipVotes.js` adapts [SkipCmd.java](https://github.com/jagrosh/MusicBot/blob/859e5c5862decf433f8face5eaca3372d7d27b22/src/main/java/com/jagrosh/jmusicbot/commands/music/SkipCmd.java), preserving requester and zero-ratio bypass and the ceiling vote threshold. CURSED explicitly excludes currently ineligible voters, unlike the original numerator which counts any channel member with a recorded vote. Reset votes for each track.
- Copyright 2016 John Grosh. Apache-2.0 text in `licenses/JMusicBot-LICENSE.txt`. No upstream NOTICE file was present at the pinned revision.
- No GPL or private-use restricted source has been incorporated.

Source review (2026-12-07):

| Repository / revision | License | Review / incorporation |
| --- | --- | --- |
| JMusicBot `859e5c5` | Apache-2.0 | `FairQueue.java`, `SkipCmd.java`, `AudioHandler.java` reviewed; existing queue and skip ports retained and applied to the real client queue. |
| Red-DiscordBot `b32d03b` | GPL-3.0 | Audio events, queue and player modules inspected for licensing/architecture only; no code incorporated. |
| ItzSudhan/Discord-MusicBot `e6805e6` | Restricted private/personal use | Archived; no code incorporated. |
| wtfnotavailable/Discord-MusicBot `b44d6ba` | Restricted private/personal use | No code incorporated. |
| Tomato6966/Multipurpose-discord-bot `49920f8` | MIT | `handlers/playermanager.js` and music slash commands reviewed; legacy Discord/Erela API not copied into the current transport. |
| Tomato6966/lavalink-client `b9d657b` | MIT | Version 2.11.2 pinned in lockfile as a dependency; uses current v4 and DAVE voice channel ID support. `eventGuard.js` wraps the pinned instance event/update boundary to discard stale or duplicate playback frames; exercised against the installed client in `test/phase1-lavalink-protocol.test.js`. MIT notice in `licenses/Lavalink-client-LICENSE.txt`. |

No GPL or private-use restricted code is incorporated. The new engine/command integration is CURSED code using the client library's public API. See `docs/music-lavalink.md` for configuration and verification limits.

Phase 1.1 prioritizes the user-supplied original ZIP archives. See [archive inventory and function-level reuse ledger](../docs/source-reuse-phase1-1.md) for the original files, licenses and adaptation decisions.
