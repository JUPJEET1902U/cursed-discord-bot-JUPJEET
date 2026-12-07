# Music subsystem — source provenance

Phase 1 starts with actual source-level ports from [JMusicBot](https://github.com/jagrosh/MusicBot/tree/859e5c5862decf433f8face5eaca3372d7d27b22), not a live audio implementation.

- `fairQueue.js` ports [FairQueue.java](https://github.com/jagrosh/MusicBot/blob/859e5c5862decf433f8face5eaca3372d7d27b22/src/main/java/com/jagrosh/jmusicbot/queue/FairQueue.java), preserving the insertion algorithm. Adaptations: JavaScript arrays and sets, string snowflakes, queue limits, snapshots and removal.
- `skipVotes.js` adapts [SkipCmd.java](https://github.com/jagrosh/MusicBot/blob/859e5c5862decf433f8face5eaca3372d7d27b22/src/main/java/com/jagrosh/jmusicbot/commands/music/SkipCmd.java), preserving requester and zero-ratio bypass and the ceiling vote threshold. CURSED explicitly excludes currently ineligible voters, unlike the original numerator which counts any channel member with a recorded vote. Reset votes for each track.
- Copyright 2016 John Grosh. Apache-2.0 text in `licenses/JMusicBot-LICENSE.txt`. No upstream NOTICE file was present at the pinned revision.
- No GPL or private-use restricted source has been incorporated.

Next: select and test the audio transport, build per-guild player sessions, attach voice lifecycle and commands, integrate dashboard and permissions. These modules are not registered as Discord commands yet. No media playback or deployment is claimed. Phase 0 full regression still has two failing test files.
