# Tests

End-to-end suites that run against a real `wrangler dev` server: raw WebSockets
against the Worker + `GameRoom` Durable Object, and jsdom "browser tabs" that
load the real `public/index.html`.

```bash
npm test                # run everything (boots wrangler dev itself)
npm test -- heartbeat   # run only suites whose name contains "heartbeat"
```

If a dev server is already running on port 8799, the runner reuses it (and
leaves it running afterwards).

| Suite | Covers |
|-------|--------|
| `smoke` | Full game flow: create → join ×5 → roles hidden → propose/vote/quest → reconnect by token → bad token & unknown game rejected |
| `name-test` | Server-side name normalization (NFC unicode, zero-width chars, whitespace, length cap) |
| `reclaim-test` | Seat reclaim by code + name from a new device, mid-game, same role restored |
| `kick-test` | Lobby leave/kick server rules (host-only, lobby-only, notifications) |
| `multitab-test` | Multiple tabs in one browser = distinct players (shared localStorage) |
| `refresh-test` | Page refresh auto-reconnects; "You" badge and host status survive |
| `leave-test` | Leave button; `?join=<other game>` overrides auto-reconnect |
| `kick-ui-test` | Host's Remove buttons; kicked tab returns home with notice |
| `heartbeat-test` | ping/pong keepalive; silent-death detection; reconnect after token rotation |
| `send-fail-test` | Action on a dead socket surfaces the disconnect and triggers reconnect |
| `away-test` | "Away" badges and "Waiting on X (disconnected)" lines |
| `sound-test` | Turn-alert beep: once per decision point, never on re-broadcasts |
| `rejoin-retry-test` | Gmail-style endless rejoin retry via a killable TCP proxy; Retry-now button; fatal errors clear the session |
| `quest-rules-test` | Quest team size is always < player count (never forces selecting everyone); pass/fail rules are explained in text at every phase, including the "2 fails needed" quest that caused real-table confusion |
| `quest-winnability-test` | Every quest at every party size (5-12) can be crewed entirely by Good — the size table must scale with the good/evil split, or small games are lost to arithmetic before they're played |
| `team-composition-test` | Lobby's "how many bad guys?" role-breakdown table lists every supported player count with the correct good/evil split and Doeg note, and highlights the row matching the current lobby size as players join |
| `pwa-test` | Installability: the manifest is valid and every icon/screenshot it names really 200s, index.html links the manifest + apple-touch-icon and registers the service worker, nothing is loaded from a CDN, and the install card starts hidden on the home screen. Then it runs the real `service-worker.js` in a `ServiceWorkerGlobalScope` shim to prove the strategy: `/api/` is never intercepted (online or off), the client shell is network-first so it can't drift from the DO's protocol, fonts/icons are cache-first, `/?join=CODE` still resolves to the cached shell offline, and activate evicts only its own old caches |
| `info-page-test` | The always-available "?" character info overlay: reachable from every screen including home, opens/closes (✕, Escape, backdrop), answers the who-knows-what questions (Samuel↛Saul, Doeg alone and invisible to his own team, David's ambiguous pair), reflects live game state, and is byte-identical for two different players so it can't leak a role |
| `endgame-reveal-test` | The final screen reports the assassination: who Saul named, whether he found Samuel, and the same dagger mark on that player's row in the roles list — so nobody has to ask Saul afterward. Also that a game evil wins on quests shows no strike at all |
| `quest-history-test` | Tapping a quest marker opens its history: leader, team, every approve/reject ballot by name, the anonymous pass/fail tally, and earlier rejected proposals folded underneath. The current quest opens once a team has been voted down and updates live; a vote in progress never appears; every player gets the identical history |
| `fail-button-test` | Every quest member sees both Success and Fail, and the buttons are byte-identical for good and evil, so a glance at a phone can't reveal a role. Evil's Fail submits with no extra tap; a good player's Fail opens a private popup (closes via Back / Escape, or plays Success from it) and submits nothing |
| `selection-test` | Team selection can't leak across games/quests; survives re-renders (replays games until the host draws leader, so it's the slowest) |

Conventions: each suite prints `✓`/`✗` per assertion and a final
`RESULT: N passed, M failed`, and exits nonzero on failure.

**Never sleep a fixed guess before asserting.** State arrives asynchronously
(client → DO → broadcast → client), so `await wait(200)` is plenty on an idle
machine and not nearly enough when the whole suite is hammering one dev server.
Use `waitFor()` from `helpers.mjs` instead — it polls, so it's fast when the
system is fast and patient when it isn't:

```js
check('phase = team_vote', await waitFor(() => host.state.phase === 'team_vote'));
```

Two rules when writing one:

- **Make the predicate specific to what you're waiting for.** A predicate that
  is already true of the *current* screen (e.g. rule text that appears on every
  phase) matches instantly and races ahead of the transition. Gate on the
  server's phase, or on a marker unique to the target screen.
- **Keep fixed waits for *negative* assertions** ("no error arrived", "the beep
  count did not increase", "the socket stayed up"). Polling can't prove absence;
  there you genuinely want to let time pass and then look.

A failure here means something is actually broken. Don't rerun until it's green
— that is how a real bug once hid behind a "known flaky" label for days (see the
D1 heartbeat regression in `harness/ISSUES.md`).
