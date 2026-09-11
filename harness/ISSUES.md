# Issues

Problems found during a read-through of the codebase on 2026-07-13.
Severity: 🔴 critical · 🟠 high · 🟡 medium · ⚪ low/cosmetic.

Status legend: **OPEN** · **IN PROGRESS** · **RESOLVED** (with commit ref).

---

## Architecture

### A1 🔴 WebRTC P2P does not work across networks — RESOLVED
**File:** `public/webrtc-transport.js:42-47`

The `iceServers` list contains **STUN only** (`stun:stun.l.google.com`). STUN lets
peers discover their public address but cannot relay traffic. On carrier-grade /
symmetric NATs — which is exactly what phones on cellular data use — direct P2P
connections fail and there is no TURN relay to fall back to. Since this game is
designed for people on their phones (often on different networks / cellular), the
connection silently never establishes.

This is the root cause of "peer to peer connections which were not working across
networks." **Fix = the Durable Object migration** (see `DURABLE-OBJECTS-MIGRATION.md`),
which replaces P2P entirely with a server-authoritative WebSocket hub.

### A2 🔴 Host-in-browser authority is fragile — RESOLVED
**Files:** `public/webrtc-transport.js:636-644, 464-505, 174-194`

The authoritative game state lives in the **host player's browser**. If the host
closes their tab, backgrounds it on mobile (phones aggressively suspend tabs), or
loses signal, the entire game state is lost and must be "recovered" by polling
copies back from other players (`state-recovery`, `_finalizeStateRecovery`, a 2s
"newest version wins" race). Recent commit history ("Fixed a host reconnect bug
but apparently there is still an issue") shows this path is still broken. Moving
state into a Durable Object removes the whole class of problem.

### A3 🔴 All player roles are broadcast to every client — RESOLVED
**File:** `public/webrtc-transport.js:545-557, 787-797`

`broadcastState()` sends the **entire authoritative `gameState`** — including every
player's secret `role` — to every connected client. The client only *renders* a
filtered view via `getPublicGameState()`, but the raw roles are already sitting in
each player's browser memory and are trivially visible in DevTools. For a hidden-role
social-deduction game this defeats the entire point. The DO must compute and send a
**per-player filtered view** server-side, never the raw state.

---

## Correctness bugs

### B1 🟠 Heartbeat monitor interval leak — RESOLVED
**File:** `public/webrtc-transport.js:168-172, 664-684`

`startHeartbeatMonitoring()` calls `setInterval(...)` with no guard and is invoked
from `dataChannel.onopen` on **every** (re)connection. Each reconnect adds another
1-second interval that is never cleared, so after N reconnects there are N concurrent
monitors all firing `checkHeartbeatTimeout()`. Unlike `startHeartbeat()` (host side),
it does not clear a previous handle.

### B2 🟠 Multiple concurrent reconnect loops — RESOLVED
**File:** `public/webrtc-transport.js:686-696, 829-857, 154-165`

A disconnect can trigger reconnection from two independent sources at once:
`dataChannel.onclose` → `playerAttemptReconnect()`, and the heartbeat timeout →
`playerAttemptReconnect()`. Nothing guards against a reconnect already being in
flight, so two (or more) reconnect chains can run in parallel, each posting fresh
offers. On failure the retry is `setTimeout(..., 0)` (line 855) — effectively a
busy retry with no backoff on that path.

### B3 🟡 4-char game codes with no collision check — RESOLVED
**Files:** `src/worker-webrtc.js:10-17, 75-97`

`generateGameCode()` produces a 4-character code from `Math.random()` and
`/api/create` writes it to KV **without checking whether that key already exists**.
Two concurrent games can collide and clobber each other. (Note `game-logic.js`
`generateCode()` defaults to 6 chars — the two code paths disagree on length.)

### B4 🟡 Anyone can hijack the host by name — RESOLVED
**File:** `src/worker-webrtc.js:120-157`

`/api/rejoin-by-name` returns the host's `playerId` to **anyone** who submits the
game code plus a name matching `hostName` (case-insensitive). There is no secret /
token. A player who knows the host's display name can claim host authority. Likewise
`/api/signal/player` has no auth and lets anyone inject pending players. Low real-world
stakes for a party game, but worth noting; the DO design should issue a per-session
token.

> **Update (2026-07-14):** the token requirement was *intentionally relaxed* after
> deploy. Game **code + name** now reclaims a seat from any device, even mid-game,
> so a dead battery / wiped storage can't lock a player out of their own game. This
> knowingly re-accepts the "impersonate by name" risk — acceptable in an in-person
> social game where you already trust the other players. Token is still the
> same-browser fast path.

### B9 🟠 Leaving a game crashed on a late socket message — RESOLVED
**File:** `public/index.html` (`leaveGame`, `handleStateUpdate`)

Found while adding the "Leave game" button. `leaveGame` set the global `transport`
to `null`, but a `state` message already in flight from the old socket still fired
`handleStateUpdate`, which dereferenced `transport` → `TypeError: ... reading
'getPublicState'`. Fixed by detaching the transport's callbacks *before* destroying
it (so a game you left can't drive the UI) plus a null guard in `handleStateUpdate`.
Part of the leave/`?join=`-precedence change; covered by `leave-test.mjs`.

### B8 🔴 Refresh dropped you from the game; rejoin lost your identity — RESOLVED
**File:** `public/index.html` (session storage, `handleStateUpdate`, load handler)

Reported in `found_problems.txt`. Refreshing returned you to the home screen, and
the manual "Rejoin" put you back but with no "You" badge and no ability to act; a
host who refreshed was no longer host. Three causes:
1. The rejoin **session** was in `localStorage` (shared across tabs), so tabs
   clobbered each other's session and "Rejoin" used whichever was saved last.
   Moved to per-tab `sessionStorage` (survives refresh, isn't shared).
2. **No auto-reconnect** on load — moved to reconnecting this tab on page load.
3. The "You" badge / action gating used a global `playerId` assigned *after* the
   first render, so it stayed unset on reconnect. `handleStateUpdate` now takes
   `playerId`/`gameCode` from the server's per-connection `state.myId`/`state.code`.

Verified with a jsdom test that loads the real page against `wrangler dev` and
simulates refreshes by carrying a tab's storage across page loads (host + player
"You" badges, auto-reconnect to lobby, host stays host, no duplicate players).

### B7 🔴 Second tab in the same browser couldn't join — RESOLVED
**File:** `public/ws-transport.js` (identity persistence)

Reported after deploy: creating a game then joining from a second tab (or a second
incognito tab) didn't add the second player. Tabs in one browser share
`localStorage`, and the transport saved each player's reconnect token under a key
of the **game code only**. So the second tab's `rejoinGame()` found the first
player's token and silently reconnected *as that player* instead of joining fresh —
the new name never reached the server. Fixed by keying identity on **code + name**
(`_identityKey(code, name)`). Verified with a jsdom test that runs three transports
against `wrangler dev` in one shared `localStorage` (three distinct players; nobody
hijacks the host; reconnect still maps back to the same id).

### B6 🔴 Game-over screen never showed (`stopPolling` crash) — RESOLVED
**File:** `public/index.html` (`updateUI`, `game_over` case)

Found during the post-migration cleanup pass, not the original audit. The
`game_over` branch called `stopPolling()` — a function from the deleted KV-polling
transport that no longer exists. The `ReferenceError` aborted `updateUI()` before
`showGameOver()` ran, so **no player ever saw the end-of-game results screen**.
Removed the call; verified with a jsdom test that drives the client to `game_over`.

### B5 ⚪ Misleading heartbeat log — RESOLVED
**File:** `public/webrtc-transport.js:784-785`

`this.lastHeartbeatReceived = Date.now()` is set, then the very next line logs
`elapsed: ${Date.now() - this.lastHeartbeatReceived}ms`, which is always ~0. Cosmetic,
but the log is useless as written.

---

## Cruft / consistency

### C1 🟡 Docs describe files that don't exist — RESOLVED
**Files:** `README.md`, `AGENTS.md`, `package.json`

Both docs and `package.json` `main` reference `src/worker.js` (KV mode) and
`dev-server.js`, **neither of which exists** in the repo — only `src/worker-webrtc.js`
remains. The README's "two deployment modes," the `/api/state`, `/api/knowledge`,
`/api/start`, ... endpoint table, and the "Running Locally: `node dev-server.js`"
instructions are all stale. Update docs after the DO migration.

### C2 🟡 `game-logic.js` mixes CommonJS and ESM — RESOLVED
**File:** `src/game-logic.js:582-622`

The file has both a `module.exports = {...}` block **and** a top-level ESM
`export {...}`. In a Workers ES module the CommonJS branch is dead; in Node
(the now-missing dev server) the `export` keyword would throw. Pick one module system.
`public/game-logic-client.js` is a near-verbatim copy that instead assigns to
`window.GameLogic` — three copies of the same rules to keep in sync.

### C3 ⚪ Dead / broken QR helper — RESOLVED
**File:** `public/index.html:1313-1323`

`generateQRCode()` calls `QRCode.toCanvas(...)`, which is the API of the `qrcode`
(soldair) npm package. The page actually loads **davidshimjs/qrcodejs**, whose API is
`new QRCode(el, opts)`. `generateQRCode()` would throw if called — but it is never
called (the working call site at line 1479 uses the correct `new QRCode(...)`), so
it's just dead, misleading code.

### C4 ⚪ Stale `compatibility_date` — RESOLVED
**File:** `wrangler.toml:12`

`compatibility_date = "2024-01-01"`. Bump when reconfiguring for Durable Objects.

---

## Second audit (2026-07-16) — deeper pass over the DO-era code

All items were verified against the source (not speculative). **D1–D3 were fixed
on 2026-07-16** (connection-resilience cluster); D4–D12 remain open pending
discussion.

### D1 🟠 No keepalive → silently dead sockets leave a stale UI — RESOLVED
**Files:** `src/worker.js`, `public/ws-transport.js` (no ping/pong anywhere)

There is no heartbeat in either direction and no `visibilitychange` handling. A
phone that sleeps, switches Wi-Fi→cellular, or sits idle through a long table
discussion can lose its socket **without a close event ever firing**. The client
then shows a frozen game and taps do nothing (see D6) until the user refreshes.
**Fix (applied):** DO answers `'ping'`→`'pong'` via `setWebSocketAutoResponse`
(no hibernation wake); client pings every 25s, counts *any* message as liveness,
and presumes the socket dead after 60s of silence → teardown + reconnect. On
`visibilitychange` the client reconnects immediately if the socket isn't OPEN, or
verifies an "open" socket with a 4s ping probe. Bonus: the heartbeat tick also
rescues a socket stuck in CLOSING whose close event never fires.

### D2 🟠 Stale-socket `onclose` race clobbers the new connection — RESOLVED
**File:** `public/ws-transport.js:187-191, 237-250`

`ws.onclose → _handleClose()` operates on `this.ws` unconditionally. Sequence:
connect attempt times out (15s) → `ws.close()` → retry creates a NEW socket and
assigns `this.ws` → the OLD socket's `onclose` finally fires → `_handleClose`
sets `this.ws = null` (clobbering the live socket), rejects the *new* attempt's
pending promise, and can spawn a second parallel reconnect loop.
**Fix (applied):** every socket handler bails early when `this.ws !== ws`;
`_connect` tears down (detaches + closes) any socket it replaces; the connect
timeout also detaches the abandoned socket before rejecting.

### D3 🟠 Auto-reconnect hello omits `name` → permanent reconnect loop — RESOLVED
**File:** `public/ws-transport.js:266`

`_scheduleReconnect` reconnects with `{ playerId, token }` only. If the token was
rotated (the seat was reclaimed from another device — aec7dd6's feature), the
server sees an invalid token and **no name**, answers "Unknown player", and closes.
The client retries forever with the same stale credentials.
**Fix (applied):** the reconnect hello now carries `name` alongside
`playerId`/`token`; the server still prefers the token fast-path when valid, and
falls back to a name reclaim (fresh token) when it isn't.

Verified (all three) by `heartbeat-test.mjs` against `wrangler dev`: raw
ping→pong; a silently-dead socket (neutered send) detected and replaced in ~2s;
reconnect succeeds after a token rotation with the same seat and a fresh token;
roster coherent afterwards. Full regression suite (8 suites, 100+ assertions)
green.

### D4 🟡 Reclaiming a seat doesn't disconnect the previous device — WONTFIX
**File:** `src/worker.js:158-168` (`handleHello` reclaim branch)

The old device's already-open socket keeps its attachment and can still act on
the seat — two devices can drive one player simultaneously.

> **Decision (2026-07-16, by the owner):** intentional. Connectivity is the
> priority, not security — if a player wants to use two devices at once, let
> them. Do not add socket-kicking on reclaim; do not re-flag this in future
> audits. (The in-code comment about "the new device becomes the live one"
> should be read as: the new device holds the current token for future
> reconnects, nothing more.)

### D5 🟡 Player names are not validated server-side — RESOLVED
**File:** `src/worker.js` (`handleHello`), `src/game-logic.js` (`join`)

`msg.name` is used raw: no trim, no length cap. `" Bob"` and `"Bob"` are distinct
players, and a whitespace-padded name breaks later reclaim-by-name matching
(`toLowerCase()` compare, no trim). A multi-kilobyte name is accepted, persisted,
and rendered (escaped, but layout-breaking). `/api/create` trims; hello doesn't —
inconsistent.
**Fix (applied):** `normalizeName()` in `game-logic.js` — NFC unicode
normalization (composed vs decomposed é across iOS/Android keyboards), strip
zero-width chars, trim + collapse whitespace, cap at 20 — used everywhere names
are stored or compared (`join`, hello reclaim matching, `/api/create`). This is
a *connectivity* fix at heart: "the same name gets you back into your game" is
now true across devices and keyboards. Verified by `name-test.mjs` (decomposed
and composed José map to one seat; zero-width stripped; whitespace-only
rejected; 5000-char name capped).

### D6 🟡 Actions sent while disconnected are silently dropped — RESOLVED
**File:** `public/ws-transport.js:276-282` (`_send`)

If the socket isn't OPEN, `_send` just logs to the console. A player who taps
Vote/Success during a blip gets no feedback, nothing is queued, and no reconnect
is triggered — combined with D1 this looks like "the game ate my vote."
**Fix (applied, option 1 — no queuing by owner decision):** when `_send` can't
deliver (socket not OPEN, or `send` throws), the transport emits
`disconnected-from-host` (shows the reconnecting banner) and immediately runs
the same liveness check as the visibility handler, so recovery starts the
moment the tap fails and a retry works seconds later. Actions are deliberately
**not** queued — no surprise deferred moves (especially assassination).
Verified by `send-fail-test.mjs`: tap on a silently-dead socket → banner +
reconnect → retried action reaches the server.

### D7 🟡 Disconnected players are invisible in the UI — RESOLVED
**File:** `public/index.html` (`updateLobby`, `renderQuest`)

The server tracks and broadcasts `connected` per player, but no screen renders it.
Mid-game the host can't tell that "waiting for the team" really means "Dave's
phone died." The old WebRTC UI had per-player notices; the WS UI lost them.
**Fix (applied, visible to everyone by owner decision):** disconnected players
are grayed out with an "Away" badge in the lobby, the vote checklist, and the
quest progress list; when a phase is blocked on unreachable players a
"Waiting on X (disconnected)" line names them (leader in team selection, host
on the continue screens, pending voters/questers). Deliberately **omitted** in
the assassination phase — naming a disconnected Saul would reveal who Saul is.
Display only: no auto-skip, no timers, no acting on behalf of the disconnected.
Verified by `away-test.mjs` (badge appears/clears across disconnect/reconnect
in lobby and team vote; blocker line names Dave; game proceeds after he
returns).

### D8 🟡 Stale team selection leaks across quests 4→5 and rejected votes — RESOLVED
**File:** `public/index.html` (`renderTeamSelection`, `teamSelectionState`)

Selection reset was keyed on **quest size**, but `QUEST_SIZES = [3,4,5,6,6]` —
quests 4 and 5 are both 6, so the leader of quest 5 started with quest 4's picks
pre-selected. Worse, nothing reset the state across games, so a new game in the
same tab could carry **ghost player ids** from the old one ("Invalid team
member" on propose, with no visible cause). Same for a leftover assassination
target ("Target not found").
**Fix (applied — simpler than first planned):** the selection state carries a
key of the game + quest it belongs to (`code:currentQuest`; assassination keyed
by `code`); any mismatch gets a fresh set. Self-contained — no `exitToHome`
cleanup needed, since the tag check covers every path. The good property
(selection surviving mid-pick re-renders within one quest) is preserved.
Verified by `selection-test.mjs`: two games back-to-back in one tab — game B's
selector starts empty (0/3, propose disabled) — and in-quest selections survive
disconnect/reconnect broadcasts.

### D9 🟡 A transient failure during auto-rejoin permanently drops the session — RESOLVED
**File:** `public/index.html` (`rejoinGame` catch block)

On page load, `rejoinGame(true)`'s catch called `clearSession()` for *any* error —
including a network blip or a slow server. The tab then forgot the game entirely
(user had to re-enter code+name via Join).
**Fix (applied, Gmail-style per owner):** failures are classified. Definitive
rejections (game not found / already started / full / unknown player) clear the
session and stop. Anything transient keeps the session and the transport retries
**forever** with backoff (1→16s cap, jittered, interruptible); the reconnecting
banner gains a **"Retry now"** button that skips the current wait. Fatal errors
hit mid-loop emit `reconnect-failed` so the UI cleans up (e.g. game expires while
retrying). Bonus: leaving a game now cancels any pending retry (previously a
zombie timer could reconnect a destroyed transport) and the banner is cleared on
`exitToHome`. Verified by `rejoin-retry-test.mjs` with a killable TCP proxy:
session survives an unreachable server across multiple backoff cycles, Retry-now
reconnects promptly once the server returns, and a dead game code clears the
session without looping.

### D10 ⚪ `GAME_EXPIRY_SECONDS` env var is dead — RESOLVED
**Files:** `wrangler.toml:14`, `src/worker.js:20`

The worker hardcoded `GAME_EXPIRY_MS = 2h`; the configured var was never read.
**Fix (applied):** the DO reads `env.GAME_EXPIRY_SECONDS` in its constructor
(falling back to 24h if missing/invalid) and the var is set to **86400 (24h)**
per owner decision — a long table-talk lull can no longer expire a live game.

### D11 ⚪ Dead code in the UI — RESOLVED
**File:** `public/index.html`

`playAttentionSound()` is defined but never called (README still advertises
"Sound alerts when it's your turn"); `lastVotes` is declared and never used; a
failed join/create leaves the orphaned transport instance behind (re-`initTransport`
just abandons it).
**Fix (applied — sound implemented per owner):** `maybePlayAttentionSound()`
beeps once when it becomes *your* turn (you drew leader, a vote opened, you're
on the quest, you're Saul choosing, host's continue prompts), keyed on the
exact decision point so re-broadcasts never re-beep. Shared AudioContext with
`resume()` for autoplay policies. `lastVotes` deleted; `initTransport` now
destroys any previous instance so failed joins can't leak timers/listeners.
Verified by `sound-test.mjs` (stubbed AudioContext: silent lobby, one beep per
decision, no re-beep on a player drop/reclaim broadcast, one shared context).

### D12 ⚪ Docs drift — RESOLVED
**Files:** `README.md`, `src/game-logic.js`

README's WebSocket action list omits `leave`/`kick`; the `version` field in the
game state is vestigial (it existed for WebRTC host-recovery, which is gone).
**Fix (applied):** README's action list now includes `leave`/`kick`, the
`removed` server message, and the ping/pong keepalive. The vestigial `version`
field was deleted from the game state (`_incrementVersion` → `_touch`, which
only bumps `updatedAt`) — it existed for WebRTC host-recovery, which is gone.

---

## Resolution summary (2026-07-13, Durable Object migration)

All issues above were addressed by replacing the WebRTC P2P transport with a
server-authoritative Durable Object. See `DURABLE-OBJECTS-MIGRATION.md`.

| ID | How it was resolved |
|----|---------------------|
| A1 | WebRTC removed entirely; players now use a plain WebSocket to Cloudflare — no NAT traversal, works across any network. |
| A2 | Authoritative state lives in the `GameRoom` DO, not the host's browser. Host can refresh/drop and the game continues; state-recovery code deleted. |
| A3 | The DO sends each socket only `getPublicGameState`/`getPlayerKnowledge` for *that* player. Raw roles never leave the server (verified by smoke test — other players' `role` is `undefined` pre-game-over). |
| B1, B2, B5 | The buggy `webrtc-transport.js` was deleted. The new `ws-transport.js` uses a single guarded reconnect loop (`_reconnecting` flag) with real backoff and no per-connect interval leak. |
| B6 | Removed the dead `stopPolling()` call in `updateUI`'s `game_over` branch; the results screen renders again (verified with a jsdom DOM test). |
| B3 | Worker generates a code and the DO refuses a code it already holds, so the Worker retries — codes are collision-free. |
| B4 | Reconnection requires `playerId + token` (random per player, held in the DO, never broadcast). Knowing a display name no longer grants a seat or host rights. |
| C1 | `README.md`, `AGENTS.md`, `package.json` updated to the WebSocket/DO architecture. |
| C2 | `src/game-logic.js` is now pure ESM (dead CommonJS block removed); the duplicate client copy `game-logic-client.js` was deleted (client no longer runs game logic). |
| C3 | Dead `generateQRCode()` helper removed with the transport rewrite pass (the working `new QRCode(...)` call site remains). |
| C4 | `compatibility_date` bumped to `2025-01-01`. |

**Verification:** a 24-assertion end-to-end WebSocket test (create → 6 players join →
role-hiding → host guards → propose/vote/quest → reconnect-with-token → bad-token &
unknown-game rejection) passes against `wrangler dev`.

**Remaining:** deploy to the user's Cloudflare account and play-test with real phones.

---

## D14 🟡 Stale team selector survived into the next game — RESOLVED (2026-07-25)
**File:** `public/index.html` (`renderTeamSelection`)

Caught by `selection-test` immediately after D13 — another "flaky" failure that
was a real bug. This is **D8 fixed only halfway**: D8 reset the selection *state*
when the game or quest changed, but the early-return that preserves an
in-progress pick across re-renders keyed on *DOM existence alone*:

```js
if (document.getElementById('team-selector')) return;  // "someone already rendered one"
```

So a selector left over from a previous game in the same tab was kept and never
re-rendered: it still showed that game's highlighted players and its old
"Propose Team (2/3)" label, while `teamSelectionState` had correctly been reset
to empty — the display contradicting the actual state.

**Repro:** be leader, tap some players, press Leave, start another game, become
leader again → the previous game's picks are still highlighted.

**Why it looked flaky:** the test retries game creation until the host draws
leader, and every *non*-leader attempt renders the other branch, which wipes
`#team-selector`. It only fails when the host draws leader on the first attempt
(~1 in 6) with no intervening render to clear the stale DOM.

**Fix:** tag the selector with the selection key (`data-key="code:quest"`) and
only keep it when that key matches the current game+quest. Verified by running
`selection-test` repeatedly until the attempt-1 path was hit — fails before, passes
after.

---

## D13 🔴 Reconnect loop from stale heartbeat timestamp — RESOLVED (2026-07-25)
**File:** `public/ws-transport.js` (`_connect` / `_startHeartbeat` / `_heartbeatTick`)

Found by finally investigating a "flaky" test instead of re-running it. The
`heartbeat-test` and `smoke` suites had been failing intermittently under full-suite
load and were twice dismissed as timing noise. They were not.

`_startHeartbeat()` returns early when the timer is already running — so on a
**reconnect** it never refreshed `_lastPong`, and the new socket inherited the
*dead* connection's timestamp. `_heartbeatTick()` then measured a brand-new socket
against that ancient value, declared it dead, and tore it down — in the failing log,
1ms after the socket opened. That reconnects, inherits the same stale timestamp, and
loops. The only thing normally hiding it is `onmessage` refreshing `_lastPong` when
the first server message lands: a race the test lost roughly 1 run in 5.

**Production impact (worse than the test):** with the real 60s timeout, a phone that
sleeps for minutes wakes with a `_lastPong` far past the threshold. If a tick fires
in the window between the new socket opening and its first message arriving, it kills
a perfectly good connection and loops with growing backoff — exactly the
wake-from-sleep scenario the D1 heartbeat was built to fix.

**Fix:** start the liveness clock when the socket is created in `_connect()`, so
every connection attempt gets a fresh grace period.

**Regression test:** `heartbeat-test` now watches the replacement socket across
several heartbeat intervals (`survives repeated heartbeat ticks` + `no extra
disconnects after recovery`) rather than sampling once, which could land in an open
moment and pass by luck. Verified to fail with the fix reverted and pass with it.

**Lesson recorded:** the flake *was* the bug. See the testing conventions in
`tests/README.md`.

---

## Gameplay feedback (2026-07-25)

Reported after an in-person session: a quest passed and nobody at the table
understood why (almost certainly the 4th quest, which needs **2** Fail votes
instead of the usual 1 — easy to miss without it being spelled out anywhere).
Two fixes, both requested directly by the owner:

1. **No quest can ever require selecting the whole table.** `GameActions.start()`
   now caps each quest's team size at `players.length - 1` (only matters at the
   6-player minimum, where the standard sizes `[3,4,5,6,6]` would otherwise force
   the leader to pick literally everyone on quests 4 and 5 — those become 5).
   `propose()` and the public state use the per-game `game.questSizes`, computed
   once at start and locked in for that game.
2. **The pass/fail rule is now explained in plain text** on every screen involved
   in a quest — team selection, team vote, and the quest itself ("Quest 4 needs
   5 players — it takes 2 Fail votes to fail this quest — a single Fail will not
   fail it.") — and the result screen states exactly what happened against that
   threshold ("1 Fail vote played — 2 are needed to fail — so this quest
   succeeded.").

Verified with `tests/quest-rules-test.mjs` (17 assertions): a 6-player game's
quest sizes are `[3,4,5,5,5]`, proposing all 6 players is rejected, the rule text
renders correctly for both the 1-fail and 2-fail-required cases, and the result
explanation matches the actual vote counts. Full regression suite otherwise green
(one known-flaky, unrelated timing assertion in `smoke` reproduced 1-in-5 in
isolation and is documented in `tests/README.md`; not caused by this change).

---

## D15 🔴 Quest team sizes don't scale with player count — small games are unwinnable for Good — RESOLVED (2026-09-04)
**File:** `src/game-logic.js:30` (`QUEST_SIZES`), `:32` (`QUEST_FAIL_REQUIREMENTS`), `:408-409` (`start()`)

Reported from an in-person session: on a late quest "it was impossible to win —
the team was big enough that with two bad guys we were forced to have at least
one in the mix, and it only took one strike to fail the mission."

The reporter is right, and the problem is broader than the one quest they hit.
Quest sizes are a **single hardcoded ladder** `[3,4,5,6,6]` applied to every
game regardless of headcount, while the good/evil split *does* scale with
headcount (`TEAM_COMPOSITION`). At small tables the required team is therefore
larger than the entire good population, so evil is **forced** onto the team by
arithmetic — no play, no deduction, no leader skill can avoid it. If the quest
also fails on a single Fail vote, Good cannot win it even with perfect
information.

The D14-era cap (`Math.min(size, players.length - 1)`, added 2026-07-25) only
guarantees the team isn't the *whole table*. It does not guarantee the team can
be *all good*, which is the property that actually matters.

**The invariant that should hold:** for every quest,
`teamSize <= goodCount`, so a leader who knows everything can always field a
clean team. Real Avalon's per-player-count table satisfies this exactly, with
no slack anywhere — it is the constraint the published table was built around.
This project discarded that table for one flat ladder and broke the invariant.

**Current state (`forced evil` = `teamSize - goodCount`, clamped at 0):**

| Players | Good/Evil | Effective sizes | Broken quests |
|---------|-----------|-----------------|---------------|
| 6 | 4/2 | 3,4,5,5,5 | Q3 and Q5 (1 evil forced, 1 Fail sinks it) |
| 7 | 4/3 | 3,4,5,6,6 | **Q3, Q4 and Q5 — all three** |
| 8 | 5/3 | 3,4,5,6,6 | Q5 |
| 9–12 | — | 3,4,5,6,6 | none |

**7 players is the severe case:** Good can win at most quests 1 and 2, and needs
3 to win the game. Evil wins *every* 7-player game by arithmetic alone. Nobody
noticed because the table can't tell a rigged game from a well-played one.

**Fix (owner's direction, 2026-09-04): adopt Avalon's real rules.**

1. Quest sizes become a per-player-count table, not a flat ladder. Avalon's
   published table for 5–10; 11 and 12 (which this project supports and Avalon
   does not) extend the pattern:

   | Players | Good/Evil | Q1 | Q2 | Q3 | Q4 | Q5 |
   |---------|-----------|----|----|----|----|----|
   | 5  | 3/2 | 2 | 3 | 2 | 3 | 3 |
   | 6  | 4/2 | 2 | 3 | 4 | 3 | 4 |
   | 7  | 4/3 | 2 | 3 | 3 | 4 | 4 |
   | 8  | 5/3 | 3 | 4 | 4 | 5 | 5 |
   | 9  | 6/3 | 3 | 4 | 4 | 5 | 5 |
   | 10 | 6/4 | 3 | 4 | 4 | 5 | 5 |
   | 11 | 7/4 | 4 | 5 | 5 | 6 | 6 |
   | 12 | 8/4 | 4 | 5 | 5 | 6 | 6 |

2. **The two-Fail rule on quest 4 applies only at 7+ players** — that is the
   real Avalon rule, and it is currently applied unconditionally. At 5 and 6
   players quest 4 fails on a single Fail like every other quest. So
   `QUEST_FAIL_REQUIREMENTS` also becomes per-player-count, resolved at
   `start()` alongside the sizes.

3. **Minimum party size drops from 6 to 5** (Avalon's own minimum), so
   `TEAM_COMPOSITION` gains `5: {good: 3, evil: 2}`, `start()`'s floor check
   moves to 5, and the lobby's Start button / README text follow. A 5-player
   game is Samuel, David, one Mighty Man, Saul and Phinehas — all four special
   roles still present, no Doeg (evil < 3).

**Decision recorded (11 and 12 players):** kept, not dropped. They are already
in `TEAM_COMPOSITION` and already advertised on the lobby breakdown screen, so
removing them would take away working functionality; their rows are an
extension of the pattern, not published Avalon.

**Note:** the D14 `players.length - 1` cap becomes inert under the new table
(the largest entry, 6 at 11–12 players, is well under the headcount). It stays
as a defensive backstop, but the new invariant test is the real guard and is
strictly stronger: `teamSize <= goodCount` implies `teamSize < playerCount`.

**Regression test:** `tests/quest-winnability-test.mjs` — starts a real game at
every supported size 5–12 and asserts, per quest, that the good population is
large enough to field the whole team. It takes the sizes from the server's own
`questSizes` (never a hardcoded copy) and derives the good count from what the
players were *actually dealt* — each socket reads its own private
`knowledge.isEvil`, the only place role truth reaches a client — so a bug in
`assignRoles` is caught here too, not just a bug in the table.

Written and confirmed failing first: **94 passed, 12 failed** against the old
code, with exactly the predicted breakages (6p Q3/Q5, 7p Q3/Q4/Q5, 8p Q5, and
5-player games refusing to start). **120 passed, 0 failed** after the fix.

The suite separates two properties on purpose:
- *can be crewed by Good* (`size <= good`) — the real target, what the Avalon
  table guarantees, and what keeps a quest a test of deduction;
- *doomed* (`forced evil >= Fail threshold`) — strictly worse: Good loses no
  matter what. The "at least 3 of 5 winnable" corollary is judged on this
  honest bar, so a 6-player quest 4 isn't miscounted as lost when one forced
  evil can't meet a 2-Fail threshold.

**Verified end to end:** a real 5-player game deals Samuel / David / Mighty Man
/ Saul / Phinehas, gets sizes `[2,3,2,3,3]` with all-1 Fail thresholds, and
plays a full propose → vote → quest → result → next-quest cycle with no errors.

**Collateral (all updated; full suite 17/17 green):**
- `quest-rules-test.mjs` hardcoded the 6-player sizes `[3,4,5,5,5]` and quest
  1's size of 3 → now asserts Avalon's `[2,3,4,3,4]` and derives the team size;
  its synthetic 2-Fail state moved to the 7-player row, where that rule applies.
- `selection-test.mjs`, `away-test.mjs`, `sound-test.mjs` all hardcoded a
  3-player quest-1 team (correct under the flat ladder, wrong at 2). They now
  read the size from the server; `selection-test`'s `rawJoin` keeps the latest
  state on the socket so it can.
- `team-composition-test.mjs` gains the 5-player row.

**Lesson for future suites:** never hardcode a quest team size — it depends on
the party size now. Read `state.questSizes[state.currentQuest]`.

---

## D16 🟡 Deploying over a live game would have changed its Fail rule mid-game — RESOLVED (2026-09-04)
**File:** `src/game-logic.js` (`LEGACY_QUEST_FAIL_REQUIREMENTS`)

Caught while reviewing D15 for deployability, not by a test. Durable Object
storage **persists across deploys** and games live for `GAME_EXPIRY_SECONDS`
(24h), so a game already in progress when a deploy lands keeps playing from its
saved state.

D15 made Fail thresholds per-player-count and resolved them at `start()`. A game
started *before* that shipped has `questSizes` saved (its sizes survive) but no
`questFailRequirements` field. The fallback pointed at the new flat default,
which is the **5-6 player** table `[1,1,1,1,1]` — so an in-flight 6+ player game
that reached quest 4 after the deploy would suddenly fail on **1** Fail instead
of the **2** it began under, with the on-screen rule text changing to match.

That is precisely the "a quest resolved and nobody understood why" confusion the
2026-07-25 gameplay-feedback work existed to eliminate — reintroduced, briefly,
by the fix for it.

**Fix:** absence of `questFailRequirements` now means "started under the pre-D15
code," which used a flat `[1,1,1,2,1]` at every size. That constant is preserved
as `LEGACY_QUEST_FAIL_REQUIREMENTS` and used both by `questVote` (what the engine
enforces) and by `getPublicGameState` for any non-lobby game (what the players
are told), so the two can't disagree. Lobbies still preview the real ladder for
their current size.

**Lesson:** game state outlives a deploy. Any change to a rule that is *resolved
at `start()` and stored* needs an explicit answer for games already in flight —
the safe default is to keep serving them the rule they began under.

---

## D18 ⚪ Debug panel toggled on any `d` keypress — RESOLVED (2026-09-11)
**File:** `public/index.html` (removed)

A dev-only debug panel was toggled by a `keydown` listener on `document` with
**no focus check**, so typing a player name containing `d` — David, Dave, Deborah
— toggled it. It was `position: fixed; height: 200px; z-index: 9999` across the
bottom of the screen, i.e. directly over the Leave button and (as of the info
overlay) the "?" button. On a phone, where the name field is the very first thing
anyone touches, this is a black bar swallowing the controls for no reason.

The panel was also **dead**: nothing in the codebase ever wrote to it. The `[UI]`
and `[WS]` traces go to `console.log`. It was a leftover from the WebRTC era (cf.
D11) — an empty box with a Copy button that copied the word "DEBUG".

**Fix:** removed entirely — markup, CSS, the keydown toggle, and the copy-button
handler — rather than guarding the hotkey, since there was nothing left to show.
`tests/info-page-test.mjs` asserts the element is gone and that typing a name
containing `d` puts nothing on top of the screen.

## D17 ⚪ `kick-test` sampled a socket close with no wait — RESOLVED (2026-09-04)
**File:** `tests/kick-test.mjs`

`kick-test` failed once under full-suite load (`Carl socket closed by server`)
while passing 5/5 in isolation. Investigated rather than re-run, per the D13
lesson — and this one really was just the test.

The server sends `removed`, closes the removed player's socket, and *then*
broadcasts the new roster (`worker.js`, the `removedId` block). The test gated on
the **host's roster** reaching 1 player and then read `carl.closed`
**synchronously**. Socket close is a separate network event with no ordering
guarantee relative to the host's state message, so under load the assertion ran
before the close was delivered.

**Fix:** `await waitFor(() => carl.closed)`, same for the `removed` message
above it. Product behaviour was correct throughout — no `src/` change.

This is the failure mode `tests/README.md` already warns about, in its
sneakiest form: not a fixed `wait(200)` guess, but *no* wait at all, hidden
behind a `waitFor` on a **different** condition that looks like it implies this
one.
