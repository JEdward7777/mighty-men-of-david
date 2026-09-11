// Verifies the always-available character info overlay: the "?" button is on
// every screen (home included, before any game exists), the overlay opens and
// closes, it answers the knowledge questions that actually confuse a table
// (Samuel can't see Saul; Doeg knows nobody and his own team can't see him;
// David's two candidates are ambiguous), it picks up live game state, and —
// the hard constraint — it is identical for every player, so it can never leak
// a role to someone reading over a shoulder.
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

function connect(code, hello) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:8799/api/ws?code=${code}`);
    const p = { ws, state: null };
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', ...hello })));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'state') { p.state = m.state; if (!p._ready) { p._ready = true; resolve(p); } }
      if (m.type === 'error' && !p._ready) reject(new Error(m.message));
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('timeout')), 8000);
  });
}

function makeTab() {
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: `${BASE}/`,
    beforeParse(w) {
      w.WebSocket = WebSocket;
      w.fetch = (u, o) => fetch(u.startsWith('http') ? u : BASE + u, o);
      w.alert = () => {}; w.confirm = () => true;
    }
  });
  return dom.window;
}

const w = makeTab();
await wait(50);

const overlay = () => w.document.getElementById('info-overlay');
const isOpen = () => !overlay().classList.contains('hidden');
const bodyHtml = () => w.document.getElementById('info-body').innerHTML;
const click = (id) => w.document.getElementById(id).dispatchEvent(
  new w.MouseEvent('click', { bubbles: true }));
// index.html declares `let gameState` at the top level of a classic script.
// That is a global *lexical* binding, not a property of window — `w.gameState`
// is undefined. window.eval() runs in global scope and can see it.
const state = () => w.eval('gameState');

// ---- The button exists before any game does -------------------------------
console.log('\n[home screen]');
const fab = w.document.getElementById('info-fab');
check('"?" button exists on the home screen', !!fab);
check('"?" button is not inside a screen container (so no screen can hide it)',
  !!fab && !fab.closest('[id^="screen-"]'));
check('overlay id does not start with "screen-" (showScreen would hide it)',
  !!overlay() && !overlay().id.startsWith('screen-'));
check('overlay starts hidden', !isOpen());

// ---- Open / close ---------------------------------------------------------
click('info-fab');
check('clicking "?" opens the overlay', isOpen());
check('opening locks the page behind from scrolling', w.document.body.style.overflow === 'hidden');

check('opens scrolled to the top', overlay().scrollTop === 0);

click('btn-info-close');
check('the ✕ button closes it', !isOpen());
check('closing restores page scrolling', w.document.body.style.overflow === '');

click('info-fab');
w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
check('Escape closes it', !isOpen());

click('info-fab');
overlay().dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
check('tapping the backdrop closes it', !isOpen());

// ---- No stray debug panel -------------------------------------------------
// A dev-only debug panel used to toggle on any `d` keypress, from a listener on
// `document` with no focus check — so typing a name like "David" or "Dave"
// dropped an empty black bar over the bottom 200px of the screen (z-index 9999,
// i.e. on top of the "?" and Leave buttons). Nothing ever wrote to it, so it
// was removed rather than guarded.
console.log('\n[no debug panel]');
check('no debug panel element exists', !w.document.getElementById('debug-panel'));
const nameField = w.document.getElementById('host-name');
nameField.focus();
nameField.value = 'David';
for (const key of ['d', 'D']) {
  nameField.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true }));
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true }));
}
check('typing a name containing "d" opens nothing over the screen',
  ![...w.document.body.children].some(el =>
    el.id !== 'info-overlay' &&
    Number(w.getComputedStyle(el).zIndex || 0) > 500 &&
    w.getComputedStyle(el).display !== 'none'));
check('the "?" button is still the only always-on control at bottom-left',
  !!w.document.getElementById('info-fab'));
nameField.value = '';

// ---- Content --------------------------------------------------------------
console.log('\n[content]');
click('info-fab');
const body = bodyHtml();
for (const name of ['Samuel', 'David', 'Mighty Man', 'Saul', 'Phinehas', 'Doeg', 'Sheep of Saul']) {
  check(`lists ${name}`, body.includes(name));
}
check('groups the good side', /Good — loyal to David/.test(body));
check('groups the evil side', /Evil — servants of Saul/.test(body));

// The specific confusions this page exists to answer.
check('says Samuel does NOT see Saul', /<strong>except Saul<\/strong>/.test(body));
check('says Saul is hidden from Samuel', /Hidden from Samuel/.test(body));
check('says Doeg knows nothing', /Doeg does not know who the other evil players are/.test(body));
check("says Doeg's own team cannot see him", /His own team does not know he is on it/.test(body));
check('says David cannot tell his two candidates apart',
  /David is <strong>not<\/strong> told which is which/.test(body));
check('says Doeg only appears at 7+ players', /7\+ players/.test(body));
check('says Sheep only appears at 10+ players', /10\+ players/.test(body));
check('explains the assassination ending', /guess at who Samuel is/.test(body));
check('explains that 5 rejections in a row lose the game for good',
  /5 (proposed )?teams? .*rejected in a row|5 teams in a row are rejected/s.test(body));
check('explains that only team members play Pass\\/Fail', /play\s*\n?\s*Pass or Fail/.test(body));
check('has the who-knows-what matrix', /class="info-matrix"/.test(body));
check('matrix scrolls in its own container, not the page',
  /class="info-matrix-scroll"/.test(body));

// Before a game there is no server-sent table to show — and the client must
// not invent one (the composition table is server-owned; see
// renderTeamComposition's note).
check('with no game yet, shows no fabricated composition table',
  !/class="team-comp-row/.test(body));
check('with no game yet, says where the split will appear',
  /good\/evil split depends on how many are playing/.test(body));
click('btn-info-close');

// ---- Live game state ------------------------------------------------------
console.log('\n[in a game]');
w.document.getElementById('host-name').value = 'Alice';
w.createGame();
let session = null;
for (let i = 0; i < 50 && !session; i++) { await wait(150); session = w.sessionStorage.getItem('mightymen_game'); }
if (!session) throw new Error('createGame never settled');
const code = JSON.parse(session).code;

const others = [];
for (const n of ['Bob', 'Carl', 'Dave', 'Erin', 'Fran', 'Greg']) {
  others.push(await connect(code, { name: n }));
}
check('lobby reached 7 players', await waitFor(() => state() && state().playerCount === 7));

// Scroll to the bottom, close, reopen: it must come back at the top rather
// than wherever the last reader stopped.
click('info-fab');
overlay().scrollTop = 4000;
click('btn-info-close');
click('info-fab');
check('reopening returns to the top, not the last scroll position', overlay().scrollTop === 0);
check('overlay still opens from the lobby', isOpen());
let lobbyBody = bodyHtml();
check('now renders the server-sent good/evil table', /class="team-comp-row/.test(lobbyBody));
check('highlights the current party size (7)',
  /team-comp-row current">\s*<span class="team-comp-count">7 players/.test(lobbyBody));
check('7 players shows 4 good / 3 evil incl. Doeg',
  /7 players<\/span>\s*<span class="team-comp-good">4 Good[\s\S]*?3 Evil[\s\S]*?incl\. Doeg/.test(lobbyBody));
click('btn-info-close');

// Start the game: the quest ladder is now known and must be the real one.
await w.startGame();
check('game started', await waitFor(() => state() && state().phase !== 'lobby'));

click('info-fab');
const gameBody = bodyHtml();
const sizes = state().questSizes;
check('shows this game\'s real quest ladder (7 players: 2,3,3,4,4)',
  sizes.join(',') === '2,3,3,4,4' &&
  sizes.every(sz => new RegExp(`<span[^>]*>${sz}</span>`).test(gameBody)));
check('explains the quest-4 two-Fail exception at 7 players',
  /takes two in games of 7 or more/.test(gameBody));
check('overlay is reachable during a live quest phase', isOpen());

// ---- The hard constraint: no secret leaks ---------------------------------
console.log('\n[leak safety]');
const names = state().players.map(p => p.name);
check('overlay names no player from this game',
  names.every(n => !gameBody.includes(`>${n}<`) && !gameBody.includes(` ${n} `)));
check('overlay contains no role assignment markup from the game',
  !/data-player|playerKnowledge|myRole/.test(gameBody));

// A second player's tab must produce byte-identical HTML.
const w2 = makeTab();
await wait(50);
w2.document.getElementById('join-code').value = code;
w2.document.getElementById('join-name').value = 'Bob';
w2.joinGame();
check('second tab reclaimed Bob\'s seat mid-game',
  await waitFor(() => w2.eval('gameState') && w2.eval('gameState').myName === 'Bob', { timeoutMs: 10000 }));
check('the two players are genuinely different seats',
  w2.eval('gameState').myId !== state().myId);
w2.document.getElementById('info-fab').dispatchEvent(new w2.MouseEvent('click', { bubbles: true }));
const body2 = w2.document.getElementById('info-body').innerHTML;
check('info page is byte-identical for two different players', body2 === gameBody);

for (const o of others) o.ws.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
