// Mighty Men - Shared Game Logic
// This module contains all game rules, state management, and validation
// It is storage-agnostic; the GameRoom Durable Object runs it server-side.

const GAME_PHASES = {
  LOBBY: 'lobby',
  TEAM_SELECTION: 'team_selection',
  TEAM_VOTE: 'team_vote',
  VOTE_RESULT: 'vote_result',
  QUEST: 'quest',
  QUEST_RESULT: 'quest_result',
  ASSASSINATION: 'assassination',
  GAME_OVER: 'game_over'
};

const ROLES = {
  SAMUEL: 'samuel',      // Merlin - knows evil except Saul
  DAVID: 'david',        // Percival - knows Samuel but sees Phinehas too
  MIGHTY_MAN: 'mighty_man', // Loyal servant
  SAUL: 'saul',          // Mordred+Assassin - hidden from Samuel, can assassinate
  PHINEHAS: 'phinehas',  // Morgana - appears to David
  DOEG: 'doeg',          // Oberon - doesn't know evil, evil doesn't know him
  SHEEP: 'sheep'         // Generic evil minion
};

const GOOD_ROLES = [ROLES.SAMUEL, ROLES.DAVID, ROLES.MIGHTY_MAN];
const EVIL_ROLES = [ROLES.SAUL, ROLES.PHINEHAS, ROLES.DOEG, ROLES.SHEEP];

// Quest team sizes, per player count (standard Avalon's published table for
// 5-10; 11-12 extend the pattern, since this project supports party sizes
// Avalon does not).
//
// These MUST NOT be flattened back into one ladder. The good/evil split scales
// with headcount, so a fixed ladder makes the required team larger than the
// entire good population at small tables — evil then lands on the quest by
// arithmetic, no matter how well the leader plays, and a single Fail sinks it.
// That is exactly the bug reported from a real session (harness/ISSUES.md D15:
// at 7 players Good literally could not win). The invariant every row here
// satisfies, and that `tests/quest-winnability-test.mjs` enforces, is:
//
//     questSize <= good count, for every quest
//
// so a leader with perfect information can always field an all-good team.
const QUEST_SIZES_BY_PLAYERS = {
  5:  [2, 3, 2, 3, 3],
  6:  [2, 3, 4, 3, 4],
  7:  [2, 3, 3, 4, 4],
  8:  [3, 4, 4, 5, 5],
  9:  [3, 4, 4, 5, 5],
  10: [3, 4, 4, 5, 5],
  11: [4, 5, 5, 6, 6],
  12: [4, 5, 5, 6, 6]
};

// Quest 4 (index 3) takes TWO Fail votes to fail — but only in games of 7 or
// more, which is Avalon's actual rule. At 5-6 players every quest fails on a
// single Fail. (This was previously applied at every size, making the 4th quest
// wrongly forgiving in small games.)
const QUEST_FAIL_REQUIREMENTS_SMALL = [1, 1, 1, 1, 1];
const QUEST_FAIL_REQUIREMENTS_LARGE = [1, 1, 1, 2, 1];

// Fallback ladder for a lobby that hasn't reached the minimum party size yet —
// the smallest real row, so the lobby preview shows something sane. No started
// game ever uses this (start() resolves the real row for its player count).
const QUEST_SIZES = QUEST_SIZES_BY_PLAYERS[5];
const QUEST_FAIL_REQUIREMENTS = QUEST_FAIL_REQUIREMENTS_SMALL;

// Games started BEFORE per-player-count Fail thresholds existed were persisted
// in Durable Object storage without a `questFailRequirements` field, and were
// played under this flat rule (2 Fails on quest 4 at every party size). Games
// survive a deploy — DO storage persists and games live for GAME_EXPIRY_SECONDS
// — so a table mid-game when this shipped must keep the thresholds it started
// under. Changing the rule under a running game is exactly the "why did that
// quest fail?!" confusion this whole change set exists to remove.
const LEGACY_QUEST_FAIL_REQUIREMENTS = [1, 1, 1, 2, 1];

// Player counts: good/evil ratio (standard Avalon)
const TEAM_COMPOSITION = {
  5: { good: 3, evil: 2 },
  6: { good: 4, evil: 2 },
  7: { good: 4, evil: 3 },
  8: { good: 5, evil: 3 },
  9: { good: 6, evil: 3 },
  10: { good: 6, evil: 4 },
  11: { good: 7, evil: 4 },
  12: { good: 8, evil: 4 }
};

const MIN_PLAYERS = 5;
const MAX_PLAYERS = 12;

// The quest ladder for a given party size. Clamped, so an out-of-range count
// (a lobby still filling up) still yields a usable table rather than undefined.
function questConfigFor(playerCount) {
  const n = Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, playerCount || MIN_PLAYERS));
  return {
    sizes: [...QUEST_SIZES_BY_PLAYERS[n]],
    failRequirements: [...(n >= 7 ? QUEST_FAIL_REQUIREMENTS_LARGE : QUEST_FAIL_REQUIREMENTS_SMALL)]
  };
}

// ============ Utility Functions ============

function generateCode(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

function generatePlayerId() {
  // Works in both Node.js and Cloudflare Workers
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return 'p_' + crypto.randomUUID().replace(/-/g, '').substring(0, 16);
  }
  return 'p_' + Math.random().toString(36).substring(2, 18);
}

// Normalize a player name so that "the same name" is the same name across
// devices and keyboards: unify unicode forms (iOS composed é vs Android
// decomposed e+◌́), strip zero-width characters some keyboards insert, trim,
// collapse internal whitespace, and cap the length (matches the UI's
// maxlength). Purely canonicalization — emoji and any visible characters are
// left alone. Used everywhere a name is stored or compared.
function normalizeName(name) {
  return String(name || '')
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 20);
}

function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function isEvil(role) {
  return EVIL_ROLES.includes(role);
}

// ============ Role Assignment ============

function assignRoles(playerCount) {
  const composition = TEAM_COMPOSITION[playerCount]
    || TEAM_COMPOSITION[Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, playerCount))];
  const roles = [];
  
  // Always include special roles
  roles.push(ROLES.SAMUEL);  // Good
  roles.push(ROLES.DAVID);   // Good
  roles.push(ROLES.SAUL);    // Evil
  roles.push(ROLES.PHINEHAS); // Evil
  
  let goodRemaining = composition.good - 2;  // Already added Samuel and David
  let evilRemaining = composition.evil - 2;  // Already added Saul and Phinehas
  
  // Add Doeg if we have room for evil
  if (evilRemaining > 0) {
    roles.push(ROLES.DOEG);
    evilRemaining--;
  }
  
  // Fill remaining evil with Sheep
  for (let i = 0; i < evilRemaining; i++) {
    roles.push(ROLES.SHEEP);
  }
  
  // Fill remaining good with Mighty Men
  for (let i = 0; i < goodRemaining; i++) {
    roles.push(ROLES.MIGHTY_MAN);
  }
  
  return shuffleArray(roles);
}

// ============ Player Knowledge ============

function getPlayerKnowledge(game, playerId) {
  const player = game.players.find(p => p.id === playerId);
  if (!player || !player.role) return null;
  
  const knowledge = {
    role: player.role,
    isEvil: isEvil(player.role),
    sees: []
  };
  
  switch (player.role) {
    case ROLES.SAMUEL:
      // Sees all evil EXCEPT Saul
      knowledge.sees = game.players
        .filter(p => isEvil(p.role) && p.role !== ROLES.SAUL)
        .map(p => ({ id: p.id, name: p.name, label: 'Evil' }));
      break;
      
    case ROLES.DAVID:
      // Sees Samuel and Phinehas but can't tell them apart
      knowledge.sees = game.players
        .filter(p => p.role === ROLES.SAMUEL || p.role === ROLES.PHINEHAS)
        .map(p => ({ id: p.id, name: p.name, label: 'Samuel or Phinehas' }));
      break;
      
    case ROLES.SAUL:
    case ROLES.PHINEHAS:
    case ROLES.SHEEP:
      // Evil players (except Doeg) see all other evil players except Doeg
      knowledge.sees = game.players
        .filter(p => p.id !== playerId && isEvil(p.role) && p.role !== ROLES.DOEG)
        .map(p => ({ id: p.id, name: p.name, label: 'Evil Ally' }));
      break;
      
    case ROLES.DOEG:
      // Knows nothing about other evil
      knowledge.sees = [];
      break;
      
    case ROLES.MIGHTY_MAN:
      // Knows nothing
      knowledge.sees = [];
      break;
  }
  
  return knowledge;
}

// ============ Game State Creation ============

function createGame(hostName) {
  const gameCode = generateCode();
  const hostId = generatePlayerId();
  
  return {
    code: gameCode,
    phase: GAME_PHASES.LOBBY,
    hostId: hostId,
    players: [{
      id: hostId,
      name: hostName,
      role: null,
      isHost: true,
      connected: true,
      lastSeen: Date.now()
    }],
    currentQuest: 0,
    questResults: [],  // Array of { success: boolean, failCount: number }
    leaderIndex: 0,
    proposedTeam: [],
    votes: {},  // playerId -> boolean (true = approve)
    questVotes: {},  // playerId -> boolean (true = success)
    rejectCount: 0,  // Consecutive rejected teams
    // Every team vote once all ballots are in, in order:
    // { quest, leaderId, team, votes, approved, approveCount, rejectCount }
    proposalHistory: [],
    assassinationTarget: null,
    winner: null,  // 'good' or 'evil'
    winReason: null,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
}

// ============ Public State (what clients can see) ============

function getPublicGameState(game, playerId) {
  const player = game.players.find(p => p.id === playerId);
  const isInGame = !!player;
  
  const publicState = {
    code: game.code,
    phase: game.phase,
    playerCount: game.players.length,
    // How many good/evil for each supported player count, so the lobby can
    // show "what happens as more people join" without duplicating this table
    // client-side (it's the single source of truth used by assignRoles()).
    teamComposition: TEAM_COMPOSITION,
    players: game.players.map(p => ({
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      connected: p.connected,
      // Only show roles in game over phase
      role: game.phase === GAME_PHASES.GAME_OVER ? p.role : undefined
    })),
    currentQuest: game.currentQuest,
    questResults: game.questResults,
    // Effective ladder for this game (set at start() from the party size).
    // Before the game starts there is no locked-in ladder, so preview the one
    // the CURRENT lobby size would get — it tracks players joining and leaving.
    questSizes: game.questSizes || questConfigFor(game.players.length).sizes,
    // A started game always has its own thresholds EXCEPT a legacy one persisted
    // before they existed — those keep the flat rule they began under, so the
    // on-screen explanation matches what the engine will actually enforce.
    questFailRequirements: game.questFailRequirements
      || (game.phase === GAME_PHASES.LOBBY
        ? questConfigFor(game.players.length).failRequirements
        : LEGACY_QUEST_FAIL_REQUIREMENTS),
    leaderIndex: game.leaderIndex,
    leaderName: game.players[game.leaderIndex]?.name,
    proposedTeam: game.proposedTeam,
    rejectCount: game.rejectCount,
    // Completed team votes only — the same approve/reject ballots everyone sees
    // on the vote-result screen, kept so a quest can be looked back on. A vote
    // still in progress never appears here. Games persisted before this field
    // existed simply have no history.
    proposalHistory: game.proposalHistory || [],
    winner: game.winner,
    winReason: game.winReason
  };

  // Game over: reveal who Saul struck, so the table can see it on the final
  // screen instead of having to ask him. Null unless the game actually reached
  // the assassination (evil winning three quests ends it before then).
  if (game.phase === GAME_PHASES.GAME_OVER && game.assassinationTarget) {
    publicState.assassinationTarget = game.assassinationTarget;
  }
  
  // Add player-specific info
  if (isInGame) {
    publicState.myId = playerId;
    publicState.myName = player.name;
    publicState.isHost = player.isHost;
    publicState.isLeader = game.players[game.leaderIndex]?.id === playerId;
    publicState.isOnTeam = game.proposedTeam.includes(playerId);
    
    // Show who has voted (but not what they voted)
    if (game.phase === GAME_PHASES.TEAM_VOTE) {
      publicState.votedPlayers = Object.keys(game.votes);
      publicState.hasVoted = game.votes[playerId] !== undefined;
    }
    
    // Vote result phase - show how everyone voted
    if (game.phase === GAME_PHASES.VOTE_RESULT) {
      publicState.lastVoteResult = game.lastVoteResult;
      // Include player names with their votes
      publicState.voteDetails = game.players.map(p => ({
        id: p.id,
        name: p.name,
        approved: game.lastVoteResult.votes[p.id]
      }));
      publicState.isHost = player.isHost;
    }
    
    // Show who has submitted quest vote
    if (game.phase === GAME_PHASES.QUEST) {
      publicState.questVotedPlayers = Object.keys(game.questVotes);
      publicState.hasQuestVoted = game.questVotes[playerId] !== undefined;
    }
    
    // Assassination phase - show to Saul
    if (game.phase === GAME_PHASES.ASSASSINATION) {
      const isSaul = player.role === ROLES.SAUL;
      publicState.isSaul = isSaul;
      publicState.assassinationReady = game.assassinationTarget !== null;
    }
    
    // Quest result phase
    if (game.phase === GAME_PHASES.QUEST_RESULT) {
      const lastResult = game.questResults[game.questResults.length - 1];
      publicState.lastQuestResult = lastResult;
      publicState.isHost = player.isHost;
    }
  }
  
  return publicState;
}

// ============ Game Actions ============
// Each action validates input, modifies game state, and returns result
// These are pure functions that don't touch storage

const GameActions = {
  // Mark the game as changed.
  _touch(game) {
    game.updatedAt = Date.now();
  },
  
  // Join an existing game
  join(game, playerName) {
    playerName = normalizeName(playerName);
    if (!playerName) {
      throw new Error('Name is required');
    }

    if (game.phase !== GAME_PHASES.LOBBY) {
      throw new Error('Game has already started');
    }

    if (game.players.length >= MAX_PLAYERS) {
      throw new Error('Game is full');
    }

    if (game.players.some(p => p.name.toLowerCase() === playerName.toLowerCase())) {
      throw new Error('Name already taken');
    }
    
    const newPlayerId = generatePlayerId();
    game.players.push({
      id: newPlayerId,
      name: playerName,
      role: null,
      isHost: false,
      connected: true,
      lastSeen: Date.now()
    });
    this._touch(game);
    
    return { playerId: newPlayerId };
  },
  
  // Rejoin after disconnect
  rejoin(game, playerId) {
    const player = game.players.find(p => p.id === playerId);
    if (!player) {
      throw new Error('Player not found in this game');
    }

    player.connected = true;
    player.lastSeen = Date.now();
    this._touch(game);

    return { playerName: player.name };
  },

  // Leave the game (lobby only — mid-game the roster is load-bearing).
  leave(game, playerId) {
    if (game.phase !== GAME_PHASES.LOBBY) {
      throw new Error('Can only leave during the lobby');
    }
    const idx = game.players.findIndex(p => p.id === playerId);
    if (idx === -1) throw new Error('Player not found');
    if (game.players[idx].isHost) throw new Error('The host cannot leave the game');
    game.players.splice(idx, 1);
    this._touch(game);
    return { removedId: playerId };
  },

  // Host removes another player (lobby only).
  kick(game, playerId, targetId) {
    if (game.phase !== GAME_PHASES.LOBBY) {
      throw new Error('Can only remove players during the lobby');
    }
    const host = game.players.find(p => p.id === playerId);
    if (!host || !host.isHost) throw new Error('Only the host can remove players');
    const idx = game.players.findIndex(p => p.id === targetId);
    if (idx === -1) throw new Error('Player not found');
    if (game.players[idx].isHost) throw new Error('The host cannot be removed');
    game.players.splice(idx, 1);
    this._touch(game);
    return { removedId: targetId };
  },
  
  // Start the game (host only)
  start(game, playerId) {
    const player = game.players.find(p => p.id === playerId);
    if (!player || !player.isHost) {
      throw new Error('Only the host can start the game');
    }
    
    if (game.phase !== GAME_PHASES.LOBBY) {
      throw new Error('Game has already started');
    }
    
    if (game.players.length < MIN_PLAYERS) {
      throw new Error(`Need at least ${MIN_PLAYERS} players to start`);
    }
    
    // Assign roles
    const roles = assignRoles(game.players.length);
    game.players.forEach((p, i) => {
      p.role = roles[i];
    });

    // Lock in this game's quest ladder now that the player count is fixed.
    // Both the sizes and the Fail thresholds depend on the party size (Avalon's
    // table), so they are resolved once here and used for the rest of the game.
    const { sizes, failRequirements } = questConfigFor(game.players.length);

    // Defensive backstop only: a quest may never require the WHOLE table, so
    // there's always someone left off and the leader has a genuine choice.
    // Every row of the real table already clears this by a wide margin (it is
    // implied by questSize <= goodCount), so this cap is inert — it exists to
    // stop a future bad edit to the table from producing an unplayable game.
    const maxTeamSize = game.players.length - 1;
    game.questSizes = sizes.map(size => Math.min(size, maxTeamSize));
    game.questFailRequirements = failRequirements;

    // Randomize leader
    game.leaderIndex = Math.floor(Math.random() * game.players.length);
    game.phase = GAME_PHASES.TEAM_SELECTION;
    this._touch(game);

    return { success: true };
  },
  
  // Propose a team for the quest (leader only)
  propose(game, playerId, team) {
    if (game.phase !== GAME_PHASES.TEAM_SELECTION) {
      throw new Error('Not in team selection phase');
    }
    
    if (game.players[game.leaderIndex]?.id !== playerId) {
      throw new Error('Only the leader can propose a team');
    }
    
    const questSize = (game.questSizes || QUEST_SIZES)[game.currentQuest];
    if (team.length !== questSize) {
      throw new Error(`Team must have exactly ${questSize} players`);
    }
    
    // Validate all team members exist
    for (const memberId of team) {
      if (!game.players.some(p => p.id === memberId)) {
        throw new Error('Invalid team member');
      }
    }
    
    game.proposedTeam = team;
    game.votes = {};
    game.phase = GAME_PHASES.TEAM_VOTE;
    this._touch(game);
    
    return { success: true };
  },
  
  // Vote on proposed team
  vote(game, playerId, approve) {
    if (game.phase !== GAME_PHASES.TEAM_VOTE) {
      throw new Error(`Not in voting phase (current phase: ${game.phase})`);
    }
    
    if (!game.players.some(p => p.id === playerId)) {
      throw new Error('Player not found');
    }
    
    if (game.votes[playerId] !== undefined) {
      throw new Error('Already voted');
    }
    
    game.votes[playerId] = !!approve;
    this._touch(game);
    
    // Check if all votes are in
    if (Object.keys(game.votes).length === game.players.length) {
      const approveCount = Object.values(game.votes).filter(v => v).length;
      const rejectCount = game.players.length - approveCount;
      const approved = approveCount > game.players.length / 2;
      
      // Store the vote result for display
      game.lastVoteResult = {
        approved: approved,
        approveCount: approveCount,
        rejectCount: rejectCount,
        votes: { ...game.votes },
        team: [...game.proposedTeam]
      };

      if (!game.proposalHistory) game.proposalHistory = [];
      game.proposalHistory.push({
        quest: game.currentQuest,
        leaderId: game.players[game.leaderIndex]?.id,
        team: [...game.proposedTeam],
        votes: { ...game.votes },
        approved,
        approveCount,
        rejectCount
      });
      
      game.phase = GAME_PHASES.VOTE_RESULT;
    }
    
    return { success: true };
  },
  
  // Continue from vote result phase (host only)
  continueFromVote(game, playerId) {
    if (game.phase !== GAME_PHASES.VOTE_RESULT) {
      throw new Error('Not in vote result phase');
    }
    
    const player = game.players.find(p => p.id === playerId);
    if (!player || !player.isHost) {
      throw new Error('Only the host can continue');
    }
    
    const approved = game.lastVoteResult.approved;
    
    if (approved) {
      game.questVotes = {};
      game.phase = GAME_PHASES.QUEST;
      game.rejectCount = 0;
    } else {
      game.rejectCount++;
      
      if (game.rejectCount >= 5) {
        game.phase = GAME_PHASES.GAME_OVER;
        game.winner = 'evil';
        game.winReason = 'Five consecutive team proposals were rejected';
      } else {
        game.leaderIndex = (game.leaderIndex + 1) % game.players.length;
        game.proposedTeam = [];
        game.votes = {};
        game.phase = GAME_PHASES.TEAM_SELECTION;
      }
    }
    
    this._touch(game);
    return { success: true };
  },
  
  // Submit quest vote (pass/fail)
  questVote(game, playerId, success) {
    if (game.phase !== GAME_PHASES.QUEST) {
      throw new Error('Not in quest phase');
    }
    
    if (!game.proposedTeam.includes(playerId)) {
      throw new Error('You are not on this quest');
    }
    
    const player = game.players.find(p => p.id === playerId);
    
    // Good players must vote success
    if (!isEvil(player.role) && !success) {
      throw new Error('Good players must support the quest');
    }
    
    if (game.questVotes[playerId] !== undefined) {
      throw new Error('Already submitted quest vote');
    }
    
    game.questVotes[playerId] = !!success;
    this._touch(game);
    
    let questComplete = false;
    let questResult = null;
    
    // Check if all quest votes are in
    if (Object.keys(game.questVotes).length === game.proposedTeam.length) {
      const failCount = Object.values(game.questVotes).filter(v => !v).length;
      const successCount = Object.values(game.questVotes).filter(v => v).length;
      const failsRequired = (game.questFailRequirements || LEGACY_QUEST_FAIL_REQUIREMENTS)[game.currentQuest];
      const questSuccess = failCount < failsRequired;
      
      questResult = {
        success: questSuccess,
        failCount: failCount,
        successCount: successCount,
        team: [...game.proposedTeam]
      };
      
      game.questResults.push(questResult);
      game.phase = GAME_PHASES.QUEST_RESULT;
      questComplete = true;
    }
    
    return { success: true, questComplete, questResult };
  },
  
  // Continue from quest result phase (host only)
  continueFromQuest(game, playerId) {
    if (game.phase !== GAME_PHASES.QUEST_RESULT) {
      throw new Error('Not in quest result phase');
    }
    
    const player = game.players.find(p => p.id === playerId);
    if (!player || !player.isHost) {
      throw new Error('Only the host can continue');
    }
    
    // Determine next phase based on results
    const goodWins = game.questResults.filter(r => r.success).length;
    const evilWins = game.questResults.filter(r => !r.success).length;
    
    if (goodWins >= 3) {
      game.phase = GAME_PHASES.ASSASSINATION;
    } else if (evilWins >= 3) {
      game.phase = GAME_PHASES.GAME_OVER;
      game.winner = 'evil';
      game.winReason = 'Three quests failed';
    } else {
      game.currentQuest++;
      game.leaderIndex = (game.leaderIndex + 1) % game.players.length;
      game.proposedTeam = [];
      game.votes = {};
      game.questVotes = {};
      game.phase = GAME_PHASES.TEAM_SELECTION;
    }
    
    this._touch(game);
    return { success: true };
  },
  
  // Assassination attempt (Saul only)
  assassinate(game, playerId, targetId) {
    if (game.phase !== GAME_PHASES.ASSASSINATION) {
      throw new Error('Not in assassination phase');
    }
    
    const player = game.players.find(p => p.id === playerId);
    if (!player || player.role !== ROLES.SAUL) {
      throw new Error('Only Saul can assassinate');
    }
    
    const target = game.players.find(p => p.id === targetId);
    if (!target) {
      throw new Error('Target not found');
    }
    
    game.assassinationTarget = targetId;
    
    if (target.role === ROLES.SAMUEL) {
      game.winner = 'evil';
      game.winReason = 'Saul correctly identified and eliminated Samuel';
    } else {
      game.winner = 'good';
      game.winReason = 'Samuel survived the assassination attempt';
    }
    
    game.phase = GAME_PHASES.GAME_OVER;
    this._touch(game);
    
    return { success: true };
  }
};

// ============ Exports (ES module — imported by the Durable Object) ============

export {
  GAME_PHASES,
  ROLES,
  GOOD_ROLES,
  EVIL_ROLES,
  QUEST_SIZES,
  QUEST_FAIL_REQUIREMENTS,
  LEGACY_QUEST_FAIL_REQUIREMENTS,
  QUEST_SIZES_BY_PLAYERS,
  questConfigFor,
  TEAM_COMPOSITION,
  MIN_PLAYERS,
  MAX_PLAYERS,
  generateCode,
  generatePlayerId,
  normalizeName,
  shuffleArray,
  isEvil,
  assignRoles,
  getPlayerKnowledge,
  createGame,
  getPublicGameState,
  GameActions
};
