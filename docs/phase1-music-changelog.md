# CURSED V3 — Phase 1 changelog

- Ported the Apache-2.0 JMusicBot fair-queue and vote-skip algorithms; retained license and attribution.
- Added an opt-in Lavalink v4/DAVE engine with actual Discord voice-state forwarding, automatic next-track handling, session reconnection, queue/volume limits, autoplay, idle cleanup and bounded player capacity.
- Added prefix/slash commands, native now-playing controls, filters and scoped permissions. The pre-existing moderation history command remains intact.
- Added MongoDB guild music settings and personal guild/user playlists, favorites and bounded history with optimistic writes and a unique scope index.
- Added a private dashboard API with fresh guild authorization, command/voice checks, rate limiting and queue revision checks. The companion dashboard uses live state and controls.
- Supported default SoundCloud and optional authorized provider metadata/URL sources. Added an opt-in constrained relay for configured direct media; no provider protection bypass or arbitrary URL fetch.
- Restored the cleared-memory tombstone guarantee and corrected persistence audit documentation. Kept existing valid regression tests.
- Added mocked engine/library/security tests and a real-client loopback Lavalink protocol test. No production deployment or production credentials are part of Phase 1 work.

Live Discord audio playback remains an independent release gate: run the isolated test procedure in `music-lavalink.md` before declaring the phase complete.
