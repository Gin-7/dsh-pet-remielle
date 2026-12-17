# dsh-pet-remielle · Remielle Desktop Pet

[![npm version](https://img.shields.io/npm/v/dsh-pet-remielle)](https://www.npmjs.com/package/dsh-pet-remielle)
[![awesome dsh plugin](https://awesome-dsh-plugin.com/badge.svg)](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

A multi-pet web desktop pet **driven by real DSH session events** — it tracks DeepSeek Harness task progress in real time and presents it with sticker animations + status bubbles.

- Multi-pet registry + status bubbles (project / phase / tasks / progress in real time)
- SSE live push + optional desktop floating window (bundled Electron, transparent & always-on-top)
- Double-click drawing: brush-reveal artwork (drawing → satisfied → fade-out)
- Built-in version check + one-click incremental update
- Shared settings in Settings and the plugin detail page (appearance / pets / behavior / desktop float / about)

> Compatible with the DeepSeek Harness web profile and its forks on DSH `>0.2.0 <0.4.0-0`, including `0.3.0-rc.1`. Requires Node.js `>=24.22.3`. Desktop mode is off by default and can be enabled anytime.

---

## Features

| Capability | Details |
|---|---|
| State source | DSH `session/event` real events — no DOM scraping |
| State machine | Pure-function `PetReducer` with mood mapping (unit-tested) |
| Message protocol | Typed protocol (protocol.js) |
| Configuration | schemastery persistence + DSH Settings / plugin detail page |
| Multi-session priority | Approval > plan review > waiting for an answer (ask_user_question) > completion reminder > waiting/error > current session > state priority > recency. Hysteresis only stabilizes the top two; third and later still rotate with recency |
| Live push | SSE stream (auto-reconnect + polling fallback) |
| Status bubble | Adaptive two-layer deck on both the in-page pet and the desktop window: top status card + `+N` summary backboard; message + detail (project · completed x/y · phase) |
| Session actions | Click a card, `?`, or `!` to open its session. When no web client is connected, the desktop card opens DSH in your system browser |
| Tool approvals | `✓` allows the current request once through the DSH approval API or the native panel on older hosts. Check the session if the request changes or the answer fails |
| Computer Use | The pet alerts you to the first-use notice (DSH 0.3.0-rc.3 and later), app access requests and system input requests. Click the pet to open the session, then acknowledge the notice or review permissions in DSH |
| Unread reminders | Hosts with `sessionStatus` synchronize web and desktop reminders. A green dot marks completed or stopped background turns. Stopped turns show a neutral unread message. A pink ring marks errors. Older hosts keep local completion reminders |
| Read and unread marks | DSH acknowledges a session after its contents load in the focused tab. Manual unread marks persist until you reopen the session or mark it read |
| Balance | With both status and usage on, the left dot or a wheel on the bubble switches to the balance page (60s auto-refresh, rolling-number animation, stale fallback on network blips); stays on the current page, no auto-return |
| Today usage | Two modes: ledger (default, token-free, balance-delta) / real-time token (platform usage API + peak/off-peak pricing, exact) |
| Desktop float | Bundled Electron transparent always-on-top window (opt-in) |
| Multi-pet | Plugins → Remielle Desktop Pet → Pets (registry + switch active pet) |
| Version update | Built-in check + one-click incremental update |

---

## Sticker (mood) → State Mapping

| Sticker | Preview | Trigger |
|---|---|---|
| 01 Drawing | <img src="assets/pets/remielle/01.gif" width="56" alt="01 Drawing"/> | THINKING + streaming: streaming output / double-click drawing |
| 02 Slacking | <img src="assets/pets/remielle/02.gif" width="56" alt="02 Slacking"/> | WORKING / ERROR: tool calls (search/edit/test/command) |
| 03 Pleased | <img src="assets/pets/remielle/03.gif" width="56" alt="03 Pleased"/> | PULSE SUCCESS: turn completed / drawing finished / click interaction |
| 04 Thinking | <img src="assets/pets/remielle/04.gif" width="56" alt="04 Thinking"/> | THINKING: turn/step start, reasoning, result compilation |
| 05 Waiting | <img src="assets/pets/remielle/05.gif" width="56" alt="05 Waiting"/> | WAITING: question answer, approval pending, plan review, turn blocked |
| 06 Idle | <img src="assets/pets/remielle/06.gif" width="56" alt="06 Idle"/> | IDLE / DISCONNECTED: idle, after turn ends |

When multiple sessions run concurrently, the top task is selected by `approval > plan review > waiting for an answer > completion reminder > waiting/error > current session > state priority > recency`; every other session is represented by a clickable `+N` summary backboard. Sub-agents are ignored by default (configurable).

### Pet Definition Convention

```
assets/pets/<id>/01.gif  Drawing (output)
assets/pets/<id>/02.gif  Slacking (tools/errors)
assets/pets/<id>/03.gif  Pleased (completed/interaction)
assets/pets/<id>/04.gif  Thinking
assets/pets/<id>/05.gif  Waiting
assets/pets/<id>/06.gif  Idle
```

Optional extensions (don't affect completeness validation):
```
assets/pets/<id>/07.gif           Extra sticker slot
assets/pets/<id>/pet-manifest.json  Per-sticker alignment offsets + artwork count
assets/pets/<id>/pics/<n>.png      Artwork images (double-click to pop, n starts at 1)
```

`id` may contain only letters, numbers, underscores, and hyphens. Built-in pet: **Remielle** (see `NOTICE` for asset copyright).

---

## Installation

For **DSH / DeepSeek Harness** (including Fairy and other DSH-based forks) web profile.

```powershell
# Option 1: npm registry (recommended, one-click incremental update)
dsh plugin --profile web add dsh-pet-remielle

# Option 2: GitHub repository (build install, no version check)
dsh plugin --profile web add github:Gin-7/dsh-pet-remielle

# Option 3: Local directory (dev/debug, link install)
dsh plugin --profile web add D:\path\to\dsh-pet-remielle

# Option 4: GitHub Release tgz
dsh plugin --profile web add "C:\Users\you\Downloads\dsh-pet-remielle-<version>.tgz"
```

Plugin row id: `dsh-pet-remielle`. Uninstalling removes everything cleanly.

---

## Updating

Built-in update check in Plugins → Remielle Desktop Pet → About + bottom-right update bubble: registry installs use the official DSH plugin manager to find compatible versions and update them, including its failure restoration. The DSH Plugins page is also available from the update card.

| Install type | Version | Update method |
|---|---|---|
| Local link | ≥ 0.3.0 | One-click `git pull` (incremental) |
| npm registry | ≥ 0.3.0 | Official `pluginManager.listVersions` / `updateBundle`; older hosts retain `pnpm update --latest` |
| Any type | < 0.3.0 | **No auto-update**: package/row-id changed since 0.3.0 — must fully uninstall then reinstall |

> **Why?** Before 0.3.0 there were package/row-id renames (before 0.2.0 it was `@dsh-external/dsh-client-ui-pet-remielle`, from 0.2.0–0.3.0 it was `dsh-pet-remielle`). `git pull`/`pnpm update` can't cross that boundary, so versions below 0.3.0 must be uninstalled first (otherwise you get `loaded without registering … via __ModuleLoader__.load` errors):

```powershell
# Uninstall by the actual old row id (whichever applies):
dsh plugin --profile web remove @dsh-external/dsh-client-ui-pet-remielle   # <= 0.2.0
dsh plugin --profile web remove dsh-pet-remielle                            # > 0.2.0

# Reinstall latest:
dsh plugin --profile web add dsh-pet-remielle
# or: dsh plugin --profile web add github:Gin-7/dsh-pet-remielle
```

> The same uninstall/reinstall guidance is shown in Plugins → Remielle Desktop Pet → About when the installed version is below 0.3.0.

---

## Desktop Floating Mode (opt-in)

`desktopMode` is off by default. When enabled, a **transparent, always-on-top, frameless** Electron window displays the pet.

- The switch saves your preference. The web pet stays visible until the desktop window reports that it is visible. Right-click the web pet or open the desktop settings to check the status, retry manually or turn desktop mode off.
- After a startup timeout or unexpected exit, the plugin retries up to twice, waiting one second and then three seconds. The retry count resets after 30 seconds of stable operation to prevent crash loops. Closing the window manually stops automatic retries.
- The window resumes when DSH confirms a live update or rollback. If the update requires a restart, the web pet remains available until DSH restarts.
- Window supports dragging (position remembered), scroll-wheel zoom, double-click drawing, right-click menu.
- The independent window uses a private local channel for assets, state and configuration. It does not need browser login cookies; the in-page pet stays visible until the first frame loads and the window is visible.
- The desktop pet shares the web pet’s stacked cards, balance toggle and tooltips. `✓` requires a connected web client to allow a request once. Offline approvals are never replayed.
- Known limit: the sidebar “pending content” green-dot feed is synced only while a **web client is online**. Reminders that appear while the page is closed may be missing from the desktop bubble until the page is opened again.
- The desktop window compensates UI size from the system scale so it matches the in-page pet.
- Double-click drawing: artwork appears in a **desktop top-right** independent window, brush-reveal along the diagonal, then "Pleased → fade-out".
- Right-click menu: switch to web mode, lock, bubble toggle, size, drawing, etc.
- Closing/switching returns to the in-page pet automatically; the window closes when the DSH host exits (within 1 second).
- The desktop window's Electron data dir is pinned under the system application-data directory (`%APPDATA%\dsh-pet-remielle` on Windows) instead of a temp dir, which disk-cleanup tools would wipe along with its cache. Only one desktop window may hold it at a time: on detecting another live instance (host restarted while the old window is still exiting) it falls back to a pid-suffixed sibling directory, so the two never share one Chromium cache.

**Electron runtime sources (in order)** `DSH_PET_ELECTRON` → external cache → `vendor/electron-<platform>-<arch>/` → system-installed Electron → in-page only.

On Windows, if Electron exits with `0x80000003` before the window is ready, Remielle retries once from the default cache if the first launch used another location. If the default cache is missing, turning on desktop mode prompts you to download the runtime. You can cancel and keep using the in-page pet. Restarting DSH restores the configured search order.

> **First run**: if desktop mode is enabled but no Electron runtime is found locally, a **prompt will offer to download and install it** (requires confirmation, about 100–220 MB). Download failure falls back to in-page display automatically. You can also manually extract the matching Electron release to `vendor/electron-<platform>-<arch>/` or set `DSH_PET_ELECTRON` to an existing executable (`electron.exe` on Windows, `Electron.app/Contents/MacOS/Electron` on macOS, `electron` on Linux).

### Platform support

| Platform | Desktop float | In-page pet |
|---|---|---|
| Windows x64 | ✓ (Electron transparent window) | Hidden once the window is ready |
| macOS (arm64 / x64) | ✓ (matching darwin runtime) | Hidden once the window is ready |
| Linux x64 | ✓ (matching linux runtime) | Hidden once the window is ready |

---

## Usage

- **Single-click the pet** to open the top pending approval, plan review, question or computer-use request. You still make the decision. A collapsed bubble expands first. With no pending requests, the pet changes moods. The Behavior setting applies to both views.
- **The floating pet** uses `dsh://open` to bring DSH Desktop forward. With DSH Web, it switches sessions in connected pages or tries to open DSH if none are connected. Switching to another app stops further attempts to bring the window forward.
- **On Windows**, the pet can restore the original browser window when exactly one page is connected. A bundled PowerShell script identifies it by a temporary title marker. No browser extension is required. If a Firefox page with a draft becomes visible without a focus event, the pet checks that the window is in front and the request is still pending before switching sessions.
- **Background tabs** can open in a new window if the original window cannot be found. This requires a standard installation of Edge, Chrome or Firefox, a loopback address and the same browser profile. The original tab only tries to close once the target conversation is visible and focused. Chrome also requires confirmation from Windows. Edits, drafts, dialogs and multiple history entries keep the original tab open. Script restrictions or browser policies may require you to switch or close tabs manually.
- **Double-click pet**: enter drawing animation; after completion a artwork pops up (screen top-right) and fades out.
- **Right-click pet**: the **same menu** in-page and in the desktop window (same width and order, sliders aligned) — character size / opacity / mirror / lock position / pause animation / show bubble / drawing / reset position / desktop float mode. "Reset position" clears both the in-page and the desktop-window position at once; "Pause animation" freezes on the **currently displayed frame** (not the first frame) — exact on secure contexts (`127.0.0.1` / `localhost` / https), falls back to the first frame over plain-HTTP LAN addresses; resuming replays the GIF from frame 0 (an inherent consequence of re-assigning `src` — `<img>` cannot seek to a given frame).
- **Full settings (Settings → Pet Management / plugin detail page)**: enable / hide pet, pet management, respond to sub-agents, usage mode and platform token, bubble sub-toggles and bubble-scaling details — these are either low-frequency or would remove their own entry point (hide pet), so they stay out of the right-click menu.
- **Both ends share one theme source**: the in-page menu/bubbles and the desktop window use the **same colours** and follow the **same** theme — the page reports the host theme (`body[data-ds-dark-theme]`) and the desktop window colours itself from that report; with no web client online (or the report expired) it falls back to the **system** light/dark setting, which stays a sensible default for a standalone window. Rows, order and geometry match item by item as well (a toggle's check mark never changes its row height), and a cross-file assertion pins the colours.
- **Bubble paging**: with both status and usage on, the left dot or a wheel on the bubble switches between the status card and the balance page; stays on the current page, no auto-return.
- **Scroll wheel (pet)**: resize character.
- In-page pet menu can also launch the desktop window.

---

## Balance & Today Usage

With both status and usage on, the left dot or a wheel on the bubble shows your DeepSeek account balance and today's spend (bubble shows "DeepSeek Balance ¥X" + "Today ¥X · Off-peak/Peak", the period is color-coded: green = off-peak, red = peak). Usage-only shows the balance page directly. Stays on the current page; does not auto-return to status.

- **Balance**: from the official API `api.deepseek.com/user/balance` (credential `DEEPSEEK_API_KEY`). Auto-refreshes every 60s; switching to the balance page fetches once; rolling-number animation on changes; transient network blips keep the last known balance instead of flashing errors.
- **Today usage · ledger (default, token-free)**: accumulates balance deltas into `$DSH_HOME/.dshp-usage.json` (cross-day reset & archive). No extra token needed, but it is an estimate — usage while DSH is off is not recorded.
- **Today usage · real-time token (exact)**: after configuring the platform session token `DEEPSEEK_PLATFORM_TOKEN`, it queries the platform cost API (`platform.deepseek.com/api/v0/usage/by_api_key/cost`) and reads the platform's own per-hour CNY amount — no local pricing table, so DeepSeek price changes are followed automatically:
  - The bubble also shows the current period (off-peak / peak): on workdays peak is 09:00–12:00 and 14:00–18:00 Beijing time, while **Saturdays, Sundays and Chinese public holidays are off-peak all day** (weekends that are adjusted workdays still count as off-peak, matching the official rule). The holiday calendar falls back to a built-in table and silently refreshes a public calendar in the background (cached at `$DSH_HOME/.dshp-holidays-<year>.json`), issuing a year-only request on first use or after expiry
  - Falls back to ledger mode when the token is missing or invalid

**Switching usage mode**: Plugins → Remielle Desktop Pet → Behavior → "Usage Mode" (ledger / real-time token). The same option is also available under Settings → Pet Management → Behavior.

> To obtain `DEEPSEEK_PLATFORM_TOKEN`: sign in to platform.deepseek.com → F12 DevTools → Network → open the "Usage" page → copy the `Authorization` header value of the `api/v0/usage/...` request → add it to the DSH credentials service.

---

## Configuration (Plugins → Remielle Desktop Pet)

| Field | Default | Description |
|---|---|---|
| enabled | true | Show the pet (hiding it immediately; plugin-manager bundle enablement is managed separately) |

All other appearance/behavior options (size, opacity, mirror, lock, bubble, usage mode, desktop float, pause, hide, etc.) are shared between Settings → Pet Management and the plugin detail page, not duplicated in the Built-in Plugins list. The few that are instantly visible and high-frequency also appear in the right-click menu (list under "Usage") — both ends share one skeleton and one set of labels, so changing one means changing the other.

## Settings and plugin detail page

Under **Pet Management → Appearance**, choose automatic or fixed sizing independently for width and height. The same settings apply to status, idle and balance bubbles on the web and desktop.

- Automatic width starts at 150 px and grows with the content up to 440 px by default. Adjust the maximum width from 200 to 600 px. Top and bottom padding default to 10 px each and can range from 4 to 24 px.
- Fixed width ranges from 200 to 600 px and fixed height from 50 to 150 px, measured before scaling. Bubbles narrow to fit the available space and grow taller when needed. Long titles and details each stay on one line.
- Resetting bubble dimensions preserves the pet size and bubble zoom.

Pet registry as its own tab, alongside **Appearance / Pets / Behavior / Desktop Float / About** (five tabs). Current DSH provides both **Settings → Pet Management** and **Plugins → Remielle Desktop Pet**, using the same component and configuration endpoints. After saving in either entry, reopening the other reads the same configuration. Older DSH versions without the plugin-manager configuration slot continue to use **Settings → Pet Management**.

- Enable/disable pets, set as current, rename, add new pets; pets with a missing directory or incomplete stickers show the reason on the card (the enable switch is disabled alongside).
- Behavior settings include enable, lock, click to open pending requests, pause, hide, respond to sub-agents, show bubble and **usage mode**.
- "Update": shows current version, check for updates, one-click update, upgrade guide.
- "Feedback": shows pet version, submit bug reports / feature requests.

---

## Development

```powershell
npm install
node scripts/build-client.mjs    # Build lib/client.js (version injected from package.json)
npm test                          # Quick checks for DSH compatibility, session state, approvals and desktop communication
npm run test:all                  # Build once and run all tests, including the quick checks
npm run test:unit                 # Unit tests only
npm run test:platform             # Platform tests only
npm run check                     # Syntax check
```

### Directory Structure

```
src/
├── index.js          # Host: config, event wiring, config/state/balance/pets/assets/desktop endpoints, self-update routes
├── balance.js        # Balance service: fetch (retry/cache/stale fallback), today usage (ledger/token), peak pricing
├── holidays.js       # Holiday calendar: peak/off-peak decision (weekends & public holidays are off-peak all day), builtin table + remote refresh + disk cache
├── self-update.js    # Version check + one-click update (GitHub direct + HTTP proxy fallback; git pull / pnpm update)
├── pet-reducer.js    # Pure state machine: session events → state/pulse/task (unit-tested)
├── protocol.js       # Typed protocol: PetState / PetMood / PetMessageKind
├── pets.js           # Pet registry: directory discovery/merge/validation (unit-tested)
├── status-copy.js    # Remielle-flavored status copy (replaceable)
├── turn-watchdog.js  # Turn-hang watchdog: recovers a session stuck in THINKING after a forced kill
├── desktop-window.js # Desktop mode: Electron discovery + window process management (unit-tested)
├── electron-fetch.mjs # On-demand cross-platform Electron runtime download and extraction
├── pet-window.cjs    # Desktop mode: Electron main (transparent window + top-right artwork window)
├── pet-window-paths.cjs # Pet-window userData directory policy (isolated from the host's Electron)
├── pet-preload.cjs   # Pet-window preload: page ↔ main bridge (click-through, drag, hit rects, menu expand)
├── pet-view.html     # Desktop mode: pet window page (GIF + bubble + SSE + drawing + balance bubble)
├── balance-widget.js # Balance controller (client): fetch/rolling animation, rendered into the pet's own bubble
└── client.core.js    # Browser side: pet UI + settings (wrapped at build time)

# Shared between both ends. The `.cjs` suffix is what lets the host ESM pick the
# exports up through createRequire; the served URL keeps the `.js` extension
# because a browser <script> doesn't treat `.cjs` specially. One implementation for
# both ends, so copy and geometry can't drift apart.
├── session-order.cjs # Deck ordering (approval > plan review > ask > completion > attention …)
├── pet-tip.cjs       # Page-switch-dot hover copy, tip viewport clamp, bubble zoom resolution
├── gif-frame.cjs     # The GIF frame currently on screen (right-click pause; canvas only ever paints frame 0)
├── bubble-title.cjs  # Session-card presentation: title throttle, width measurement, approval/review/done copy & classes
└── markdown.cjs      # Markdown rendering for release notes (escape first, then transform; only http(s)/mailto links)

lib/client.js         # Build artifact (version injected, ready to use)
assets/pets/remielle/ # Remielle assets (GIFs + artwork)
scripts/build-client.mjs
test/                 # node --test
```

> When you add a shared module, wire it into **both** `scripts/build-client.mjs`
> (web bundle) and the host's route registration (desktop window). Verify the
> scripts referenced by the page and their exports in `test/platform/desktop-channel.integration.test.js`.
> Check how the window uses those modules in `test/desktop-window-ui.test.js`.

### Publishing to npm

In the npm package settings, configure GitHub Actions as a trusted publisher for `Gin-7/dsh-pet-remielle` and `release.yml`. Allow `npm publish`. The workflow uses OIDC and requires no stored npm token.

1. Update the version in `package.json` and add the matching section in `CHANGELOG.md`. Run `npm run build:client` and `npm pack --dry-run`, then merge the changes including `lib/client.js` into upstream `main`.
2. Once CI passes, tag the upstream commit with `v<version>`. Only stable tags such as `v0.4.9` trigger publication.
3. Check the “发布” run in Actions, `npm view dsh-pet-remielle@latest version`, and the GitHub Release asset. The workflow runs the full suite and publishes the same archive to both destinations. If interrupted, rerun the workflow. Any existing archive must match its expected digest.

> Published content is controlled by the `files` field: `src/`, `lib/client.js`, `assets/`, `scripts/`, `test/`, `cordis.patch.yml`, `NOTICE`, `README.md`. The `vendor/` (Electron runtime) is not published — desktop mode downloads it on demand.

---

## License & Asset Copyright

Source code is distributed under MIT License; the Remielle character art and GIF/ artwork assets are copyrighted by miHooyoverse (HoYoverse),
**commercial use and redistribution of assets is prohibited**. See `NOTICE` for details.
