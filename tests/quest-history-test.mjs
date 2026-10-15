// Tapping a quest marker shows that quest's story.
//
// The table kept asking "who was on quest 2 again, and who voted for it?" —
// the vote-result screen shows it once and then it's gone. Now every finished
// quest marker (and the current one, once a team has been voted down) opens a
// popup: the leader, the team, everyone's approve/reject ballot, the anonymous
// pass/fail tally, and any proposals rejected before the one that went.
//
// A jsdom host tab plus five raw sockets play real rounds and check what the
// popup actually says.
import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import fs from 'fs';
import { waitFor } from './helpers.mjs';

const BASE = 'http://localhost:8799';
const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname).replace(/\/$/, '');
let html = fs.readFileSync(`${ROOT}/public/index.html`, 'utf8');
const wsTransport = fs.readFileSync(`${ROOT}/public/ws-transport.js`, 'utf8');
html = html.replace('<script src="/ws-transport.js"></script>', `<script>${wsTransport}</script>`);
html = html.replace(/<script src="\/vendor\/[^"]*"><\/script>/, '');

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c) => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ FAIL:', n)); };

const dom = new JSDOM(html, {
  runScripts: 'dangerously', url: `${BASE}/`,
  beforeParse(w) {
    w.WebSocket = WebSocket;
    w.fetch = (u, o) => fetch(u.startsWith('http') ? u : BASE + u, o);
    w.alert = () => {}; w.confirm = () => true;
  }
});
const w = dom.window;
const doc = w.document;
await wait(30);

// See endgame-reveal-test: top-level `let` state is only reachable via eval.
const state = () => w.eval('gameState');

function rawJoin(code, name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:8799/api/ws?code=${code}`);
    ws.state = null; ws.playerId = null;
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', name })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'identity') ws.playerId = m.playerId;
      if (m.type === 'state') { ws.state = m.state; resolve(ws); }
      if (m.type === 'error') reject(new Error(m.message));
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('join timeout')), 8000);
  });
}

doc.getElementById('host-name').value = 'Alice';
w.createGame();
let session = null;
for (let i = 0; i < 50 && !session; i++) {
  await wait(150);
  session = w.sessionStorage.getItem('mightymen_game');
}
if (!session) throw new Error('createGame never settled');
const { code, playerId: hostId } = JSON.parse(session);
const raws = [];
for (const n of ['Bob', 'Carl', 'Dave', 'Erin', 'Fran']) raws.push(await rawJoin(code, n));
await wait(200);
w.doAction('start');
await waitFor(() => state() && state().phase === 'team_selection');

const act = (id, action, data = {}) => {
  if (id === hostId) return w.doAction(action, data);
  raws.find(r => r.playerId === id).send(JSON.stringify({ type: 'action', action, data }));
};
const ids = () => state().players.map(p => p.id);
const nameOf = (id) => state().players.find(p => p.id === id).name;
const leaderId = () => state().players[state().leaderIndex].id;

const overlay = () => doc.getElementById('quest-overlay');
const overlayOpen = () => !overlay().classList.contains('hidden');
const overlayText = () => overlay().textContent.replace(/\s+/g, ' ');
const marker = (i) => doc.querySelector(`#quest-track .quest-marker[data-quest="${i}"]`);
const ballots = () => [...doc.querySelectorAll('#quest-body .proposal')];

// Propose a team from the current leader and have everyone vote; `yes` is the
// set of ids that approve. Returns the team and leader so checks can name them.
async function proposeAndVote(yes) {
  const size = state().questSizes[state().currentQuest];
  const leader = leaderId();
  const team = [leader, ...ids().filter(id => id !== leader)].slice(0, size);
  const before = state().proposalHistory.length;
  act(leader, 'propose', { team });
  await waitFor(() => state().phase === 'team_vote');
  for (const id of ids()) act(id, 'vote', { approve: yes.includes(id) });
  await waitFor(() => state().phase === 'vote_result' && state().proposalHistory.length === before + 1);
  act(hostId, 'continueFromVote');
  await waitFor(() => state().phase !== 'vote_result');
  return { team, leader };
}

// ---- Before anything is voted on, nothing is tappable.
check('no marker is tappable at the start',
  doc.querySelectorAll('#quest-track .quest-marker.has-history').length === 0);
w.openQuestDetail(0);
check('opening a quest with no history does nothing', !overlayOpen());

// ---- Quest 1: one rejected proposal, then an approved one with a split vote.
const all = ids();
const rej1 = await proposeAndVote(all.slice(0, 2));          // 2–4 rejected
check('rejection recorded, back to team selection', state().phase === 'team_selection');
check('the current quest becomes tappable after a rejection',
  await waitFor(() => marker(0)?.classList.contains('has-history')));

marker(0).click();
check('tapping the current quest opens the popup', overlayOpen());
check('it says the quest is in progress', /Quest 1 — In progress/.test(overlayText()));
check('it shows the rejected proposal', /Rejected so far/.test(overlayText()) && /Rejected 2–4/.test(overlayText()));
check('it names the rejected leader', overlayText().includes(`Leader: ${nameOf(rej1.leader)}`));
doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
check('Escape closes it', !overlayOpen());

// While a vote is in progress, partial ballots must not appear anywhere.
{
  const size = state().questSizes[0];
  const leader = leaderId();
  const team = [leader, ...ids().filter(id => id !== leader)].slice(0, size);
  act(leader, 'propose', { team });
  await waitFor(() => state().phase === 'team_vote');
  act(all[0], 'vote', { approve: true });
  await waitFor(() => (state().votedPlayers || []).length === 1);
  check('a vote in progress is not in the history', state().proposalHistory.length === 1);
  for (const id of all.slice(1)) act(id, 'vote', { approve: id !== all[5] && id !== all[4] });
  await waitFor(() => state().phase === 'vote_result');
  act(hostId, 'continueFromVote');
  await waitFor(() => state().phase === 'quest');
  // Opening the popup mid-quest shows the approved team on top.
  marker(0).click();
  check('mid-quest popup shows the approved team', /Approved 4–2/.test(overlayText()));
  check('...and folds the earlier rejection', /1 rejected before this/.test(overlayText()));
  doc.querySelector('#quest-overlay .rejected-proposals').open = true;
  for (const id of team) act(id, 'questVote', { success: true });
  await waitFor(() => state().phase === 'quest_result');
  check('popup stays open and updates live when the quest resolves',
    overlayOpen() && await waitFor(() => /Quest 1 — ✓ Succeeded/.test(overlayText())));
  check('the expanded rejections stay expanded across the update',
    doc.querySelector('#quest-overlay .rejected-proposals')?.open === true);
  w.closeQuestDetail();
  act(hostId, 'continueFromQuest');
  await waitFor(() => state().phase === 'team_selection' && state().currentQuest === 1);

  marker(0).click();
  const t = overlayText();
  check('finished quest is tappable and opens', overlayOpen());
  check('title says it succeeded', /Quest 1 — ✓ Succeeded/.test(t));
  check('shows the pass/fail tally', t.includes(`${size} Pass · 0 Fail`));
  check('shows the leader', t.includes(`Leader: ${nameOf(leader)}`));
  check('shows the team', t.includes(`Team: ${team.map(nameOf).join(', ')}`));
  check('shows the approval tally', /Approved 4–2/.test(t));
  const approvedBallots = ballots()[0].querySelectorAll('.ballot');
  check('lists a ballot for every player', approvedBallots.length === 6);
  const rejecters = [...ballots()[0].querySelectorAll('.ballot.reject')].map(b => b.textContent.trim());
  check('the two rejecters are marked ✗',
    rejecters.length === 2 && [all[4], all[5]].every(id => rejecters.some(r => r.endsWith(nameOf(id)))));
  const details = doc.querySelector('#quest-overlay .rejected-proposals');
  check('rejected proposals start folded', details && !details.open);
  check('the folded section counts them', /1 rejected before this/.test(details.querySelector('summary').textContent));
  check('the folded proposal is there with its leader',
    details.textContent.includes(`Leader: ${nameOf(rej1.leader)}`) && /Rejected 2–4/.test(details.textContent));
  overlay().dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  check('tapping the backdrop closes it', !overlayOpen());
}

check('the next quest is not tappable before any vote', !marker(1).classList.contains('has-history'));

// ---- Live update: a rejection lands while the current quest's popup is open.
await proposeAndVote([]);                                      // 0–6 rejected
await waitFor(() => marker(1)?.classList.contains('has-history'));
marker(1).click();
check('current quest popup lists one rejection', ballots().length === 1);
await proposeAndVote([all[0]]);                                // 1–5 rejected
check('a second rejection appears without reopening',
  await waitFor(() => ballots().length === 2) && /Rejected 1–5/.test(overlayText()));
w.closeQuestDetail();

// ---- Every player gets the same public history (no one sees more).
await waitFor(() => raws.every(r => r.state.proposalHistory.length === state().proposalHistory.length));
check('every player receives the identical history',
  raws.every(r => JSON.stringify(r.state.proposalHistory) === JSON.stringify(state().proposalHistory)));
check('history carries no roles or quest cards',
  !/role|questVote|success/.test(JSON.stringify(state().proposalHistory)));

raws.forEach(ws => { try { ws.terminate(); } catch { /* ignore */ } });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
