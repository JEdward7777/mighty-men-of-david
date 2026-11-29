# Mighty Men of David - Repository Knowledge

## Project Overview
A multiplayer social deduction game inspired by Avalon with a biblical theme. Players use their phones to join games, receive roles, and vote on quests.

## Architecture

The game is **server-authoritative** using a Cloudflare **Durable Object**.
(It previously used WebRTC peer-to-peer, which did not work across networks —
see `harness/ISSUES.md` A1. That code was removed; history is in `harness/`.)

- One `GameRoom` Durable Object per game code holds the authoritative state.
- Players connect over a **WebSocket** (`/api/ws?code=XXXX`).
- The DO runs all game rules and sends each player only *their own* filtered view
  (`getPublicGameState` + `getPlayerKnowledge`) — secret roles never reach other
  players' browsers.
- The DO processes one message at a time behind the input gate, so simultaneous
  votes cannot race (no explicit locking needed).
- Reconnection: a per-player `token` (in `localStorage`) is the same-browser fast
  path; otherwise game code + name reclaims the seat from any device, even mid-game.
- Lobby management: a player can `leave` (removed from the roster in the lobby;
  mid-game they just disconnect), and the host can `kick` another player in the
  lobby (removed player is notified and dropped to the home screen).

### File Structure
```
src/
  game-logic.js      # Shared game rules (roles, phases, validation) — ESM
  worker.js          # Worker entry + GameRoom Durable Object
public/
  index.html         # Frontend (single-page app)
  ws-transport.js    # WebSocket transport (talks to the DO)
  manifest.webmanifest  # PWA manifest (name, icons, standalone display)
  service-worker.js     # App-shell cache; what makes the browser offer install
  icons/ fonts/ vendor/ screenshots/   # PWA assets, vendored (see "Installable")
wrangler.toml        # Cloudflare config (DO binding + migration)
harness/             # Issue tracking + migration notes
```

### Game Flow
1. Host creates game → gets game code
2. Players join with code
3. Host starts game → roles assigned (5-12 players; sizes and Fail thresholds
   are resolved from Avalon's per-player-count table at `start()` and locked in
   for that game — see `questConfigFor()` and harness/ISSUES.md D15)
4. 5 quests, each with:
   - Leader proposes team
   - Everyone votes approve/reject
   - If approved: team members vote pass/fail
   - Track quest successes/failures
5. If good wins 3 quests → Saul can assassinate Samuel
6. Game ends when one side wins

### Character Roles
- **Good**: Samuel (knows evil), David (sees Samuel/Phinehas), Mighty Man
- **Evil**: Saul (hidden, assassin), Phinehas (confuses David), Doeg (lone wolf), Sheep

## Development

### Running Locally
```bash
npx wrangler dev
# Serves the Worker + Durable Object locally via Miniflare
```

### Testing
```bash
npm test                # all 22 end-to-end suites (boots wrangler dev itself)
npm test -- heartbeat   # filter by suite name
```
The suites in `tests/` use raw WebSockets and jsdom tabs against the real
Worker + DO; see `tests/README.md` for what each covers and the conventions for
writing new ones. Run them after any change to `src/` or `public/`. For manual
testing, open multiple browser tabs — each tab is its own player.

The suite is deterministic — **a failure means something is broken.** Don't
re-run until it goes green. Before blaming the environment, read
`harness/RUNNING-TESTS.md`: it covers the output/timeout handling and the
`pkill -f wrangler` foot-gun (it kills its own shell, which masquerades as
random environment failures). Intermittent failures here were dismissed as
"flaky timing" twice and turned out to be a real reconnect-loop bug (D13).

### Deploying to Cloudflare
```bash
npx wrangler deploy
```

## Key Implementation Details

### Vote race safety
No explicit locking is needed: the Durable Object handles one WebSocket message
at a time behind the input gate, and each `GameActions` call mutates state
synchronously before any `await`, so concurrent votes can't lose updates.

### Reconnection
On join the DO issues a per-player `token` bound to the `playerId`; the client
stores it in `localStorage` keyed by `code + name` (`mightymen_id_<CODE>_<name>`),
and keeps a per-tab session in `sessionStorage` so a refresh auto-reconnects and
tabs don't clobber each other. `hello` carries `{name, playerId?, token?}`:
- valid `playerId + token` → reconnect that seat (same browser, no token change);
- otherwise, if `name` matches an existing player → **reclaim that seat from any
  device/browser, even mid-game** (a fresh token is issued). Game code + name is
  intentionally enough to get back in — see the trade-off note in the migration doc;
- otherwise a new `name` joins (lobby only).
State lives in the DO, so nothing is lost on refresh or device switch.

### Character info overlay
`#info-fab` (the "?" button) + `#info-overlay` in `public/index.html` are siblings
of `.container`, so they sit outside every screen and are reachable from all of
them. Two rules if you touch it: the overlay id must **not** start with `screen-`
(`showScreen()` hides everything matching `[id^="screen-"]`), and it must render
**nothing player-specific** — it is a static reference, identical for every
player, which is what makes it safe to read at a table.
`tests/info-page-test.mjs` asserts both.

### Quest history popup
Tapping a quest marker in `#quest-track` opens `#quest-overlay` (again, id must
not start with `screen-`). It's built from `proposalHistory` in the public
state: every team vote is appended in `GameActions.vote()` **once all ballots
are in** — the same approve/reject ballots everyone already saw on the
vote-result screen, so it reveals nothing new. Pass/Fail cards stay anonymous
(only the tally from `questResults`). Finished quests are always tappable; the
current one only after a team has been voted on. The popup re-renders on each
broadcast while open. `tests/quest-history-test.mjs` covers it.

### Fail button for everyone
Every quest member sees **both** Success and Fail, good or evil — a phone showing
a lone Success button used to give its owner away. Success and an evil player's
Fail submit immediately (deliberately no confirm step: the host already herds
people through enough taps). A good player's Fail opens `#fail-notice-overlay`,
which explains the button exists so every screen looks the same, and submits
nothing; the server still rejects a good Fail as a backstop. Keep the quest
buttons' markup identical for every role — `tests/fail-button-test.mjs` asserts it.

### Installable (PWA)
`manifest.webmanifest` + `service-worker.js` + `public/icons/` make the browser
offer to install the game; the home screen's `#install-card` is where that offer
is shown (`setupInstallPrompt()` in `index.html`), with iOS getting
Add-to-Home-Screen instructions because Safari never fires
`beforeinstallprompt`. Three things to know before touching it:

- **The shell is network-first on purpose.** The client speaks a message
  protocol to the DO, so a cached `index.html` / `ws-transport.js` could end up
  talking to a newer server. The service worker only falls back to cache when
  the network is down or slow. Cache-first is reserved for content that never
  changes under its URL: `/fonts/`, `/icons/`, `/vendor/`. Don't "optimize" the
  shell into cache-first.
- **`/api/` is never intercepted.** Game traffic must fail loudly rather than be
  served something stale.
- **`PRECACHE_URLS` lists font files by their hashed names.** Re-vendoring the
  fonts changes those names; update the list (and bump `CACHE_VERSION`) or the
  precache silently degrades. `tests/pwa-test.mjs` fetches every entry against
  the real server, so this fails loudly rather than rotting.

`public/screenshots/` holds copies of the README's screenshots — the manifest
shows them in the browser's install dialog, and it can only name files served
from `public/`. `tests/pwa-test.mjs` asserts the two copies are byte-identical,
so updating `docs/screenshots/` alone fails the suite instead of leaving the
install dialog advertising an old version of the game.

Fonts (Cinzel, Crimson Text) and the qrcodejs library are **vendored** into
`public/` rather than loaded from CDNs — same-origin means one connection on a
cold launch, no fallback-font flash, and a lobby QR code that still renders on
networks that filter CDNs. The jsdom suites strip the `/vendor/` script tag the
way they used to strip the CDN one.

### Per-player views
Clients never receive raw game state. The DO computes `getPublicGameState` and
`getPlayerKnowledge` per player and sends only that.

## Common Issues

1. **Vote button doesn't work**: Check that `game.votes[playerId] !== undefined` (not `!!value`)
2. **Phase not rendering**: Ensure all phases listed in `updateUI()` switch statement
3. **State missing after connect**: the transport resolves `createGame/joinGame`
   only after the first `state` message arrives — check the WebSocket opened.

## GitHub Repository
https://github.com/JEdward7777/mighty-men-of-david
