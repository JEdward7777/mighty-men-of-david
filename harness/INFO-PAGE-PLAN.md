# Plan: always-available Character Info page

**Status:** PLANNED (2026-09-11)

## The problem

From the table: *"it is easy to get confused about who is good and bad and what
different people know."* There are seven roles, four of them with asymmetric
knowledge, and the rules about **who sees whom** are the whole game. Today a
player can only see:

- their **own** role and their own `sees` list, via hold-to-reveal on the game
  screen (`setupRoleReveal()`, index.html) — one line of text, about them only;
- the lobby's **"How many bad guys?"** table (`renderTeamComposition()`) — good/evil
  counts per party size, lobby screen only;
- the per-phase **quest rule** line (`questRuleMessage()`) — team size / fail count.

Nowhere does the app answer "what is Doeg again?", "does Samuel see Saul?", or
"can the evil team see each other?". That knowledge lives in `README.md`, which
nobody at the table is reading on their phone mid-game.

## Verified: not already implemented

Checked before planning:

- `grep -i "info\|help\|rules\|modal\|overlay\|character\|cheat\|reference" public/index.html`
  → only `.message.info` styling, `#rejoin-info`, and the two features above.
- Screens are exactly four: `#screen-home`, `#screen-lobby`, `#screen-game`,
  `#screen-gameover`. No overlay/dialog layer of any kind exists.
- No role reference table in the client beyond `ROLE_NAMES` / `ROLE_DESCRIPTIONS`
  (index.html ~line 1201), which are *second-person* blurbs for your own reveal
  ("You know the servants of evil…") — not usable as a third-person reference.

## Design

A **"?" button fixed on screen at all times**, opening a **full-screen scrollable
overlay** with the complete character reference. Not a fifth screen — an overlay,
so it can be opened from any screen and from any phase without disturbing game
state, and closing returns to exactly what you were doing.

### Entry point

- Round **`?`** button, fixed bottom-**left** (bottom-right is taken by
  `#game-code-display` / Leave), `z-index` above content but below the
  reconnect banner (1000) and debug panel (9999).
- Visible on **every** screen including home — unlike `#game-code-display`,
  which `showScreen()` hides on home. A player deciding whether to join should
  be able to read the rules.

### The overlay

The overlay id must **not** start with `screen-`: `showScreen()` does
`querySelectorAll('[id^="screen-"]')` and hides everything it matches, which
would slam the overlay shut on the next state broadcast. Use `#info-overlay`.

Sections, in this order (most-confusing-first):

1. **Goal** — Good wins 3 quests; Evil fails 3 quests **or** Saul names Samuel
   at the very end even after Good wins 3.
2. **Who knows what** — a compact matrix, the heart of the page. Rows = roles,
   columns = "sees", "is seen by", "in play when".
3. **Characters** — one card per role, grouped Good (green) / Evil (red), each with:
   name, side, one-line identity, **knows**, **is seen by**, **in play when**.
4. **How a quest works** — propose → approve/reject (5 rejects = Evil wins the
   quest) → team plays Pass/Fail.
5. **Quest sizes & fail rule** — the per-player-count table, and the "quest 4
   needs 2 Fails at 7+ players" exception.
6. **Good/Evil split by player count** — same data as the lobby table.

### Content (single source of truth)

One `ROLE_INFO` array in index.html, third-person, derived from
`src/game-logic.js::getPlayerKnowledge()`. Facts it must state, each traced to code:

| Role | Knows | Is seen by | In play when |
|---|---|---|---|
| Samuel (Good) | every Evil player **except Saul** — so Doeg *is* visible to Samuel | David, as "Samuel or Phinehas" | always |
| David (Good) | two players, one of whom is Samuel, the other Phinehas — can't tell which | nobody | always |
| Mighty Man (Good) | nothing | nobody | fills remaining Good seats |
| Saul (Evil) | his Evil allies except Doeg; **hidden from Samuel**; picks the assassination target | his Evil allies except Doeg | always |
| Phinehas (Evil) | his Evil allies except Doeg | Samuel (as Evil), David (as "Samuel or Phinehas"), Evil allies | always |
| Doeg (Evil) | **nothing — works alone** | Samuel only (as Evil). Not even his own team sees him | 7+ players (evil ≥ 3) |
| Sheep of Saul (Evil) | his Evil allies except Doeg | Samuel (as Evil), Evil allies | 10+ players (evil ≥ 4) |

The "in play when" column is new information that exists nowhere in the UI today
and is derivable only by reading `assignRoles()`: Saul/Phinehas/Samuel/David are
always dealt; Doeg only once `evil > 2`; Sheep only after that.

Dynamic data (quest sizes, good/evil split) comes from `gameState`
(`state.questSizes`, `state.teamComposition`) when a game exists, and from a
static fallback on the home screen where there is no state yet. **Do not**
hard-code a second copy of the composition table client-side — same rule
`renderTeamComposition()` already follows.

### Safety

The page is **static reference only**. It renders nothing from
`playerKnowledge` and nothing player-specific — no secret can leak through it,
and it's identical for every player. Anyone glancing at a neighbour's phone
learns nothing. This is the one hard constraint.

## Implementation steps

1. `public/index.html` — CSS: `#info-fab`, `#info-overlay`, role-card, and
   matrix styles, reusing the existing `--good` / `--evil` / `--gold` tokens and
   the parchment look. Mobile-first: matrix scrolls horizontally inside its own
   container rather than forcing the body wide.
2. `public/index.html` — markup: `#info-fab` button + `#info-overlay` shell
   (header with title and ✕, `#info-body`), placed as a sibling of `.container`
   next to `#game-code-display` so no screen owns it.
3. `public/index.html` — `ROLE_INFO` table + `renderInfoPage()`,
   `openInfo()` / `closeInfo()`. Open/close wired in `DOMContentLoaded`:
   click the FAB, click ✕, click the backdrop, press **Escape**.
   `renderInfoPage()` runs on open (so it picks up current `gameState`), not once
   at load.
4. Guard: the existing `keydown` handler at the top of `<body>` toggles the debug
   panel on `d` — make sure Escape handling doesn't collide, and that typing a
   name in an input never triggers the FAB.
5. `tests/info-page-test.mjs` — new jsdom suite, same shape as
   `team-composition-test.mjs`:
   - FAB exists and is visible on the **home** screen (before any game);
   - overlay starts hidden; clicking the FAB shows it; ✕ and Escape hide it;
   - all seven role names and both side labels render;
   - the specific confusions are answered in text: Samuel↛Saul, Doeg knows
     nobody / is invisible to his own team, David's pair is ambiguous;
   - after joining a lobby the overlay is still reachable and the quest/
     composition sections reflect the live `gameState`;
   - **negative**: the overlay's HTML contains no other player's role — assert it
     is byte-identical for two different players in a started game.
   Use `waitFor()` from `helpers.mjs`; no fixed sleeps before positive assertions.
6. Register the suite in `tests/run-all.mjs` (jsdom group, before `selection-test`)
   and add its row to `tests/README.md`.
7. `README.md` + `AGENTS.md`: mention the info overlay so the docs don't drift
   (harness/ISSUES.md C1/D12 were both docs-drift issues).
8. Verify in **real Chrome** via CDP (`/usr/bin/google-chrome` +
   `--remote-debugging-port`, driven by the `ws` dep already in the project):
   screenshot the FAB on home, the overlay's sections at phone width (390×844),
   and the overlay open over a live game screen.
9. `npm test` — full suite must be green (it is deterministic; a failure is a
   real failure, see `harness/RUNNING-TESTS.md`).

## Out of scope

- No server/`src` changes. This is a pure client reference page — the DO already
  sends everything needed.
- No per-player hints ("you should suspect X"). Reference only.
- Not replacing hold-to-reveal; that stays as the private, personal view.

## Risks

- **`showScreen()` id collision** — mitigated by not naming it `screen-*` (step 3).
- **Overlay over the reconnect banner** — the banner is `z-index: 1000` and is
  important; the overlay sits *below* it so a disconnect is never hidden.
- **Scroll lock** — opening the overlay on a phone must not let the page behind
  scroll; set `body { overflow: hidden }` while open and restore on close.

---

## As built (2026-09-11)

Implemented as planned, with three deviations worth recording:

1. **No static fallback for the two data tables.** The plan floated hard-coding a
   fallback for the home screen, where no `gameState` exists. Didn't: the
   composition table is server-owned (`state.teamComposition`) and the quest
   ladder is per-game, and duplicating either client-side is exactly what
   `renderTeamComposition()`'s comment warns against. Before a game, those two
   sections say where the numbers will appear instead of inventing them.
2. **The knowledge matrix has three columns, not four.** "In play when" didn't
   fit a 390px phone without horizontal scrolling, and Chrome confirmed the 4th
   column sat off-screen with no scroll affordance — a column nobody scrolls to
   is a column nobody reads. It lives on the role cards, which have room.
3. **The overlay resets to the top on open.** Caught in Chrome: it otherwise kept
   its scroll offset, so the second visit opened mid-page.

Verified: `npm test` 18/18 suites green (`info-page-test`, 49 assertions), and
photographed in real Chrome at 390×844 across home, lobby, and a live quest.
