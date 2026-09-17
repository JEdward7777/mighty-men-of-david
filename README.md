# Mighty Men of David

A biblical-themed social deduction game inspired by Avalon. Players take on the roles of David's loyal followers or Saul's treacherous servants in a battle of wits and deception.

## 📱 Play Online

**Live game:** https://mighty-men-game.hootowl7777-cloud.workers.dev

Create a game, share the code with friends, and play together!

**It installs.** Open the link on a phone and the home screen offers to add the
game to your home screen — it then opens full screen, with no browser chrome,
and starts instantly. On iPhone use Share → Add to Home Screen; the game shows
you where. (It's still an online game — everyone needs a connection to play.)

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/screenshots/home.png" alt="Home screen: create or join a game" width="100%"></td>
    <td align="center" width="33%"><img src="docs/screenshots/lobby.png" alt="Lobby: game code, QR code, and the player list" width="100%"></td>
    <td align="center" width="33%"><img src="docs/screenshots/quest.png" alt="In game: quest track, hold-to-reveal identity, and the current quest's rule" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Join</b><br>Create a game or scan a friend's code</sub></td>
    <td align="center"><sub><b>Gather</b><br>5-12 players, each on their own phone</sub></td>
    <td align="center"><sub><b>Play</b><br>Your identity stays hidden until you hold to reveal</sub></td>
  </tr>
</table>


## 🎮 How to Play

### Overview
- **5-12 players** gather in person, each using their phone as their game interface
- Players are secretly assigned roles - either **Good** (David's side) or **Evil** (Saul's side)
- The game consists of **5 quests** that teams must complete
- **Good wins** by completing 3 quests successfully
- **Evil wins** by failing 3 quests OR by Saul correctly identifying Samuel at the end

### Characters

#### Good (Loyal to David)
| Character | Ability |
|-----------|---------|
| **Samuel** | Knows all evil players EXCEPT Saul |
| **David** | Sees Samuel and Phinehas but can't tell them apart |
| **Mighty Men** | Loyal servants with no special knowledge |

#### Evil (Servants of Saul)
| Character | Ability |
|-----------|---------|
| **Saul** | Hidden from Samuel. Knows evil allies (except Doeg). Can assassinate Samuel at the end |
| **Phinehas** | Appears to David as possibly Samuel. Knows evil allies (except Doeg) |
| **Doeg** | Works alone - doesn't know other evil players |
| **Sheep of Saul** | Know their evil allies (except Doeg) |

### The "?" button

Nobody has to remember any of the above. Every screen has a **?** button in the
bottom-left corner, and it opens the whole reference — mid-quest, without
leaving what you were doing.

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/screenshots/info-overview.png" alt="How to win, and a matrix of which role knows what" width="100%"></td>
    <td align="center" width="33%"><img src="docs/screenshots/info-characters.png" alt="A card per character: what they know, who can see them, when they are in play" width="100%"></td>
    <td align="center" width="33%"><img src="docs/screenshots/info-tables.png" alt="This game's quest ladder and the good/evil split by player count" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Who knows what</b><br>Every role, side by side</sub></td>
    <td align="center"><sub><b>Every character</b><br>Knows · seen by · in play when</sub></td>
    <td align="center"><sub><b>Your table's numbers</b><br>Live quest ladder and evil count</sub></td>
  </tr>
</table>

It is the **same page for every player** and shows nothing about anyone in your
game, so it is safe to read with people looking over your shoulder.

### Quest Sizes

Team sizes follow Avalon's per-player-count table (5-10 are Avalon's published
rows; 11-12 extend the pattern). They deliberately scale with the party: every
row keeps the team no larger than the number of Good players, so a leader can
always *in principle* field an all-good team and a quest is never lost to
arithmetic before it's played.

| Players | Q1 | Q2 | Q3 | Q4 | Q5 |
|---------|----|----|----|----|----|
| 5  | 2 | 3 | 2 | 3 | 3 |
| 6  | 2 | 3 | 4 | 3 | 4 |
| 7  | 2 | 3 | 3 | 4 | 4 |
| 8  | 3 | 4 | 4 | 5 | 5 |
| 9  | 3 | 4 | 4 | 5 | 5 |
| 10 | 3 | 4 | 4 | 5 | 5 |
| 11 | 4 | 5 | 5 | 6 | 6 |
| 12 | 4 | 5 | 5 | 6 | 6 |

**Fails required:** one Fail vote sinks any quest — *except* quest 4 in games of
**7 or more**, which takes two. (In 5- and 6-player games quest 4 is like all
the others.) The game explains this on screen at every phase, so nobody has to
remember it.

### Game Flow
1. **Lobby**: One player creates a game and shares the code/QR. Others join with the code.
2. **Role Assignment**: The host starts the game. Roles are secretly assigned.
3. **Quest Rounds**:
   - The current leader proposes a team
   - Everyone votes to approve/reject the team
   - If approved, team members secretly choose success/fail
   - If 5 teams are rejected in a row, Evil wins immediately
4. **Assassination**: If Good wins 3 quests, Saul gets one chance to identify Samuel
5. **The Reveal**: Everyone's role is listed, along with who Saul named and
   whether he found Samuel — so nobody has to take his word for it afterward

## 🛠️ Technical Setup

### Prerequisites
- Node.js 18+
- Wrangler CLI (for CloudFlare Workers)

### Local Development

```bash
# Install dependencies
npm install

# Run the Worker + Durable Object locally (Miniflare)
npx wrangler dev

# Run the end-to-end test suite (boots its own dev server)
npm test
```

Open the printed `http://localhost:####` URL. Simulate players with multiple
browser tabs.

### Deploy to CloudFlare Workers

Durable Objects require no manual namespace setup — the binding and migration are
declared in `wrangler.toml`. Just deploy:

```bash
npm run deploy
```

## 📁 Project Structure

```
mighty-men-game/
├── public/
│   ├── index.html           # Frontend (single-page app)
│   ├── ws-transport.js      # WebSocket transport (talks to the Durable Object)
│   ├── manifest.webmanifest # Web app manifest (name, icons, standalone display)
│   ├── service-worker.js    # Caches the app shell; what makes it installable
│   ├── icons/               # App icons (crown), incl. maskable + apple-touch
│   ├── fonts/               # Cinzel + Crimson Text, vendored from Google Fonts
│   ├── vendor/              # qrcodejs, vendored off the CDN
│   └── screenshots/         # Shown in the browser's install dialog
├── src/
│   ├── worker.js       # Worker entry + GameRoom Durable Object
│   └── game-logic.js   # Shared game rules
├── tests/              # End-to-end suites (real Worker + DO, jsdom tabs)
├── harness/            # Issue tracking + migration notes
├── docs/screenshots/   # Images used by this README
├── wrangler.toml       # CloudFlare configuration (DO binding + migration)
└── package.json
```

## 🎨 Features

- **Ancient/Biblical aesthetic** with parchment textures and classic typography
- **QR code** for easy game joining
- **Hold-to-reveal** role cards for security
- **Real-time updates** via WebSocket (server-authoritative Durable Object)
- **Sound alerts** when it's your turn to act
- **Session persistence** - rejoin if you close your browser
- **Mobile-optimized** touch-friendly interface
- **Always-available character reference** — the "?" button on every screen
- **Installable (PWA)** — add to your home screen; opens full screen and launches
  from cache, so there's no white page while the phone's radio wakes up

## 🔧 Configuration

Environment variables in `wrangler.toml`:

| Variable | Description | Default |
|----------|-------------|---------|
| `GAME_EXPIRY_SECONDS` | How long games persist | 7200 (2 hours) |

## 📝 API

The HTTP surface is tiny — everything else happens over the WebSocket.

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/create` | POST | Create a new game; returns `{ gameCode, playerId, token }` |
| `/api/ws?code=XXXX` | WS | WebSocket into the game's Durable Object |

Over the WebSocket, the client sends `{type:'hello', ...}` to join/reconnect and
`{type:'action', action, data}` to play (`start`, `propose`, `vote`,
`continueFromVote`, `questVote`, `continueFromQuest`, `assassinate`, `leave`,
`kick`). The server sends `{type:'identity'}`, per-player
`{type:'state', state, knowledge}`, `{type:'removed'}` when the host kicks you,
and `{type:'error'}`. The client also pings (`'ping'`/`'pong'`) as a keepalive.

## 🎯 Role Distribution

| Players | Good | Evil |
|---------|------|------|
| 5 | 3 | 2 |
| 6 | 4 | 2 |
| 7 | 4 | 3 |
| 8 | 5 | 3 |
| 9 | 6 | 3 |
| 10 | 6 | 4 |
| 11 | 7 | 4 |
| 12 | 8 | 4 |

Special roles (Samuel, David, Saul, Phinehas) are always included. Doeg is added when there are 3+ evil players.

## 📜 License

MIT License - Feel free to use and modify!

---

*"The LORD is my light and my salvation—whom shall I fear?"* - Psalm 27:1
