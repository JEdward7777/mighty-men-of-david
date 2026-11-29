// The Fail button is on every quest member's screen, good or evil.
//
// It used to be drawn only for evil players, so a glance at someone's phone
// showing a lone "Success" button gave them away as good. Now everyone sees
// both buttons. Success and an evil player's Fail submit immediately (no extra
// tap — the host already spends the game herding people through buttons); a
// GOOD player's Fail opens a private popup explaining that the button is only
// there so every screen looks the same, and submits nothing.
//
// The jsdom host's role is random, so this replays games until it has played
// a quest once as good and once as evil.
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

// Start a 5-player game with a jsdom host, put the host on an approved quest
// team, and return once the host is looking at the quest screen.
async function hostOnQuest() {
  const alerts = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: `${BASE}/`,
    beforeParse(w) {
      w.WebSocket = WebSocket;
      w.fetch = (u, o) => fetch(u.startsWith('http') ? u : BASE + u, o);
      w.alert = (m) => alerts.push(m); w.confirm = () => true;
    }
  });
  const w = dom.window;
  const doc = w.document;
  await wait(30);
  const state = () => w.eval('gameState');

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
  for (const n of ['Bob', 'Carl', 'Dave', 'Erin']) raws.push(await rawJoin(code, n));
  await wait(200);
  w.doAction('start');
  await waitFor(() => state() && state().phase === 'team_selection');
  await waitFor(() => w.eval('playerKnowledge') !== null);

  const act = (id, action, data = {}) => {
    if (id === hostId) return w.doAction(action, data);
    raws.find(r => r.playerId === id).send(JSON.stringify({ type: 'action', action, data }));
  };
  const ids = state().players.map(p => p.id);
  const leader = state().players[state().leaderIndex].id;
  const size = state().questSizes[0];
  const team = [hostId, ...ids.filter(id => id !== hostId)].slice(0, size);
  act(leader, 'propose', { team });
  await waitFor(() => state().phase === 'team_vote');
  for (const id of ids) act(id, 'vote', { approve: true });
  await waitFor(() => state().phase === 'vote_result');
  act(hostId, 'continueFromVote');
  await waitFor(() => state().phase === 'quest' && doc.getElementById('btn-fail'));

  return {
    w, doc, state, raws, team, hostId, act, alerts,
    isEvil: w.eval('playerKnowledge').isEvil,
    // Don't w.close(): the tab's own socket keeps receiving broadcasts, and a
    // message landing on a closed window throws. process.exit() cleans up.
    close() { raws.forEach(ws => { try { ws.terminate(); } catch { /* ignore */ } }); }
  };
}

const noticeOpen = (doc) => !doc.getElementById('fail-notice-overlay').classList.contains('hidden');
const questScreen = (doc) => doc.querySelector('.vote-buttons')?.outerHTML;

let goodGame = null, evilGame = null;
for (let i = 0; i < 25 && !(goodGame && evilGame); i++) {
  const g = await hostOnQuest();
  if (g.isEvil && !evilGame) evilGame = g;
  else if (!g.isEvil && !goodGame) goodGame = g;
  else g.close();
}
if (!goodGame || !evilGame) throw new Error('never dealt the host both a good and an evil role');

// ---- Same screen either way.
check('a good player sees a Fail button', !!goodGame.doc.getElementById('btn-fail'));
check('an evil player sees a Fail button', !!evilGame.doc.getElementById('btn-fail'));
check('the quest buttons are identical for good and evil',
  questScreen(goodGame.doc) === questScreen(evilGame.doc));
check('the popup starts hidden', !noticeOpen(goodGame.doc) && !noticeOpen(evilGame.doc));

// ---- Good player taps Fail: popup, nothing submitted.
{
  const { doc, w, state, alerts } = goodGame;
  doc.getElementById('btn-fail').click();
  check('good player tapping Fail opens the popup', noticeOpen(doc));
  const text = doc.getElementById('fail-notice-overlay').textContent.replace(/\s+/g, ' ');
  check('the popup says good players play Success', /always Success/.test(text));
  check('the popup explains the button is there so screens look the same',
    /every player's screen/.test(text));
  await wait(300); // negative assertion: let any stray submit land
  check('nothing was submitted', !state().hasQuestVoted);
  check('no error alert was shown', alerts.length === 0);

  doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
  check('Escape closes the popup', !noticeOpen(doc));
  doc.getElementById('btn-fail').click();
  doc.getElementById('btn-fail-notice-back').click();
  check('Back closes the popup', !noticeOpen(doc));
  check('...still nothing submitted', !state().hasQuestVoted);

  // Fallback: if this tab's knowledge hadn't arrived, the Fail goes to the
  // server, which rejects it — and that must surface as the same popup, not
  // an "Error: Good players must…" alert that announces the player is good.
  w.eval('playerKnowledge = null');
  doc.getElementById('btn-fail').click();
  check('without knowledge, the server rejection opens the popup',
    await waitFor(() => noticeOpen(doc)));
  check('...with no alert', alerts.length === 0);
  check('...and nothing submitted', !state().hasQuestVoted);
  w.eval('playerKnowledge = transport.getKnowledge()');
  doc.getElementById('btn-fail-notice-back').click();

  doc.getElementById('btn-fail').click();
  doc.getElementById('btn-fail-notice-success').click();
  check('"Play Success" in the popup closes it', !noticeOpen(doc));
  check('...and plays Success', await waitFor(() => state().hasQuestVoted));
  for (const id of goodGame.team.filter(id => id !== goodGame.hostId)) {
    goodGame.act(id, 'questVote', { success: true });
  }
  await waitFor(() => state().phase === 'quest_result');
  check('the quest records 0 Fails', state().lastQuestResult?.failCount === 0);
}

// ---- Evil player taps Fail: submits immediately, no popup.
{
  const { doc, state, alerts } = evilGame;
  doc.getElementById('btn-fail').click();
  check('evil player tapping Fail shows no popup', !noticeOpen(doc));
  check('...and submits straight away', await waitFor(() => state().hasQuestVoted));
  for (const id of evilGame.team.filter(id => id !== evilGame.hostId)) {
    evilGame.act(id, 'questVote', { success: true });
  }
  await waitFor(() => state().phase === 'quest_result');
  check('the quest records the Fail', state().lastQuestResult?.failCount === 1);
  check('no error alert was shown', alerts.length === 0);
}

goodGame.close();
evilGame.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
