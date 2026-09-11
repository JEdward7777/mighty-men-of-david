// The final reveal must show who Saul struck.
//
// Before this, the game-over screen listed everyone's role but said nothing
// about the assassination, so the table had to ask Saul who he had picked —
// and take his word for it. A jsdom host tab plays real games to the end
// (good wins three quests -> Saul strikes; and evil wins three quests, where
// no strike happens at all) and checks what the screen actually says.
import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import fs from 'fs';
import { waitFor } from './helpers.mjs';

const BASE = 'http://localhost:8799';
const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname).replace(/\/$/, '');
let html = fs.readFileSync(`${ROOT}/public/index.html`, 'utf8');
const wsTransport = fs.readFileSync(`${ROOT}/public/ws-transport.js`, 'utf8');
html = html.replace('<script src="/ws-transport.js"></script>', `<script>${wsTransport}</script>`);
html = html.replace(/<script src="https:\/\/cdn[^"]*"><\/script>/, '');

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
await wait(30);

// index.html's script declares its state with top-level `let`, which lands in
// the global lexical scope rather than on `window` — so read it through
// `window.eval`, which runs in exactly that scope. (Its `function`
// declarations, like doAction, are ordinary window properties.)
const state = () => w.eval('gameState');
const myRole = () => w.eval('playerKnowledge && playerKnowledge.role');

function rawJoin(code, name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:8799/api/ws?code=${code}`);
    ws.state = null; ws.knowledge = null; ws.playerId = null;
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', name })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'identity') ws.playerId = m.playerId;
      if (m.type === 'state') { ws.state = m.state; ws.knowledge = m.knowledge; resolve(ws); }
      if (m.type === 'error') reject(new Error(m.message));
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('join timeout')), 8000);
  });
}

// One table = the jsdom host tab plus five raw sockets. `act` hides which of
// the two kinds of seat a player id happens to be, so the quest loop below can
// just say "the leader proposes" without caring where the leader is sitting.
async function newTable() {
  w.document.getElementById('host-name').value = 'Alice';
  w.createGame();
  let session = null;
  for (let i = 0; i < 50 && !session; i++) {
    await wait(150);
    session = w.sessionStorage.getItem('mightymen_game');
  }
  if (!session) throw new Error('createGame never settled');
  const code = JSON.parse(session).code;
  const hostId = JSON.parse(session).playerId;
  const raws = [];
  for (const n of ['Bob', 'Carl', 'Dave', 'Erin', 'Fran']) raws.push(await rawJoin(code, n));
  await wait(200);
  w.doAction('start');
  await waitFor(() => state() && state().phase === 'team_selection');

  const act = (id, action, data = {}) => {
    if (id === hostId) return w.doAction(action, data);
    const ws = raws.find(r => r.playerId === id);
    ws.send(JSON.stringify({ type: 'action', action, data }));
  };
  const roleOf = (id) => (id === hostId ? myRole() : raws.find(r => r.playerId === id).knowledge.role);
  const ids = () => state().players.map(p => p.id);
  return { code, hostId, raws, act, roleOf, ids };
}

async function leaveTable(t) {
  w.document.getElementById('btn-leave').click();
  t.raws.forEach(ws => { try { ws.terminate(); } catch { /* ignore */ } });
  await wait(400);
}

// Play one quest to a decided result. `saboteurs` are the ids that vote Fail;
// the team is chosen to contain them (whoever is leader proposes it).
async function playQuest(t, saboteurs) {
  const size = state().questSizes[state().currentQuest];
  const rest = t.ids().filter(id => !saboteurs.includes(id));
  const team = [...saboteurs, ...rest].slice(0, size);
  const leaderId = state().players[state().leaderIndex].id;
  t.act(leaderId, 'propose', { team });
  await waitFor(() => state().phase === 'team_vote');
  for (const id of t.ids()) t.act(id, 'vote', { approve: true });
  await waitFor(() => state().phase === 'vote_result');
  t.act(t.hostId, 'continueFromVote');
  await waitFor(() => state().phase === 'quest');
  for (const id of team) t.act(id, 'questVote', { success: !saboteurs.includes(id) });
  await waitFor(() => state().phase === 'quest_result');
  t.act(t.hostId, 'continueFromQuest');
  // Don't hand back until the server has actually moved on: the caller reads
  // currentQuest/phase straight away, and quest_result is still the current
  // state for a beat after the action is sent.
  await waitFor(() => state().phase !== 'quest_result');
}

const revealRows = () => [...w.document.querySelectorAll('#roles-reveal .role-reveal-item')];
const strikeText = () => w.document.getElementById('result-strike').textContent;
const strikeShown = () => !w.document.getElementById('result-strike').classList.contains('hidden');
const nameOf = (id) => state().players.find(p => p.id === id).name;

// ---- Game 1: good wins three quests, Saul strikes someone who isn't Samuel.
{
  const t = await newTable();
  for (let i = 0; i < 3; i++) await playQuest(t, []);
  check('three clean quests reach the assassination', await waitFor(() => state().phase === 'assassination'));

  const saulId = t.ids().find(id => t.roleOf(id) === 'saul');
  const samuelId = t.ids().find(id => t.roleOf(id) === 'samuel');
  const decoyId = t.ids().find(id => id !== saulId && t.roleOf(id) === 'mighty_man');
  t.act(saulId, 'assassinate', { targetId: decoyId });
  check('game over after the strike', await waitFor(() => state().phase === 'game_over'));
  check('good won (Samuel survived)', state().winner === 'good');

  check('the strike line is shown', strikeShown());
  check('it names Saul', strikeText().includes(nameOf(saulId)));
  check('it names who he struck', strikeText().includes(nameOf(decoyId)));
  check('it says the target was not Samuel', /not Samuel/.test(strikeText()));
  check('it does not give Samuel away', !strikeText().includes(nameOf(samuelId)));

  const struck = revealRows().filter(r => r.classList.contains('struck'));
  check('exactly one roster row is marked as the target', struck.length === 1);
  check('the marked row is the player Saul named', struck[0]?.textContent.includes(nameOf(decoyId)));
  check('the mark says whose target it was', /Saul's target/.test(struck[0]?.textContent || ''));

  // Every player sees the same thing — this is the point of the feature.
  check('the server tells every player who was struck',
    t.raws.every(r => r.state.assassinationTarget === decoyId));
  await leaveTable(t);
}

// ---- Game 2: Saul finds Samuel.
{
  const t = await newTable();
  for (let i = 0; i < 3; i++) await playQuest(t, []);
  await waitFor(() => state().phase === 'assassination');
  const saulId = t.ids().find(id => t.roleOf(id) === 'saul');
  const samuelId = t.ids().find(id => t.roleOf(id) === 'samuel');
  t.act(saulId, 'assassinate', { targetId: samuelId });
  check('evil wins when Saul finds Samuel', await waitFor(() => state().winner === 'evil'));
  check('the strike line names the victim', strikeText().includes(nameOf(samuelId)));
  check('the strike line says he found Samuel', /found Samuel/.test(strikeText()));
  check('the victim is marked in the roster',
    revealRows().find(r => r.classList.contains('struck'))?.textContent.includes(nameOf(samuelId)));
  await leaveTable(t);
}

// ---- Game 3: evil wins three quests, so there is no strike to report.
{
  const t = await newTable();
  const evilIds = t.ids().filter(id => ['saul', 'phinehas', 'doeg', 'sheep'].includes(t.roleOf(id)));
  for (let i = 0; i < 3; i++) await playQuest(t, [evilIds[0]]);
  check('three failed quests end the game outright', await waitFor(() => state().phase === 'game_over'));
  check('evil won by quests', state().winner === 'evil');
  check('no strike line when there was no assassination', !strikeShown());
  check('no roster row is marked', revealRows().every(r => !r.classList.contains('struck')));
  check('the roles are still revealed', revealRows().length === 6);
  await leaveTable(t);
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
