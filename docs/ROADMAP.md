# Roadmap

Living task list for the media server. Keep this current — it's the single source of truth
for "what's next." See [../CLAUDE.md](../CLAUDE.md) for how the project works.

Status legend: ✅ done · 🔜 next · 📋 backlog · 💡 idea (not committed)

---

## 🏠 The house works with the internet down (BUILT 2026-09-23, merged to main 2026-09-23; TestFlight dispatched)
An outage on 2026-09-23 stopped the Apple TV reaching a Dell on the same LAN: every
client knew only `https://marqu33.duckdns.org`, and the UDM Pro answered that name with
the public IP. Goal: with the WAN unplugged, every client still signs in, browses (with
art) and plays; away from home nothing changes.

**Done and verified:**
- **Router (live now).** UniFi Policy Table → DNS → Host (A) `marqu33.duckdns.org` →
  `192.168.1.103`; `nslookup marqu33.duckdns.org 192.168.1.1` returns .103 and HTTPS
  by name verifies against Caddy's cert. The Dell ("Plex Server", DESKTOP-9V1SLIR) now
  has a **fixed IP** reservation of .103; before this it was a plain DHCP lease. This alone
  covers every client that uses the router for DNS, with no app builds. Caddy's cert only
  needs the internet to renew (DNS-01, about every 60 days).
- **Server offline behaviour** (`src/online.js`, tested on a copy of the server with all
  outbound traffic sent to a dead proxy): every endpoint answers in milliseconds;
  enrichment stops with one log line and resumes on its own when the internet returns;
  detail pages keep cast/seasons from `extra_cache`; trailers, unowned recommendations
  and streaming rows are hidden; Requests, subtitle search, updates and translation give
  a plain "no internet" answer. Two TMDB backfills used to record "no data" for good on
  a network error (an offline boot cost every unchecked movie its collection); fixed.
- **Art cache** (`src/artcache.js`): throttled backfill, one directory listing per pass,
  instant 404 for an uncached poster offline. Web UI checked offline: every image came
  from the server, none from outside.
- **LAN discovery** (`GET /api/lan`, `src/lan.js`, protocol in [LAN.md](LAN.md)):
  clients learn the LAN address while online and later race it against the public name;
  a LAN answer only counts with the HMAC proof, and the proof is never given through
  Caddy.

**Written but not proven on hardware (compile-checked in CI only where noted):**
- Apple TV: `Store.activeBase`, `LAN.swift`, NWPathMonitor, TopShelf `activeURL`, ATS
  `NSAllowsLocalNetworking`. Settings shows "Connected over". Needs a TestFlight build.
- Android TV: `ServerResolver.kt`, session cookie handover, cleartext allowed. Ships by
  itself when `androidtv/` reaches main (self-update), so merging IS releasing.
- Roku: app learns into registry `MarqueeLan`; shell build 2 races before loading the
  app. The app reaches Rokus on the Dell's next Update; the shell tries to self-update
  (untested on a real Roku; fall back to re-sideloading `shell.zip`).

**Online-only by nature (hidden or explained while offline):** trailers (YouTube),
"where to stream" links, streaming rows, Requests (Radarr/Sonarr search the internet),
OpenSubtitles, Google translation of AI subtitles (LibreTranslate via `translateUrl`
would work offline; not installed), the in-app updater, metadata for new titles.

**Next:** Update on the Dell (server + Roku app) → install the TestFlight build →
sign in on each TV once online, then pull the WAN and check each
TV. No mDNS; the fixed IP makes it unnecessary.

---

## 📺 Roku app (STARTED 2026-09-18 — owner requirement: an exact 1:1 of the Android TV app)
Must look and behave exactly like the Android TV app (the `?tv=1` web app + libVLC player).
The line-by-line checklist is [../roku/PARITY.md](../roku/PARITY.md); nothing ships until
every box is ticked and checked on a real Roku. Delivery: a one-time sideloaded shell that
loads the real app as a SceneGraph ComponentLibrary from the server (`/roku/marquee.zip`),
so updates ride the normal push + Dell Update. The shell updates itself too (it reinstalls
a newer `roku/shell` through the Roku's own developer installer).

**Status 2026-09-20: pushed, so the Dell serves it after an Update; never run on a real
Roku.** Every
screen runs in the simulator: Home/Movies/TV rows + hero, detail, show + episodes, player
HUD + subtitles, Live TV guide, Library, Collections, Settings, Requests, sign-in. Rows and
channels come from `src/roku.js` (port of app.js); `test/roku-parity.test.mjs` proves they
match the real app.js output. Not yet seen on a real Roku: video decode + HLS fallback,
library asset loading from `pkg:/`, streaming ECP launches, the shell self-update.
Install-day steps: [../roku/INSTALL.md](../roku/INSTALL.md) (includes a test shell update).
Side-by-side parity harness: [../roku/tools/parity/](../roku/tools/parity/) drives the web TV
UI and the simulator with the same remote keys and diffs every screen; run it after any
change to `public/` that the TV app shows.

---

## 💾 Storage optimizer (NEW — built 2026-09-07, not yet run on real media)
`src/optimize.js` + **Settings ▸ Storage** (admin). Finds files carrying more bits than they
need and rewrites them smaller, then repoints the library row at the new file.

**The rule that shapes the whole design: it works per FILE, never per title.** Multiple
versions of the same movie are deliberate on this server, so nothing in the optimizer ever
compares versions or proposes dropping "a duplicate" — it only asks whether one file is
carrying more bits than it needs.

**Safety model — verify before delete.** Every job encodes to a sidecar temp file, then has to
pass a gate before the source dies: output smaller, probes clean, duration within 0.5%, video
stream present at the same resolution (identical if the video was copied), audio present, and
a real `-xerror` decode at start/middle/end. Fail any of it and the temp file is deleted and
the original is left exactly where it was. Free space is checked first (needs 1.15× the source
on the same drive, so the promotion is a rename, not a cross-drive copy).

**Profiles:**
- `audio` — video **stream-copied**, only bloated audio re-encoded (TrueHD/DTS/PCM/FLAC →
  E-AC-3 640k 5.1, 320k stereo). No video quality loss, minutes per file, no HDR/DV risk. Also
  fixes Apple TV, which can't copy TrueHD and crashes ffmpeg decoding it.
- `video` — HEVC to a per-tier bitrate target (4K 16 / 1080p 5 / 720p 2.5 / SD 1.2 Mbps), only
  when the source is >1.5× over. Two vetoes, both ON by default: **4K** (`optimizeAllow4kVideo`)
  and **HDR at any resolution** (`optimizeAllowHdrVideo`) — a re-encode drops Dolby Vision. A
  vetoed file still gets its audio fixed.
- `both`, and `none` for anything already efficient.

**⚠️ Tier is judged on WIDTH, not height** — a 2.39:1 scope film is 3840x1606 (4K) or 1920x800
(1080p). Keying on height called the entire 4K scope collection "1080p" and queued it for the
aggressive re-encoder that 4K is explicitly protected from. Don't reintroduce that.

**🔜 Next:**
1. **NVENC is dead on this box** — bundled ffmpeg 8.1.2 wants nvenc API 13.1 (driver 610+); the
   GTX 1050 Ti is on 560.94 / API 12.2, and Pascal will never get 610. So `h264_nvenc` AND
   `hevc_nvenc` both fail their probe and *live transcoding already silently runs on libx264
   CPU*. Fix is an ffmpeg **7.x** build (nvenc API 12.x) via `config.ffmpegPath`. Until then the
   `video` profile falls back to libx265 CPU (~0.3-0.6× realtime) and isn't viable at scale —
   the `audio` profile is unaffected because it copies video.
2. Run the probe scan over the full library and act on the `audio` profile first.
3. The external USB drives drop out intermittently (F: was invisible to some tooling mid-session
   and fully healthy minutes later). `mountedRoots()` uses the same statSync+isDirectory test as
   `pruneMissing`, so an absent drive is skipped, never "optimized" or pruned. Keep it that way.

---

## 🚀 Shared access — a friend's TV over the internet (CURRENT FOCUS)
Turning the single-user LAN server into a **multi-user, internet-reachable** service with a
native-feeling app on a friend's **TCL 58S470G (Google TV / Android TV)**.

**✅ Done — shipped & deployed:**
- **Accounts / login** (`src/auth.js`): register (gated by an **invite code baked into the app**),
  login, logout, `/me`, admin user management. **First account = admin**, everyone after = user.
  scrypt hashing, login throttled, **HttpOnly session cookie (1-yr → "log in once")**. Every
  `/api` route gated; static UI + login stay public. New tables in `src/db.js`:
  users/tokens/user_settings/watch_state/user_prefs.
- **Per-user everything**: watch-state (resume/watched/favorite/Continue Watching), playback
  prefs, and **each user's own OpenSubtitles login** (own quota). Server-level settings
  (libraries, Radarr/Sonarr, engines) are **admin-only**; the first-admin migration adopts the
  pre-accounts globals so the owner loses nothing. Themed **login screen**, admin **Users** panel,
  per-user Settings. Collections view overlays per-user watch too.
- **Player TV mode** (`?tv=1`, persisted): hides the fullscreen button + the cursor.

**✅ Remote access LIVE** (2026-07-11): `https://marqu33.duckdns.org` → the server, confirmed
from outside the network. Path: **UniFi UDM Pro** forwards **443** → the Dell (192.168.1.103);
**Caddy** (`C:\caddy`, with the `caddy-dns/duckdns` plugin) auto-TLS via **DNS-01**; **PIA
split-tunnels `caddy.exe`** (which also fixed PIA's port-53 DNS-leak block → resolvers `1.1.1.1`).
Invite code on the Dell: `lantern-6274`.
**✅ Android TV app v1** shipped — WebView shell in `androidtv/`; GitHub Actions builds a debug
APK to the **`marquee-tv-latest`** release for sideloading onto the friend's TCL Google TV.
**✅ Forced update splash** (admin) with changelog + skip.
**✅ Android TV native player — libVLC direct-play (2026-07-20, awaiting on-TV verification)** —
the Apple TV treatment for Google TV: `androidtv/PlayerActivity.kt` (libVLC 3.6.5, MediaCodec
hw decode) direct-plays the raw `/api/stream` byte range, so the server NEVER transcodes for
it. Web `openPlayer` hands off via the `MarqueeTV.playNative` bridge; web player remains the
automatic fallback (old APK / Settings ▸ Audio "Classic" toggle / native failure → reopens
same title in web player at same position). Key-mapped remote HUD (OK play-pause or Skip
Intro, ◀▶ ±10s, ▼ subtitles menu with ✨ AI-generate first, Back), pre-roll, resume, Up Next
chains through the native result, progress/heartbeat/session-end/telemetry all reported
natively. `/api/play?native=1` = truthful direct mode + `native:true` in play stats — the
before/after transcode metric. CI: branch pushes compile-check only; main publishes.
**✅ Telemetry flight recorder (2026-07-19)** — every client (TV apps especially) phones home
errors, playback/buffer health, lag vitals (fps, long-task stalls, heap), nav, and deep-link
outcomes (`public/telemetry.js` → `POST /api/telemetry`, ring-buffered `telemetry` table);
admin **Settings ▸ Diagnostics** browses per-device with filters, auto-refresh. Android app
additionally captures native crashes + WebView renderer deaths (recorded in prefs, injected
into telemetry on next launch, renderer death auto-recovers via `recreate()`) and reports
which app a deep-link actually resolved to. **Product stats layer**: `/api/play` logs every
decision server-side (counts native apps too) → `GET /api/admin/telemetry/stats` rollups
(direct/transcode split + why, codec/resolution/container breakdown, rebuffer totals,
per-device fps/stalls, top errors, deep-link results) rendered as stat cards atop
Diagnostics with a 24h/7d/14d window. Crash safety net: fatal errors → `data/crash.log`
+ exit 42 so run.bat auto-relaunches (added after the 2026-07-19 crash left it down).
**✅ Google TV polish pass (2026-07-19)** — from real TCL testing: Requests moved into
**Settings ▸ Requests** (ribbon tab hidden on TV — overscan clipped it out of reach) and the
ribbon got a vertical overscan inset + no-wrap tabs + scrollable strip under remote focus;
**Live TV guide compacted on TV** (small preview marquee → ~5 channel rows visible even on a
540px-tall viewport); **branded buffering splash** (MARQUEE wordmark + gradient progress bar);
**TV performance pass** (no backdrop-filter blurs / big shadows, opacity dim instead of CSS
filters, instant scrolling, 12-card rows, per-row layout+paint containment); native
**streaming deep-links** now launch the real service app by package (Netflix/Disney+/… via
`<queries>` + explicit intents) instead of falling through to a "browser" like Downloader.

**🔜 Next:**
1. **Verify the TV app on the real TCL** — D-pad nav (arrows/Enter → focus engine), the Back
   button, and video playback. If arrows don't drive it, translate D-pad → arrow keydowns in
   `MainActivity`.
2. **Auto-start on Dell boot** — media server + Caddy relaunch after Windows-update reboots
   (auto-login + Task Scheduler at logon; NVENC needs an interactive session). Prompt relayed.
3. **TV app v2** — release signing (consistent keystore) + an in-app self-updater (check
   `marquee-tv-latest`, download, install) so updates skip re-sideloading; plus a server-URL setting.

---

## ✅ Done
- **Three things the owner hit straight after the TV batch (built 2026-12-10).**
  (1) **No mouse on the desktop.** TV mode is remembered per browser
  (`localStorage.tvMode`), `body.tv-mode` hides the cursor, `has('tv')` was true for
  `?tv=0` as well, and nothing ever cleared the flag — so a single visit to `?tv=1` on a
  desktop browser left it with no cursor and no fullscreen button for good, with no URL
  that undid it. `?tv=0` now turns it off, and the real safety net is `has-mouse`: a TV
  remote never moves a pointer, so the first `mousemove` gives the cursor and the
  fullscreen button straight back. Nobody has to know the query parameter exists.
  (2) **Skip Credits during the opening credits jumped to the next episode**, and
  (3) **Skip Credits never went away** — one line, two symptoms. Rips name the opening
  titles "Opening Credits", and the credits chapter was `chaps.find(CREDITS_RE)`: the
  FIRST match, so that chapter became the credits range starting at zero. The display
  rule is `t >= start` with no end, hence a button on screen for the whole episode, and
  its click handler is `ctx.onEnded()`, which IS the next episode. Now the end credits are
  the LAST credits-ish chapter that starts in the back half of the file; credits-ish inside
  the first 15% (or three minutes) is the opening titles and is offered as **Skip Intro**,
  which is what the owner was reaching for; anything in between is neither. With no
  duration to judge by, no credits chapter is taken and the bounded tail window applies.
  The display rule is bounded both by the chapter's own end and by the half-way mark,
  because this button advances the episode and a wrong one is a trap. Checked against
  seven chapter layouts (his, opening-only, plain Intro/Credits, anime OP/ED, no duration,
  credits-ish dead centre, no chapters at all); 136/136 tests pass.
- **The top bar and the A-Z rail, on a real Google TV (built and pushed to main
  2026-12-10, sha ea67b0f).** Reported from the couch: the section tabs weren't scaled
  right and ran off the edge, and the alphabet down the side couldn't really be used.
  Both measured in the WebView's own geometry at 960x540, which is what a 1080p Google TV
  reports (density 2). (1) **The tab strip wanted 864px and had 472px**, because the
  wordmark, the search box and the settings icon were taking the width first and the tabs
  at a fixed 17px took what was left — so Collections and Requests were off the picture and
  the remote drove focus into tabs nobody could see. On a TV the wordmark now goes (the
  launcher icon carries the name), search keeps only its placeholder's width and grows on
  focus, and the tabs size off the canvas: `clamp(11px, 1.38vw, 19px)`. All seven tabs now
  fit with no overflow at 854, 960, 1280 and 1920, settings still inside the title-safe
  inset. `.nav-links` keeps its scroll as a backstop, not as the mechanism.
  (2) **The A-Z rail sat `right: 4px`** — inside the ~5% a TV crops — so the whole strip
  was focusable by remote and invisible on screen. It moves inside the same title-safe
  inset as the bar (53px clear at 960), `.lib-scroll` gives back the room, and the letters
  go to 13px at a 1.2 line height, which is the most that fits 27 of them inside the 486px
  a 540px canvas leaves (13px/1.3 measured 510px and put the # and the Z back off the
  picture). The focused letter is what reads at ten feet: it scales 1.6 and takes the accent.
  (3) **The rail was unreachable anyway**, and leaked focus: `.az` has no horizontal group,
  so the in-row rule in `focus.js` dropped every letter before it could be a candidate, and
  Right from a grid card skipped it entirely — while Down from the LAST row of the grid
  landed on a letter, which is focus vanishing off the picture. The rail is now a zone of
  its own like the ribbon: in with Right from a grid card (the letter level with you), out
  with Left (the right-most card of the row level with the letter), Right at the edge does
  nothing, and nothing drifts in by score. Walking it also skipped every other letter — the
  24px minimum vertical step is bigger than the rail's 16px pitch — so inside the rail the
  letter's own height is the step. A letter jump is instant in TV mode instead of smooth.
  Verified by driving real keydowns through `focus.js` over the markup `renderLibrary`
  emits; 136/136 tests still pass. Not yet seen on the TV itself.
- **Owner's tvOS batch (2026-10-05, pushed to main and TestFlight 2026-10-05; Dell Update applies server, web and Roku).** (1) **Wrong posters**:
  Lion (2016) and The Lion King (2019) wore the 1994 film's match, left over from the old
  matcher; a one-time re-check (`src/rematch.js`) moves a movie only when the current
  matcher is confident about a different film, logging the old row to `rematch_log`.
  (2) **Releasing soon** in the hero (`src/upcoming.js`) on web, Roku and Apple TV: Radarr
  movies for the calendar month of their digital/disc release, Sonarr episodes for their
  Sunday-Saturday week, until downloaded; no Play. Roku now reserves its tallest hero slide
  so rotation never overlaps the rows. (3) **Version picker** says what each file is
  (`src/versions.js`), so two episode versions with bare filenames are no longer both
  "Version". (4) **End of a film on Apple TV**: the end card waited for AVPlayer's
  played-to-end event, which on a server-transcoded HLS stream can come long after the
  picture runs out; the player now ends itself at the FILE's runtime (from `/api/play`,
  never the title's stored duration, which can belong to another cut) or on a stall in
  the last six seconds while not paused. (5) **Audio track = the codec this device plays
  as-is**, movies and episodes. The web already did this (device setting + `autoPickTrack`);
  the server's own pick for the Apple TV HLS route now also skips commentary and prefers the
  most channels (`pickAudioIndex` in `src/hls.js`, mirrored in `hlsDefaultTrack`); the Roku
  now picks before direct play from `/api/audio/list` using its "What are you watching on?"
  setting, and goes straight to the converted stream when no track is playable. Android TV
  and the Apple TV's VLC route decode every codec on the TV, so the Dell never converts there.
  Every player (web, Android TV, Roku, Apple TV) now has in-player Audio and Version menus.
  (6) **Same-named shows** ("Doctor Who (1963)"/"(2005)", "The Office (US)"/"(UK)") were one
  show matched to the more popular entry: the folder year was dropped from the key and never
  searched. Shows are now keyed and matched by folder year/country; the scan repairs existing
  shows (re-key, split merged folders) and a one-time show re-check moves wrong matches.
- **Subtitle sidecars beyond .srt, and the episodes the parser could not see (2026-09-15).**
  Two gaps found while migrating the library into the DrivePool pool, both with real files
  behind them. **Sidecars:** discovery accepted `.srt`/`.vtt` only, while *embedded* tracks
  already accepted ass/ssa — the same SubStation Alpha subtitle was readable inside an mkv and
  invisible beside it. `.ssa`/`.ass` (2 files) and `.smi`/SAMI (1) are now read and converted to
  WebVTT server-side in `src/subtitles.js`, so every client gets them without changing: web,
  webOS, Android TV's libVLC, and the Apple TV app (including its offline downloads, which save
  whatever the endpoint returns as `.vtt`). **VobSub `.sub`/`.idx` (37+34) is deliberately still
  excluded** — it is an index plus a stream of subtitle *images*, so listing it would offer a
  track that renders nothing; the only way to show one is burning it in during transcode, which
  is not built. The name matcher was also tightened: it used to accept a hit *anywhere* inside
  either name, so the orphan `English.srt` loose in the movies folder attached itself to *The
  English Patient*. It now needs a prefix (or near-equal lengths) and refuses bare language
  names. And `listSubtitles` deduped on the exact path, so on Windows — where `Subs` and `subs`
  are the same folder — every sidecar in a Subs folder was listed **twice**. **Parser:** season
  folders can now be bare numbers (`Rick and Morty\02\`, which is how this library is actually
  laid out — those episodes only indexed because their filenames also carried `2x01`),
  `Specials`/`00` and `Special NN` are season 0 (21 Impractical Jokers files), and a bare
  `0106.mp4` inside a folder called `01` is S01E06 (1 file). Every new rule is tried *after* the
  ones that already worked and only ever turns a null into an answer — a differential test
  against a frozen copy of the old parser pins that, because re-bucketing one of the 20,622
  indexed episodes would be worse than the 22 it rescues. Specials sort **last** in
  `/api/shows/:id`, so a show with them does not open on them or play 36 specials before
  episode one. **`npm run subaudit`** (`src/subaudit-cli.js`, read-only) runs both matchers
  over the whole library and prints the difference — the sidecars that stop attaching, which
  of those now attach to nothing at all, what the new formats gained, and the duplicate
  listings removed. Run it before a rescan. While drives are moving it reports how many
  folders it could not read, because an empty result there means "not checked", not "nothing
  lost".
- **Browse rows rotate, and the seasonal row follows the actual calendar (2026-09-10).**
  Home/Movies/TV used to emit *every* row every time — one per genre, one per decade, plus the
  staples — so the shuffle at the end reordered ~35 rows that were always the same 35 rows, under
  four pinned rows that never moved. Now `candidateRows()` builds a pool and `chooseRows()` deals a
  hand out of it under per-group quotas (`ROW_QUOTA`: core/mood/discovery/genre/decade; 19 rows on
  desktop, 13 on a TV — the TV page went from ~360 cards to ~156). Seeded once per visit
  (`ROTATION_SEED`, rerolled on reload and every 4 h) so navigating between tabs or closing the
  player no longer reshuffles the page mid-browse. New rows in the pool: 18 **mood** cuts
  (Feel-Good Comedies, Edge of Your Seat, Rom-Coms, Based on a True Story, Out in Space, Heists
  and Cons, Creature Features, Slow Burns…) and **discovery** rows that only exist because of
  what's in the library — Hidden Gems, Short and Sweet, Settle In, From the Vault, Roll the Dice,
  *Because you watched X*, *The Year 1998*, and franchise rows off the Collections grouping
  (`/api/collections` now returns member `ids`; the client loads it in `loadAll`). Every row that
  leans on a genre carries a `topic`, and a claimed topic blocks the plain genre row, so
  "Documentary" and "🎬 Documentaries" can never stack. Rows work on `{x, kind}` pairs, so Home
  rows mix movies and shows instead of Home being a movies page with two show rows on it.
  **Apple TV** gets the same pool and the same calendar in `appletv/Sources/BrowseRows.swift`,
  replacing its own fixed `movieRows`/`showRows`; Android TV and webOS load the web UI, so they
  pick it up with the server.
  **Seasonal**: the old month-keyed themes were genre mush wearing a season's name (September =
  "🍁 Fall Dramas" = any Drama ≥ 6.5). Replaced with a dated calendar of real occasions —
  New Year, Super Bowl, Valentine's, Presidents Day, St. Patrick's, Easter, Earth Day, May the
  Fourth, Cinco de Mayo, Mother's Day, Memorial Day, Father's Day, **Fourth of July**, Back to
  School, Halloween (+ Not-So-Spooky), Veterans Day, Thanksgiving, Christmas. Floating dates are
  computed (`nthDow`/`lastDow`, and Easter by computus), holidays match on **title and overview**
  rather than genre, and a theme with too few genuine matches simply doesn't run: **there is no
  filler, and about a quarter of the year has no seasonal row at all**, which is the intent.
  **Windows are a run-up, never a day** — nobody sits down to a holiday film on the holiday, so
  each theme carries `on` (the day it falls) plus a window that opens 10–14 days ahead and closes
  the day after; the month-long ones (Halloween, Christmas, Back to School) stay month-long. When
  windows overlap, the theme whose day is **nearest** takes the slot (`daysUntil`, wrapping the
  year end; `rank` only breaks an exact tie), so the Big Game owns Super Bowl Sunday even though
  Valentine's has been up a week, and Thanksgiving outranks Christmas on Thanksgiving itself.
  Verified with a harness that evals the block out of `app.js` — floating dates against real
  2025-27 calendars, every window's length and lead-in, overlap ordering, ~20 title-match cases,
  `seasonalRows` end-to-end against a fixture shelf on nine real dates, rotation across 6 visits
  per view — plus a live DOM pass in the browser (rows render, "See all" works, TV mode honours
  its smaller quota).
- **Admin: delete files from the server (2026-07-13).** Admins get a 🗑 **Delete file**
  button in the movie/episode detail (per selected version) that permanently removes the
  physical file from disk + its library entry (pruning the now-empty logical movie/episode/
  show), after a confirm. New `DELETE /api/file/:kind/:fileId` — admin-only, addressed by file
  id (never an arbitrary path, so it can only ever delete a file already in a library).
  Verified end-to-end (button admin-gated, confirm, disk + DB removal, 401 for non-admins).
- **A/V lip-sync on seek: `-noaccurate_seek` (Plex's mechanism) (2026-07-13).** Owner captured
  Plex's own ffmpeg command for the same file and it uses `-ss <t> -noaccurate_seek`. Root of the
  remaining desync: default (accurate) seek decode-and-trims each stream to the exact requested
  time, but a COPIED video can't cut mid-GOP so it backs up to the keyframe while the RE-ENCODED
  audio trims precisely — a differential up to a full GOP (~7 s on the SpongeBob file) that
  `make_zero` then bakes in as permanent offset. Crucially the old Diagnose measured each stream's
  *start_time* (both 0 → looked "synced") not *content* alignment, where the damage was. Fix:
  `transcodeStream` adds `-noaccurate_seek` on the **copy path only** (re-encode decodes video so
  accurate seek aligns both streams at the exact time, and the client's base stays there — must not
  snap). Verified by measuring OUTPUT content alignment (flash+beep test file, 8 s GOPs like
  SpongeBob): raw mid-GOP seeks went from a **6000 ms A/V split → 23/23 events aligned within
  ~30 ms**, confirmed on the real `/api/transcode` endpoint and in the live player (seek snaps to
  keyframe, timeline base stays correct). Plex's literal `-copyts -start_at_zero -avoid_negative_ts
  disabled` was tried and REJECTED: it produces negative timestamps that break the progressive fMP4
  `<video>` pipe (Plex only gets away with it because DASH carries an explicit timeline). If the
  owner still sees *from-beginning* lag (not seek-related), next steps are an on-device
  `synctest.html` number, then possibly switching delivery to DASH/HLS (segmented, per-stream
  representations — the bigger Plex-parity change).
- **A/V lip-sync ROOT CAUSE fixed: keyframe-snapped seeks (2026-07-13).** The "audio lags"
  bug wasn't B-frames or stream offsets — it was the **resume/seek path**: remuxed (copied)
  video can only start on a keyframe, so ffmpeg silently emitted from the keyframe *before*
  the requested `?start=`, while the player assumed the stream began exactly at it. Result:
  up to a GOP of unexpected video over silence-padded audio, and the virtual timeline (and
  every subtitle cue) off by the gap for the whole session. Real-world rips have 5–10s GOPs;
  Diagnose only ever sampled `start=0`, which is why it kept reading 0 ms. Fix (the
  progressive-stream equivalent of Plex/Jellyfin's timestamp-honest HLS): new
  `GET /api/seekpoint` asks ffprobe to seek **exactly like ffmpeg's demuxer will** and
  returns the true start; the player uses it as its timeline base (`&snapped=1`);
  `/api/transcode` snaps server-side for raw callers; Diagnose gained a **mid-file seek
  sample** showing requested→snapped. Verified: content-level flash/beep lab (offsets ≤32 ms,
  was 2000 ms of leading silence), and **measured in a real Chrome render** (rVFC + WebAudio):
  median −19 ms on both the remux and re-encode paths. Test assets live in
  `mediaserver-testmedia/` (`Sync Lab BF0/BF2`); `public/synctest.html` is the measurement page.
- **Performance batch (2026-07-13):** rescans are **fully async** (a scan of the big library
  froze every active stream for its duration — same event-loop-blocking class as the old
  check-update git fetch); subtitle discovery gets a **10s folder-listing cache** (a 200-episode
  show view was ~1200 synchronous readdirs); session tokens update `last_used_at` **at most
  hourly** (was one DB write per request).
- Node/Fastify/`node:sqlite` server; vanilla web UI; dark theme.
- In-app **library manager**: browse the server's drives, add folders as **Movies** or
  **TV Shows**, remove them — no config editing.
- **Movies**: recursive scan, filename parsing (handles `(500) Days of Summer`, scene names),
  TMDB metadata (poster/overview/rating), HTTP-range streaming (seeking).
- **Movie versions**: multiple qualities of one film → one card + a quality picker (4K/1080p/…).
- **TV shows**: season/episode parsing (`S01E01`, `1x02`, Season folders), TMDB show +
  per-episode metadata (real titles, overviews, still thumbnails), season tabs + episode list.
- **Episode versions**: same episode in multiple qualities → one row + a quality picker.
- **Continue Watching** row (tab-aware: movies on Movies tab, episodes on TV tab).
- **Watched/unwatched** tracking + manual toggles; auto-play next episode (binge).
- **Subtitles**: local `.srt` sidecars served as WebVTT; **OpenSubtitles search + download**
  (in-app account settings).
- **Self-update**: push to GitHub → owner clicks "⟳ Update" in-app → server pulls & restarts,
  with a progress overlay. Auto-checks for updates.
- Deployed on the Dell; managed from the browser.
- **"MYFLIX" UI overhaul** (streaming-grade): cinematic dark identity with a gradient accent;
  fixed nav with Home/Movies/TV views; rotating **hero billboard**; horizontal **content rows**
  (Continue Watching, Recently Added, Top Rated, …); **hover-preview cards** with quick
  play/watched; **cinematic detail modal** (backdrop hero, meta chips, version picker,
  season/episode browser). `/api/movies` & `/api/shows` now expose backdrop/overview/added_at.
- **Custom theater video player**: full-screen takeover on Play (not a box over the splash);
  custom scrub/seek, skip ±10s, volume, playback speed, fullscreen, auto-hiding chrome,
  keyboard shortcuts, click-to-pause. In-player settings menu switches **subtitle source**,
  **version/quality**, and **subtitle delay/offset** (fixes audio↔subtitle lag) without
  leaving the movie. **Play from Beginning** vs **Resume**. **Up Next** card + auto-advance
  for episodes. (Best-effort audio-track list where the browser supports it.)
  **Skip Intro** button (heuristic: appears ~5–90s in, jumps ahead). Bug fixes: control-bar
  clicks (pointer-events) and Continue-Watching opening details vs auto-playing.
- **Browse-all grids** — Movies/TV views end with a Plex-style full wrapping grid of the whole
  library (with a count).
- **Season cards with artwork** — the show view uses TMDB season poster cards (via
  `/api/shows/:id/extra`) instead of number pills.
- **Library + endless categories + subtitle sources + version memory**: a real **Library**
  nav section (Movies/TV toggle + **A–Z letter rail**) replacing the top-right grid button;
  home/Movies/TV have a **fixed top‑4** (Continue Watching, Recently Added, Recently Released,
  Recommended) then **shuffled** genre/decade/rating/quality categories (near‑endless);
  the player **remembers the last version** you picked (localStorage `pq`); external `.srt`
  detection broadened (loose name match either direction, `Subs/`/`Subtitles/` subfolders,
  language labels, **multiple tracks** listed in the player, auto‑shows an existing track).
- **Categories galore + fixes**: genre + decade + rating/quality/watched categories (genres
  auto-**backfilled** from TMDB into movies/shows); a **▦ browse-all** nav button; **rich
  episode detail** (still, air date, rating, runtime, cast & crew via `/api/episodes/:id/extra`).
  Fixes: grid/search views no longer slide under the nav; player settings menu opens on the
  gear (SVG click) and CC/settings stay clickable with the menu open.
- **Player v2 + episode details + categories**: subtitle search now appears **above** the
  player; **custom subtitle renderer** (no freeze on version switch, clean delay/offset,
  styled captions); removed playback speed; SVG-icon player polish. **Episode details screen**
  (still/overview/version selector/Resume/From-beginning) before playing. **More home
  categories** (Recently Released, Unwatched, New Episodes…) and every row has **"See all" →
  full grid**.
- **Franchise / collection grouping** — movie detail shows a "… Collection" section (TMDB
  `belongs_to_collection` → `/collection/{id}`), entries in order, owned ones playable.
- **tvOS focus engine (10-ft / remote navigation)** — the whole web UI now drives like an
  Apple-TV interface. A new `public/focus.js` is a self-contained **spatial navigation engine**:
  arrow keys / a TV remote move a single **focused** item that **scales + glows** (white +
  accent ring, revealed hover-info) while the rest of the field **dims**; focus follows with
  `scrollIntoView` (cards center in their row). **Enter** activates (dispatches a real click,
  so every existing card/button keeps its behavior), **Backspace** is the Menu/Back button
  (closes the top modal / detail). Horizontal moves stay **in-row and wrap** at the ends (Right
  past the last card drops to the next row; Left before the first rises to the previous row);
  vertical moves cross rows preserving column. It's **scope-aware** — an open modal traps focus
  inside itself, then the detail view, then main browse — and **suspends** during the video
  player / update overlay (they own the keyboard). **Mouse and remote coexist**: any mouse
  movement drops out of remote mode so normal hover returns; the next arrow re-lights focus.
  New screens (detail, modals) **pre-seat** focus on their primary Play button. Decoupled from
  `app.js` (pure DOM + MutationObservers), so it needed no changes to existing view code.
  In remote mode the top menu also grows slightly to read as a proper 10-ft menu bar.
- **Live TV: 25 channels + an audience-aware lineup.** Replaced the "top-N genres + everything"
  channel builder (which put a kids show next to an adult one) with a curated, prioritized list
  of ~32 channel definitions, keeping the first **25** that have ≥3 titles. Each channel is one
  coherent filter (PRIME, ADRENALINE/Action, NIGHTMARE/Horror, FAMILY ROOM, decades, TOP SHELF…).
  A genre-based **audience tier** (family / general / mature) gates every channel: family-safe
  channels never include mature titles and mature channels never include family titles, so a
  **kids title and an adult title can never share a channel**. Mature channels are interleaved
  into the lineup (not dumped last) so every audience has a home. Verified with a synthetic
  library: exactly 25 channels, all mature channels + the family channel present, zero
  family/mature mixing.
- **Whisper progress that actually moves; Skip Intro/Credits via chapters.**
  - **Whisper "stuck at 0%" fixed.** The wait was mostly **audio extraction** (ffmpeg pulling a
    full movie's audio out before Whisper starts) shown as "transcribing 0%." Now extraction is
    its own phase with ffmpeg `-progress` streamed to a real bar ("Extracting audio… NN%"), then
    "Transcribing… NN%". Transcribe progress also falls back to segment timestamps vs. duration
    if whisper's `%` line is buffered.
  - **Skip Intro no longer shows on movies.** The old heuristic ran for everything; now the
    heuristic is **TV-episodes only** (movies have no intro). Added **ffprobe chapter detection**
    (`-show_chapters` → `/api/play` returns chapters): when a file has named chapters (common in
    `.mkv`), Skip Intro/**Skip Credits** are **precise** and work for anything — they appear only
    inside the Intro/Credits chapters, which correctly handles a **cold open before the intro**.
    Skip Credits jumps to the next episode (or the end).
- **Skip Intro via audio fingerprinting (real theme-song detection) + episode-duration probing.**
  New `src/introdetect.js`: at import, per **season**, fingerprint the first 8 min of each episode's
  audio with **Chromaprint `fpcalc`** (auto-installed to `tools/fpcalc/` on first run, ~2 MB) and
  find the **longest recurring segment across episodes** — the theme. Stores a precise
  `intro_start`/`intro_end` per episode (+ the episode's real **duration**, which fpcalc reports —
  this also fixes Live TV's episode lengths). Matching is by **content, not position**, so it
  handles **cold opens** (theme found wherever it sits) and per-season intro changes; the matcher
  aligns two fingerprints (bit-error ≤ 8/32), finds the longest run, and pads the end by 2 s.
  Background job on boot, guarded by `intro_checked` (runs once per episode; new episodes on
  rescan). `/api/play` returns `intro` for episodes; the player uses it for a **precise Skip Intro**
  (chapters still win when present, heuristic only if neither). Verified end-to-end on generated
  episodes sharing a theme at different cold-open offsets: detected within ~1–2 s, Skip Intro shows
  exactly over the theme and jumps to its end. Compute-heavy — first import of a big library churns
  in the background; **expect threshold tuning on the real library** (BIT_THRESH / MIN_INTRO_SEC).
- **Live TV airs real episodes (fixes "tune in → starts from the beginning").** Show channels used
  to treat each show as one generic 30-min block and play the "next unwatched episode from 0," so
  the guide and playback disagreed. Now channels air **individual episodes** with their real
  durations: a new `GET /api/livetv/episodes` (flat playable episodes + show art/genres) feeds the
  schedule, so `nowOn` picks the **exact episode + offset** and tuning drops you into that episode
  at the **live point** (not the start). Preview/guide show the show title + `SxEy · Episode`.
  Episodes without a stored duration fall back to ~30 min until they've been played once.
- **Ribbon-is-its-own-zone nav + live-only Live TV player.**
  - **The top ribbon is now reached with Back, not arrows.** Arrow keys stay in the content and
    never climb into the MARQUEE bar; **Back** lifts focus up to the ribbon (Left/Right across
    tabs, **Enter or Down** drops back into the content; Back on the ribbon = leave-app on tvOS,
    no-op on web). Live TV yields to the ribbon when it's focused. (`focus.js` zone logic in
    `pick`/`move`/`back`/`activate`.)
  - **Live TV player is a real broadcast** — no play/pause, no seek bar, no ±10s skip, no Skip
    Intro/Credits (you can't time-travel live). A **● LIVE** tag replaces the scrubber; volume,
    subtitles/CC, fullscreen and Back(=change channel) remain. Driven by a `live` flag on the
    player + a `.vp-live` class.
- **TV-remote batch: text-field nav, meta-collections, seasonal row.** (This is a 10-ft TV app
  first; browser second.)
  - **Text fields are remote-navigable** (no more being "locked in the search box" — remotes have
    no Tab). Search boxes + dropdowns joined the focus engine: a remote lands on a field, **Enter**
    starts typing (TV keyboard), **Up/Down exits** the field back to spatial nav (Left/Right still
    move the cursor). Requests no longer auto-focuses the field, and pre-seats remote focus on it.
    `window.tvSeat`/`tvNavActive` exposed from `focus.js`.
  - **Broad meta-collections**: the Collections tab now shows studio/franchise groupings —
    **Marvel Cinematic Universe, Star Wars, Pixar, Disney Animated Classics, Disney Live-Action,
    DreamWorks, DC Extended Universe** — not just tight TMDB collections. Driven by a new
    `companies` column (production-company ids, backfilled from TMDB; DCEU is a curated tmdbId
    list). Each needs 3+ owned. `/api/collections` returns meta first, then TMDB collections;
    `/api/collections/meta:<id>` for detail.
  - **Collections minimum raised to 3** (was 2) — 1–2 films isn't a collection.
  - **Seasonal home row**: a themed row (🎃 Halloween, 🎄 Holiday, ☀️ Summer Blockbusters,
    💘 Date Night, 🌸 Spring, 🍂 Fall, ❄️ New Year…) chosen by the current month, added as the last
    **permanent** row on Home/Movies/TV.
- **Feedback batch: watch-state + player + nav polish.**
  - **Live TV no longer touches Continue Watching.** Tuning a channel plays with no `progressUrl`,
    so ephemeral live viewing never writes watch-state (movies tune at the live offset; shows play
    their next episode). `save()` no-ops without a `progressUrl`.
  - **Bulk mark watched/unwatched** for TV: per-episode (existing), a **whole-season** toggle in a
    new toolbar above the episode list, and a **whole-show** button in the show header. New
    `POST /api/shows/:id/watched {watched, season?}` updates all matching episodes (clears resume).
  - **First-press autoplay fix.** Awaiting `/api/play` dropped the click's transient activation, so
    Chrome blocked sound-autoplay until a second press. Now `attemptPlay()` falls back to muted
    play (always allowed) then unmutes — it starts on the first press.
  - **Arrow-key up now scrolls.** `scroll-padding-top` (96px) lets `scrollIntoView` clear the fixed
    nav, so focusing an item above actually scrolls up (previously only down scrolled).
  - **Requests is remote-navigable.** Result cards are in the focus engine (`.req-card`, focus ring,
    Enter requests).
  - **3GP** added to the scanner + MIME. (All the listed formats — MKV/AVI/WMV/MPG/3GP video and
    AC3/E-AC3/DTS/TrueHD/MP2/WMA/Opus/FLAC audio — already play via the ffmpeg transcode path; only
    MP4/M4V/MOV/WebM direct-play in a browser.)
- **Whisper on the GPU + faster decoding; watched-button fix.**
  - **AI subtitles now run on the GPU.** Install auto-picks the whisper **cuBLAS** build when an
    NVIDIA driver is present (`nvcuda.dll`) — it bundles the CUDA runtime, so the Dell's 1050 Ti
    works with just the driver. Falls back to the CPU build if the GPU binary won't load
    (verified via a test-run). ⚙ Settings shows "running on the GPU ⚡ / CPU" and, when a GPU is
    detected but the CPU build is installed, a **⚡ Switch to GPU** button (`force` reinstall,
    wipes only the binary, keeps the model). Also switched decoding to **greedy** (`-bo 1 -bs 1`)
    and multi-thread (`-t`), a big speed-up on CPU too. This addresses "whisper takes too long."
  - **Watched-button fix.** Marking a movie/episode **watched** now immediately collapses
    "Resume / From beginning" to a single **Play** (watched clears the resume point), and marking
    it **unwatched** does not bring Resume back. The buttons re-render live instead of going stale;
    the server already zeroed `resume_position` on watched, so it persists on reopen.
- **Feedback pass: DirecTV-style guide, stricter Collections, Whisper as a background job + Spanish.**
  - **Live TV → proper EPG guide.** Replaced the sidebar list with a DirecTV-style grid: a
    now-playing **preview pane** on top, then a scrolling **guide** — channel column on the left,
    a **time axis** (30-min columns) across the top, **program blocks sized by duration**, the
    current show highlighted, and a red **now-line**. ▲▼ change channel, Enter/click a live block
    tunes in. Fixed the **nav overlap** (the guide now clears the fixed nav, measured dynamically
    since the nav can wrap to two rows).
  - **Collections are pickier.** Only franchises where you own **2+ films** show up (was ≥1, so
    single-movie "collections" cluttered it).
  - **Whisper is now a background job with a progress bar**, so a full movie no longer hangs the
    UI on a dead spinner — the request returns immediately, the player polls and shows
    "Transcribing… NN%", and you can close it and keep watching; the track appears when ready
    (whisper `-pp` progress parsed from its output). **Spanish (and any language) subtitles** work
    via a new `src/translate.js`: Whisper makes the English track, then cues are translated
    (LibreTranslate if `config.translateUrl` is set, else a zero-config Google fallback). Player
    menu now offers **Transcribe / English / Spanish**. Verified end-to-end: real job with live
    progress produced both "EN (AI)" and "ES (AI)" tracks (¡"(música lúgubre)"!).
    *Speed follow-up:* on the Dell, transcription is CPU-bound (slow for long films) — switching to
    the whisper cuBLAS build for the 1050 Ti via `whisperBinUrl` would make it much faster.
- **Collections tab + Live TV + AI subtitles (Whisper)** — three pipeline features in one batch:
  - **Collections tab** (nav, beside Library): owned movies grouped by TMDB franchise. A new
    background `backfillMovieDetails()` fetches each movie's details **once** (`col_checked`
    flag) to store `collection_id/name/poster` **and** runtime (one request, reused by Live TV).
    `GET /api/collections` + `/api/collections/:id`; Movies/TV toggle (TV shows a friendly
    empty state — TMDB rarely groups TV); grid of franchise cards → collection page of owned
    films, playable. Remote-navigable (`.coll-card` added to the focus engine).
  - **Live TV (channel surfing)**: a deterministic virtual broadcast built client-side from the
    library — every channel is a seeded looping playlist and "now playing" is computed from the
    **wall clock**, so every device tuned in sees the same thing on air. Channels: THE MAIN EVENT
    (movies), THE BINGE (series), genre stations (ADRENALINE/NEBULA/PRESTIGE…), a REWIND decade
    channel; movies + shows mixed. A cinematic "TV screen" (now-playing backdrop, ● LIVE,
    progress through the program, up-next time) + a channel **guide**; ▲▼ surf, Enter tunes in
    (a movie **drops in at the live offset** like catching a broadcast mid-way; a show plays its
    next episode). Live TV owns the arrows while active (focus engine steps aside via `lt-active`).
  - **AI subtitles (whisper.cpp)**: one-click install from ⚙ Settings (CPU build into `tools/`;
    the Dell's 1050 Ti can use the cuBLAS build via `whisperBinUrl` in config). In the player's
    subtitle menu, **✨ Generate with AI** → *Transcribe spoken audio* or *Translate to English*;
    ffmpeg extracts 16 kHz mono → whisper → WebVTT sidecar (`<file>.<lang>-ai.vtt`, cached), which
    the subtitle plumbing now serves (`.vtt` sidecars are first-class alongside `.srt`) and labels
    "EN (AI)"/"Auto (AI)". Verified end-to-end on real media (install → generate → served track).
    Note: translating *to non-English* targets (e.g. English→Spanish) still needs a separate
    translator step — whisper only translates to English; captured as a follow-up.
- **Server-side playback prefs + player v4 (visible remote focus, cleaner theater UI)** —
  fixes the owner's top complaints for real this time:
  - **Version & caption-delay memory moved server-side** (new `prefs` key-value table in
    SQLite + `GET/POST /api/prefs`). localStorage was per-browser, so choices made on the PC
    never followed to the TV — that's why "remember my version" kept failing. The client keeps
    an in-memory mirror, writes through on change, and **auto-migrates any old localStorage
    prefs to the server on first load**. Watch state was already server-side (DB).
  - **Visible focus in the player.** Arrow keys move a **glowing focus ring** across the
    scrub bar and buttons (same visual language as the library cards) so you can always see
    where you are. Bar = home position: ←/→ **seek with a time-bubble preview** (repeated
    presses accumulate, commit ~0.5 s after the last press), Enter = play/pause, ↓ drops to
    the buttons (←/→ move, Enter presses, ↑ returns). First press with hidden controls only
    reveals them. Gear+Enter opens the settings menu (which already had its own highlight).
    Mouse use hides the ring; the next key press brings it back.
  - **Cleaner theater UI**: removed the floating center button cluster (video click and the
    bottom bar are the controls; a calm **paused badge** appears when paused); taller
    scrub bar with a hover/drag time bubble; bigger round buttons (46 px, 10-ft friendly);
    stronger bottom gradient; skip-intro/up-next/menu raised above the taller bar.
- **Playback engine (FFmpeg) + player v3** — the player now plays **every file type**.
  New `src/ffmpeg.js`: **one-click FFmpeg install from ⚙ Settings** (downloads a static build
  into git-ignored `tools/`, extracts with Windows' bundled bsdtar, re-detects — no CLI, made
  for the Dell), ffprobe **probing** (cached), a **direct-vs-transcode decision**
  (`GET /api/play/:kind/:fileId`, also returns the real duration), and **live transcoding**
  (`GET /api/transcode/:kind/:fileId?start=s`) to fragmented MP4 — video/audio are **copied
  when already browser-compatible** (mkv h264+ac3 = cheap remux), re-encoded otherwise;
  **NVENC** used when *functionally* present (verified with a 1-frame test encode — merely
  being listed isn't enough, that burned us on a machine without the NVIDIA driver).
  Player upgrades: **virtual timeline** for transcode streams (seek restarts the stream at an
  offset; scrub/time/progress/Up-Next all run through `cur()`/`dur()`); **caption-delay popup
  stays open** for repeated ± presses (an outside-click handler counted re-rendered, detached
  buttons as "outside" — fixed) and the delay is **remembered per file+track** (`sd:` keys);
  **per-title version memory** (`verid:m<id>`/`verid:e<id>`, dropdowns reflect it); captions
  re-render on a 200 ms timer (not just `timeupdate`) with optional-hours timestamp parsing
  and multi-cue support; **CC with no tracks jumps straight to online search**; playback errors
  show a real in-player message (and point at Settings when FFmpeg is missing).
  **Remote-friendly player**: ←/→ seek ±10s, Enter/Space play-pause, ↑ opens the settings menu
  (↑/↓ move a highlighted option, Enter picks, ←/→ nudge caption delay, Back closes),
  Backspace = Back everywhere. Fix: `/api/check-update`'s **synchronous git fetch froze the
  event loop** (stuttered active streams every 30 min) — now async `execFile`.
  Also fixed: focused (scaled) cards **no longer clip** inside horizontal scrollers
  (`.dp-hscroll`/`.season-cards` got padding+negative-margin breathing room).
- **Full cinematic detail page** (movies + shows): full-page takeover with a big backdrop splash
  (distinct from the poster), genres, runtime, a discreet **version dropdown** showing file
  differences (quality · size · codec/source), **Cast & Crew** and **Trailers** and **More
  Like This** (TMDB, recommendations cross-referenced with the local library). New
  `/api/movies/:id/extra` via `tmdb.movieExtra()`.

---

## 🔜 Next (start here — priority order)
0. **Verify the new browse rows on the real TVs.** Shipped to every client on 2026-09-10: the
   Dell took the update (now on `da8d39e`, confirmed live against the real library — 1636
   movies, 334 shows, 93 collections, 22 rows a visit out of a 73-row pool, a different hand
   each reload), which carries web, Android TV and webOS; **TestFlight build 72** carries the
   Apple TV. What's unverified is how it *reads* on a television: whether 13 rows is the right
   number for a TV page, whether the emoji row titles land at 10 feet, and whether the seasonal
   row is noticeable where it sits (second, under Continue Watching).
0. **Skip Intro — REBUILT & re-enabled (2026-07-13).** Fixed the two things that got it pulled:
   (1) **accuracy** — `src/introdetect.js` now matches each episode against several others and keeps
   only the intro range a **consensus** of pairings agrees on (≥2 for 3+-episode seasons), so a
   one-off shared music cue no longer produces a false intro (the old code trusted a single adjacent
   pair). (2) **the button** — `SKIP_BUTTONS_ENABLED = true`, driven ONLY by named chapters +
   fingerprint ranges; the old 1–150s time-heuristic (what made it "persist until pressed") is gone,
   and it's **one-shot per file**. Skip lands on the keyframe just PAST the intro on the copy path
   (`/api/seekpoint?after=1` → `keyframeAtOrAfter`, falling back to keyframe-before when the next one
   is a big-GOP overshoot, so it never eats episode content); re-encode/direct paths seek exactly.
   Detection job is **ON by default** (`config.introDetection !== false`), still fully async + paced.
   Verified on synthetic seasons: shared intro detected incl. **cold open** (10–31s), **no false
   intro** on unrelated content, button appears in-range and skips cleanly past the theme.
   **Still needs threshold tuning on the real library** (`BIT_THRESH`/`MIN_INTRO_SEC`/`AGREE_SEC`) —
   run it on the Dell and watch a few shows. Credits detection is still chapter/tail-window only.
0b. **Whisper "auto-generate subtitles for files that have none" (opt-in toggle).** Owner asked
    whether to pre-generate like intros — decided NO for the whole library (too expensive, rarely
    needed), but a targeted background job for files with **zero** existing subtitle tracks is
    worth a Settings toggle. Explicit translations stay on-demand.
0c. **Native Apple TV app: drop the fullscreen toggle** (TVs are always fullscreen) + other
    browser-isms (cursor hiding). Deferred to when the native client is built.
1. **tvOS look & feel — polish pass (the focus engine itself is DONE, see above).** The remote
   focus engine (arrow/Enter/Back nav, scale+glow, dim, wrap, scoped to modals/detail) shipped.
   Remaining refinements: verify it on the **real Apple TV / Fire TV remote** (their D-pads emit
   arrow keys, but confirm Enter/Back mappings); optionally push **larger 10-ft typography** more
   broadly (currently only the top menu grows in remote mode); let the remote **focus + type in
   the search box** (deliberately excluded for now so arrows keep navigating); consider a
   left/right **Skip Intro / Up Next** reachable by remote inside the player.
2. **Embedded subtitles — DONE (2026-07-13).** Text subtitle streams inside `.mkv`/`.mp4`
   (subrip/ass/mov_text; bitmap PGS/VobSub excluded — they'd need OCR) now appear in the
   player's subtitle menu alongside sidecars, labeled "ENG (embedded)" etc. New
   `GET /api/subtitles/list/:kind/:fileId` returns the full track list (sidecars first,
   embedded after — same `?idx=` addressing as `/api/subtitle/...`, which extracts embedded
   tracks to WebVTT on first use and caches them in git-ignored `data/subcache/`). The player
   refreshes its track list when playback starts, so detail endpoints never probe files.
3. **Audio‑track selection** — pipeline exists; add an `audio=N` param to
   `/api/transcode` (`-map 0:a:N`) and list probe-detected audio tracks in the player menu.
4. **Skip Intro accuracy** — upgrade the heuristic with ffprobe chapter markers (probe() is
   available now) / per‑show manual ranges.
5. **Verify on the real Dell library (~1592 movies):** install the playback engine from
   ⚙ Settings (one click; NVENC should light up on the 1050 Ti), then real‑media playback
   (mkv transcode, seek, subtitle sync/offset with remembered delay, version memory, Up Next),
   genre backfill at scale, Library A–Z performance.

**Decision still open:** the native Apple TV *app* delivery — cloud‑build → TestFlight ($99/yr)
vs a Fire TV / Nvidia Shield box. (Separate from #1, which is the *web* UI feeling tvOS‑like.)

## 🎯 Owner's requested pipeline (queued 2026‑07‑10)
**Items 1–3 SHIPPED** (see "Collections tab + Live TV + AI subtitles" under Done). Remaining
follow-ups + the still-gated item 4:

- **AI subtitles speed — DONE** (GPU cuBLAS auto-select + greedy decoding). Possible next:
  a model picker (tiny/base/small) and a "generate ahead of time" batch for a whole show.
- **Live TV polish**: per-show episode-length durations in the schedule (currently a 30-min block
  per series airing), horizontal time-scroll in the guide, channel logos, and letting a tuned
  **show** drop into the live episode+offset (movies already drop in at the live offset).
  DONE this pass: DirecTV-style EPG grid, nav-overlap fix.
- **Collections**: a Home "Your Collections" row; group TV franchises where TMDB has them.
  DONE this pass: only surface franchises with 2+ owned films.

4. **Requests → Radarr/Sonarr — DONE (2026-07-11).** A **Requests** nav tab: type a movie/show,
   it searches Radarr (`movie/lookup`) + Sonarr (`series/lookup`) and one click **adds + triggers
   a search** so the downloader grabs it. `src/arr.js` talks to the v3 APIs (`X-Api-Key`), fetching
   each instance's quality profile / root folder / language profile so nothing's hardcoded. Connect
   in ⚙ Settings (Radarr/Sonarr URL + API key → saved in git-ignored `config.json`). Owned titles
   show "Already in library." **Verified end-to-end on the Dell against real Radarr 6.2.1.10461 +
   Sonarr 4.0.18.2978 (2026-07-11):** status connected, search returns movies+shows with in-library
   flags, adds land in both apps monitored with a search triggered (movie picked HD-1080p profile;
   Sonarr v4 language-profile handling clean). No API-compat issues.
   **Follow-ons shipped:** a live **"Downloading now" queue** in the Requests tab (polls
   Radarr/Sonarr `/queue` every 8s — title, progress bar, state/ETA/quality, error rows first)
   and a **quality-profile picker** (per-service Movie/Show selects; the chosen `qualityProfileId`
   is passed through to the add; defaults to 1080p). Verified against the mock.
   Possible next: a "my requests" history list; per-item cancel/remove from the queue.

<details><summary>Original detailed notes for items 1–3 (kept for reference)</summary>

1. **Auto‑generated / translated subtitles (Whisper).** When no subtitles exist for a title —
   or the owner wants a language we don't have (e.g. an English movie, but they need **Spanish**
   subs) — **generate them locally**. Pipeline: ffmpeg (already installed via `src/ffmpeg.js`)
   extracts/decodes audio → a **Whisper** model transcribes to timed cues → optional
   **translation** to the target language → serve as WebVTT through the existing subtitle plumbing.
   - Likely **whisper.cpp** (a small static binary + a downloadable model, installed the same
     one‑click way as ffmpeg into `tools/`; no Python). GPU (1050 Ti) can accelerate.
   - Whisper can transcribe **and translate to English** natively; for **other target languages**
     (Spanish, etc.) pair transcription with a translation step (research: whisper translate is
     English‑only, so non‑English targets need a separate translator — argos‑translate offline,
     or a translate API). Decide offline‑only vs API.
   - UX: in the player's subtitle menu add **"Generate subtitles…"** with a language picker; show
     progress (it's slow — background job, cache the result as a sidecar `.vtt` next to the file
     or in `data/`). Reuse the server‑side prefs/caching patterns. Persist generated tracks so
     it's a one‑time cost per file+language.

2. **Collections tab (next to Library).** We already pull TMDB collections (movie detail shows a
   "… Collection" section via `belongs_to_collection`). Promote this to a **top‑level nav tab**
   beside Library: a **Movies / TV toggle**, then a grid of **collection cards** (franchise
   poster + count of owned entries); opening one lists its entries in order, owned ones playable
   (same treatment as the detail‑page collection row). Needs `collection_id` stored at enrich
   time so we can group owned titles without a live TMDB call per render (see the existing
   "Franchise home row" backlog note — same prerequisite). TV "collections" ≈ franchises where
   TMDB has them; otherwise the toggle can group by show for now.

3. **Live TV mode (channel surfing).** A mode that organizes the library into **channels named
   like real TV stations** and makes it feel like **surfing broadcast TV**. Movies and TV shows
   are **mixed** on a channel. Think: each "channel" has a running **schedule/now‑playing** so
   tuning in drops you into something already "in progress," and ↑/↓ (or channel buttons) surf
   between channels while ←/→ do something channel‑appropriate. Build a **virtual schedule**
   (deterministic from a seed + wall clock so every device tuned to a channel sees the same thing),
   group content into themed channels (by genre/decade/franchise → e.g. "Action Blvd", "90s
   Nights", a Marvel channel), and a **guide/EPG** view. Remote‑first, leans on the tvOS focus
   work. This is the biggest of the four — its own multi‑batch effort.

4. **Requests window → Sonarr/Radarr.** A place to **request** movies/shows not in the library,
   eventually wired to **Radarr (movies)** and **Sonarr (TV)** to auto‑fetch. **DO NOT BUILD YET
   — the owner will greenlight this explicitly.** (When greenlit: a Requests view + a `requests`
   table; integrate Radarr/Sonarr APIs with server‑side API keys in `config.json`, never
   committed. Until then, leave this untouched.)

</details>

## 📋 Backlog (owner-requested — fill in)
> The owner said there's "a massive amount of things to get done." List them here with
> enough detail for a cold agent to act. Template:
>
> - **<feature>** — what it should do, why, any specifics / acceptance criteria.

- **Skip Intro — accuracy upgrade** — the heuristic Skip Intro button is done. Upgrade with
  real skip points: **ffprobe chapter markers** (many `.mkv`s tag "Intro"/"Credits") and/or
  **per-show manual intro/outro ranges** the owner sets once.

- **Audio track selection** — pick among multiple embedded audio tracks. Browser `<video>`
  can't reliably switch embedded audio tracks, so this needs **ffprobe** (detect tracks) +
  **ffmpeg** to remux/transcode the chosen track server-side. Bigger infra (same ffmpeg work
  as transcoding). Player exposes `audioTracks` as a best-effort stopgap where the browser
  supports it.
- **Franchise home row (refinement)** — the movie detail already shows a Collection section;
  a follow-up is a Home "Your Collections" row grouping *owned* movies by franchise (needs
  collection_id stored at enrich time).
- **Sort / filter options** on the browse-all grids (by year, rating, recently added, unwatched).

## 🧭 Major milestone: Apple TV app (decision pending)
Owner wants a native Apple TV client but has no Mac. Options:
- **Cloud-build → TestFlight** (Codemagic/GitHub Actions macOS runners → TestFlight → install
  on the Apple TV). Needs **$99/yr** Apple Developer. True native app, no Mac at home; slow
  build/iteration.
- **Pivot to Fire TV / Nvidia Shield** — sideload a custom app or load a web app; no Apple fee,
  fast iteration.
Not started. Needs the owner's call on the path.

**Formats the client must support (owner's list):** video MKV, MP4, AVI, M4V, WMV, MPG, 3GP;
audio AAC, E-AC3 (DD+), AC3 (DD), MP3, DTS, Opus, TrueHD, MP2, WMAv2, WMApro, FLAC. On the **web**
player these already work via the ffmpeg transcode path (only MP4/M4V/MOV/WebM direct-play).
A native **Apple TV** app (AVPlayer) direct-plays more (HEVC, AC3/E-AC3 passthrough) but not all
(DTS/TrueHD/WMA/AVI/WMV) — so the native client will need the **same server-side transcode
fallback**, with a client-specific direct-play capability list to avoid transcoding what AVPlayer
can already handle. Keep `src/ffmpeg.js`'s `playInfo()` decision per-client when that lands.

## 💡 Ideas (not yet requested — for discussion)
- Sort/filter (year, rating, recently added, unwatched) and a "Recently Added" row.
- Global search across movies + TV at once.
- Hardware transcoding via the 1050 Ti's NVENC for codecs a browser/client can't play,
  and for lower-bandwidth streams.
- Remote access outside the home (e.g. Tailscale) — private, no port-forwarding.
- Auto-start on boot pointed at `run.bat` (so updates keep working after reboots).
- Music and/or photo libraries.
- Multiple users / simple profiles.
- Better fuzzy matching + a manual "fix match" UI for titles TMDB gets wrong.
