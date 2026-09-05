// Every quest must be winnable by Good.
//
// Reported from a real session: on a late quest the required team was bigger
// than the entire good population, so at least one evil player was FORCED onto
// it by arithmetic, and one Fail vote sank the mission. No amount of deduction
// or leader skill can beat that — the game was decided by the size table, not
// by play.
//
// The invariant this suite guards, for every supported party size and every
// quest in it:
//
//     teamSize <= goodCount
//
// i.e. a leader with perfect information can always field an all-good team.
// (Real Avalon's per-player-count table satisfies this exactly, with no slack.
// It is the constraint that table was built around — see harness/ISSUES.md D15.)
//
// Nothing here trusts a hardcoded copy of the size table: the sizes come from
// the server's own `questSizes` for a really-started game, and the good count
// is derived from what the players were ACTUALLY dealt — each socket reads its
// own private `knowledge.isEvil`, which is the only place role truth is
// visible to a client. So a bug in `assignRoles` is caught here too, not just
// a bug in the table.
import WebSocket from 'ws';
import { waitFor } from './helpers.mjs';

const BASE = 'http://localhost:8799';

// Supported party sizes. 5 is Avalon's own minimum; 11-12 are this project's
// extension beyond Avalon's published 5-10.
const SIZES = [5, 6, 7, 8, 9, 10, 11, 12];
const NAMES = ['Bob', 'Carl', 'Dave', 'Erin', 'Fran', 'Gus', 'Hana', 'Ivan', 'Jo', 'Kit', 'Lena'];

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c) => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ FAIL:', n)); };

function connect(code, hello) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:8799/api/ws?code=${code}`);
    const p = { ws, state: null, knowledge: null, identity: null, errors: [] };
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', ...hello })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'identity') p.identity = m;
      if (m.type === 'state') {
        p.state = m.state;
        p.knowledge = m.knowledge;
        if (!p._ready) { p._ready = true; resolve(p); }
      }
      if (m.type === 'error') { p.errors.push(m.message); if (!p._ready) reject(new Error(m.message)); }
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('timeout ' + JSON.stringify(hello))), 8000);
  });
}
const act = (p, action, data = {}) => p.ws.send(JSON.stringify({ type: 'action', action, data }));

// Boot a real game of exactly `n` players and start it.
async function startGame(n) {
  const created = await (await fetch(`${BASE}/api/create`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Alice' })
  })).json();
  const code = created.gameCode;
  const host = await connect(code, { playerId: created.playerId, token: created.token });
  const players = [host];
  for (const name of NAMES.slice(0, n - 1)) {
    players.push(await connect(code, { name }));
    await wait(30);
  }
  await waitFor(() => host.state.playerCount === n);
  host.errors = [];
  act(host, 'start');
  const started = await waitFor(() => host.state.phase === 'team_selection');
  return { code, host, players, started };
}

const close = (players) => players.forEach(p => { try { p.ws.close(); } catch {} });

console.log('\nQuest winnability across every supported party size\n');

const summary = [];

for (const n of SIZES) {
  console.log(`--- ${n} players ---`);
  const { host, players, started } = await startGame(n);

  check(`${n} players: game starts`, started);
  if (!started) {
    console.log(`      server said: ${host.errors.join('; ') || '(no error message)'}`);
    close(players);
    continue;
  }

  check(`${n} players: everyone was dealt a role`, players.every(p => p.knowledge && typeof p.knowledge.isEvil === 'boolean'));

  // Ground truth, straight from what each player privately holds.
  const dealtGood = players.filter(p => p.knowledge && !p.knowledge.isEvil).length;
  const dealtEvil = players.length - dealtGood;

  // The server's advertised split for this size, which the lobby also renders.
  const advertised = host.state.teamComposition[n];
  check(`${n} players: a good/evil split is published for this size`, !!advertised);
  if (advertised) {
    check(`${n} players: dealt roles match the published split (${advertised.good} good / ${advertised.evil} evil)`,
      dealtGood === advertised.good && dealtEvil === advertised.evil);
  }

  const sizes = host.state.questSizes;
  const fails = host.state.questFailRequirements;
  console.log(`      dealt ${dealtGood} good / ${dealtEvil} evil · sizes ${JSON.stringify(sizes)} · fails ${JSON.stringify(fails)}`);

  check(`${n} players: five quest sizes are published`, Array.isArray(sizes) && sizes.length === 5);
  check(`${n} players: five fail requirements are published`, Array.isArray(fails) && fails.length === 5);

  // ---- The invariant ----
  // Two distinct properties, deliberately kept apart:
  //   cleanCrew  — the team CAN be all good (size <= good). This is the real
  //                target: it is what Avalon's table guarantees, and it is what
  //                keeps a quest a test of deduction rather than of arithmetic.
  //   doomed     — strictly worse: enough evil is forced aboard to meet the
  //                Fail threshold, so Good loses the quest no matter what.
  // A quest can violate the invariant without being doomed (one forced evil on
  // a quest that needs two Fails is survivable), so don't conflate them.
  const doomedQuests = [];
  sizes.forEach((size, i) => {
    const forcedEvil = Math.max(0, size - dealtGood);
    const cleanCrew = size <= dealtGood;
    if (forcedEvil >= fails[i]) {
      doomedQuests.push(`Q${i + 1} (needs ${size}, only ${dealtGood} good — ${forcedEvil} evil forced aboard vs ${fails[i]} Fail${fails[i] === 1 ? '' : 's'} to sink it)`);
    }
    check(`${n} players: quest ${i + 1} can be crewed entirely by Good (needs ${size}, ${dealtGood} available)`, cleanCrew);
  });

  // The corollary the players actually felt at the table: Good needs 3 of the 5
  // quests, so at least 3 must be survivable or the game is decided before it
  // starts. Judged on `doomed` (the honest bar), not on the stricter invariant.
  const winnable = 5 - doomedQuests.length;
  check(`${n} players: at least 3 of 5 quests are winnable at all, so Good can still win (${winnable}/5)`, winnable >= 3);

  // The D14 property still has to hold: never the whole table.
  check(`${n} players: no quest requires the entire table`, sizes.every(size => size < n));

  // Avalon's two-Fail twist on quest 4 exists only at 7+ players.
  check(`${n} players: quest 4 needs ${n >= 7 ? '2 Fails' : '1 Fail'} (Avalon's rule for this size)`,
    fails[3] === (n >= 7 ? 2 : 1));
  check(`${n} players: every other quest fails on a single Fail`,
    [0, 1, 2, 4].every(i => fails[i] === 1));

  summary.push({ n, good: dealtGood, evil: dealtEvil, sizes, winnable, doomedQuests });
  close(players);
  await wait(60);
}

console.log('\nSummary');
for (const s of summary) {
  const verdict = s.doomedQuests.length ? `UNWINNABLE: ${s.doomedQuests.join('; ')}` : 'all 5 quests winnable';
  console.log(`  ${String(s.n).padStart(2)}p  ${s.good}g/${s.evil}e  ${JSON.stringify(s.sizes)}  ${verdict}`);
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
