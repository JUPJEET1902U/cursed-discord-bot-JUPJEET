# Music commands — Phase 1

Music is opt-in, using the existing bot identity. All playback/actions validate the member, server configuration, voice membership and bot Connect/Speak permissions. Music uses a two-second per-guild/user cooldown. Prefix examples use `!`; the existing configured prefix and alias bridge remain supported. Slash commands are registered only when music is enabled and the existing explicit registration scope is configured. `!help music` lists the commands when enabled.

| Category | Commands | Notes |
| --- | --- | --- |
| Playback | `play <query or URL>`, `search <query>`, `pause`, `resume`, `stop`, `skip`, `forceskip`, `previous`, `replay`, `seek <seconds>`, `forward <seconds>`, `rewind <seconds>`, `nowplaying`, `volume <number>` | `skip` uses eligible-listener vote ratio; DJ/manager can force skip. Current track requester can use ordinary playback controls. |
| Queue | `queue`, `shuffle`, `remove <number>`, `move <from> <to>`, `clearqueue`, `loop <off\|track\|queue>`, `autoplay <on\|off>`, `fairqueue <on\|off>` | 1-based queue positions; toggles require Manage Server. |
| Voice | `join`, `disconnect`, `movechannel`, `247 <on\|off>` | `movechannel` requires DJ/manager; 24/7 is idle retention, not automatic restart persistent playback. |
| Filters | `bassboost`, `nightcore`, `vaporwave`, `karaoke`, `tremolo`, `vibrato`, `rotation`, `equalizer <band> <gain>`, `resetfilters` | Band 0–14; gain −0.25 to 1. Filters are sent to Lavalink. |
| Library | `playlist create <name>`, `playlist add <name> <query>`, `playlist remove <name> <number>`, `playlist delete <name>`, `playlist list [name]`, `playlist play <name>`, `savequeue <name>`, `favorites [list\|add] [query]`, `musichistory` | Personal guild-and-user records in Mongo. 20 playlists, 100 tracks each, 100 history entries. For prefix playlist subcommands use a one-word name; slash supports names with spaces. |
| Administration | `musicsettings view`, `musicsettings set <setting> <value>` | Manage Server. Supports all persistent dashboard settings; slash supplies setting choices. Use IDs/mentions for roles and channels, on/off for booleans, comma-separated IDs/command names for lists, and `none` to clear. |

The no-argument `!history` command is also music history when music is enabled. `/musichistory` avoids replacing the existing `/history` moderator command; `!history @user` still invokes moderation. Aliases: `p`, `np`, `q`, `leave`. Favorites can store the current track when no query is provided. Savequeue stores current plus pending tracks. Personal libraries do not require a voice channel unless the operation plays or saves the live queue/current track.

The Music dashboard supports server settings, live player, search, queue drag/drop with stale-queue detection, audio filters/equalizer, personal playlists, favorites and listening history. It requires fresh Manage Server permission in the selected guild plus voice membership for playback. Every mutation is forwarded by a server-side authenticated API and checked against the bot's current member data. The node secret never reaches the browser.
