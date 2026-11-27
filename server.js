const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const THEMES = require('./words');

const PORT = process.env.PORT || 3000;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 16;
const FIRST_VOTE_AFTER_ROUND = 2; // two compulsory clue rounds before the first vote

const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingTimeout: 30000 });

// Serve the page files from ./public, or from the main folder if they were uploaded there.
const fs = require('fs');
const PUBLIC_DIR = fs.existsSync(path.join(__dirname, 'public', 'index.html')) ? path.join(__dirname, 'public') : __dirname;
const PAGE_FILES = { '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css', '/client.js': 'client.js' };
for (const [route, file] of Object.entries(PAGE_FILES)) {
  app.get(route, (_req, res) => res.sendFile(path.join(PUBLIC_DIR, file)));
}
app.get('/healthz', (_req, res) => res.send('ok'));

/** code -> room */
const rooms = new Map();

// ---------- helpers ----------
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const normalize = (s) =>
  String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do {
    code = Array.from({ length: 4 }, () => pick(letters)).join('');
  } while (rooms.has(code));
  return code;
}

const findPlayer = (room, id) => room.players.find((p) => p.id === id);
const alive = (room) => room.players.filter((p) => p.inGame && p.alive);

// ---------- state sent to each client ----------
function viewFor(room, viewer) {
  const g = room.game;
  const view = {
    code: room.code,
    you: viewer.id,
    hostId: room.hostId,
    phase: room.phase,
    theme: room.theme,
    themes: Object.keys(THEMES),
    minPlayers: MIN_PLAYERS,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      connected: p.connected,
      inGame: p.inGame,
      alive: p.alive,
    })),
  };
  if (!g) return view;

  const revealAll = room.phase === 'over';
  const isImposter = viewer.id === g.imposterId;
  let role = 'spectator';
  if (viewer.inGame) role = isImposter ? 'imposter' : 'crew';

  view.game = {
    role,
    word: revealAll || role === 'crew' ? g.word : null,
    theme: revealAll || role === 'imposter' ? g.theme : null,
    round: g.round,
    voteAfterRound: g.voteAfterRound,
    roundOrder: g.roundOrder,
    currentTurn: room.phase === 'clues' ? g.roundOrder[g.turnIndex] ?? null : null,
    clues: g.clues,
    voted: Object.keys(g.votes),
    myVote: g.votes[viewer.id] ?? null,
    lastVote: g.lastVote,
    imposterId: revealAll || room.phase === 'guess' ? g.imposterId : null,
    guess: g.guess,
    result: g.result,
    voteHistory: g.voteHistory,
  };
  return view;
}

function broadcast(room) {
  room.lastActive = Date.now();
  for (const p of room.players) {
    if (p.connected && p.socketId) io.to(p.socketId).emit('state', viewFor(room, p));
  }
}

// ---------- game flow ----------
function startGame(room) {
  const eligible = room.players.filter((p) => p.connected);
  if (eligible.length < MIN_PLAYERS) return `Need at least ${MIN_PLAYERS} connected players.`;

  room.players = room.players.filter((p) => p.connected); // drop stale lobby entries
  for (const p of room.players) {
    p.inGame = true;
    p.alive = true;
  }

  const theme = room.theme === 'Random' ? pick(Object.keys(THEMES)) : room.theme;
  const options = THEMES[theme].filter((w) => w !== room.lastWord);
  const word = pick(options);
  room.lastWord = word;

  const imposter = pick(room.players);
  let order = shuffle(room.players.map((p) => p.id));
  // Avoid making the imposter speak first when possible.
  if (order[0] === imposter.id && order.length > 1) order.push(order.shift());

  room.game = {
    word,
    theme,
    imposterId: imposter.id,
    turnOrder: order,
    roundOrder: [],
    turnIndex: 0,
    round: 0,
    voteAfterRound: FIRST_VOTE_AFTER_ROUND,
    clues: [],
    votes: {},
    lastVote: null,
    voteHistory: [],
    guess: null,
    result: null,
  };
  beginRound(room);
  return null;
}

function beginRound(room) {
  const g = room.game;
  g.round += 1;
  const aliveIds = new Set(alive(room).map((p) => p.id));
  g.roundOrder = g.turnOrder.filter((id) => aliveIds.has(id));
  g.turnIndex = -1;
  room.phase = 'clues';
  advanceTurn(room);
}

/** Move to the next connected, alive player; end the round when everyone has gone. */
function advanceTurn(room) {
  const g = room.game;
  do {
    g.turnIndex += 1;
  } while (
    g.turnIndex < g.roundOrder.length &&
    !findPlayer(room, g.roundOrder[g.turnIndex])?.connected
  );
  if (g.turnIndex >= g.roundOrder.length) endRound(room);
}

function endRound(room) {
  const g = room.game;
  if (g.round >= g.voteAfterRound) {
    room.phase = 'voting';
    g.votes = {};
  } else {
    beginRound(room);
  }
}

function votingComplete(room) {
  const g = room.game;
  return alive(room)
    .filter((p) => p.connected)
    .every((p) => g.votes[p.id]);
}

function tallyVotes(room) {
  const g = room.game;
  const tally = {};
  for (const target of Object.values(g.votes)) tally[target] = (tally[target] || 0) + 1;
  const max = Math.max(0, ...Object.values(tally));
  const top = Object.keys(tally).filter((id) => tally[id] === max);

  const vote = { round: g.round, tally, votes: { ...g.votes }, outId: null, wasImposter: false, tie: false };
  if (top.length !== 1) {
    vote.tie = true;
  } else {
    vote.outId = top[0];
    vote.wasImposter = top[0] === g.imposterId;
    if (!vote.wasImposter) findPlayer(room, top[0]).alive = false;
  }
  g.lastVote = vote;
  g.voteHistory.push(vote);
  g.votes = {};

  if (vote.wasImposter) {
    room.phase = 'guess';
  } else if (alive(room).length <= 2) {
    // Only the imposter and one crew member left: the imposter can no longer be outvoted.
    room.phase = 'over';
    g.result = { winner: 'imposter', reason: 'survived' };
  } else {
    room.phase = 'result';
  }
}

function finishGuess(room, guessText) {
  const g = room.game;
  const correct = guessText != null && normalize(guessText) === normalize(g.word);
  g.guess = guessText == null ? null : { text: guessText, correct };
  g.result = correct
    ? { winner: 'imposter', reason: 'guessed' }
    : { winner: 'crew', reason: guessText == null ? 'noguess' : 'wrongguess' };
  room.phase = 'over';
}

function removeFromLobby(room, playerId) {
  room.players = room.players.filter((p) => p.id !== playerId);
  if (room.hostId === playerId) room.hostId = room.players.find((p) => p.connected)?.id ?? room.players[0]?.id;
  if (room.players.length === 0) rooms.delete(room.code);
}

function ensureHost(room) {
  const host = findPlayer(room, room.hostId);
  if (!host || !host.connected) {
    const next = room.players.find((p) => p.connected);
    if (next) room.hostId = next.id;
  }
}

// ---------- sockets ----------
io.on('connection', (socket) => {
  let room = null;
  let me = null;

  const attach = (r, p) => {
    room = r;
    me = p;
    p.socketId = socket.id;
    p.connected = true;
    socket.join(r.code);
  };

  socket.on('create', ({ name } = {}, ack) => {
    name = clean(name, 20);
    if (!name) return ack?.({ error: 'Enter your name.' });
    const code = makeCode();
    const r = { code, players: [], hostId: null, phase: 'lobby', theme: 'Random', game: null, lastWord: null, lastActive: Date.now() };
    const p = { id: newId(), name, connected: true, inGame: false, alive: false, socketId: null };
    r.players.push(p);
    r.hostId = p.id;
    rooms.set(code, r);
    attach(r, p);
    ack?.({ code, playerId: p.id });
    broadcast(r);
  });

  socket.on('join', ({ code, name, playerId } = {}, ack) => {
    code = clean(code, 4).toUpperCase();
    const r = rooms.get(code);
    if (!r) return ack?.({ error: 'Room not found. Check the code or create a new room.' });

    // Rejoin (page refresh / dropped connection)
    const existing = playerId && findPlayer(r, playerId);
    if (existing) {
      if (existing.socketId && existing.socketId !== socket.id) io.sockets.sockets.get(existing.socketId)?.disconnect(true);
      attach(r, existing);
      ensureHost(r);
      ack?.({ code, playerId: existing.id });
      return broadcast(r);
    }

    name = clean(name, 20);
    if (!name) return ack?.({ error: 'Enter your name.' });
    if (r.players.length >= MAX_PLAYERS) return ack?.({ error: 'Room is full.' });
    if (r.players.some((p) => p.connected && p.name.toLowerCase() === name.toLowerCase()))
      return ack?.({ error: 'That name is taken in this room.' });

    const p = { id: newId(), name, connected: true, inGame: false, alive: false, socketId: null };
    r.players.push(p);
    attach(r, p);
    ensureHost(r);
    ack?.({ code, playerId: p.id });
    broadcast(r);
  });

  const hostOnly = (fn) => (data, ack) => {
    if (!room || room.hostId !== me.id) return ack?.({ error: 'Only the host can do that.' });
    const err = fn(data || {});
    ack?.(err ? { error: err } : { ok: true });
    broadcast(room);
  };

  socket.on('setTheme', hostOnly(({ theme }) => {
    if (theme !== 'Random' && !THEMES[theme]) return 'Unknown theme.';
    room.theme = theme;
  }));

  socket.on('start', hostOnly(() => {
    if (!['lobby', 'over'].includes(room.phase)) return 'Game already running.';
    return startGame(room);
  }));

  socket.on('kick', hostOnly(({ playerId }) => {
    if (room.phase !== 'lobby' && room.phase !== 'over') return 'Can only remove players between games.';
    if (playerId === me.id) return 'You cannot remove yourself.';
    const p = findPlayer(room, playerId);
    if (!p) return 'Player not found.';
    if (p.socketId) io.to(p.socketId).emit('kicked');
    removeFromLobby(room, playerId);
  }));

  socket.on('skipTurn', hostOnly(() => {
    if (room.phase !== 'clues') return 'Not in a clue round.';
    room.game.clues.push({ round: room.game.round, playerId: room.game.roundOrder[room.game.turnIndex], text: null });
    advanceTurn(room);
  }));

  socket.on('closeVoting', hostOnly(() => {
    if (room.phase !== 'voting') return 'Not voting right now.';
    if (Object.keys(room.game.votes).length === 0) return 'Nobody has voted yet.';
    tallyVotes(room);
  }));

  socket.on('nextRound', hostOnly(() => {
    if (room.phase !== 'result') return 'Nothing to continue.';
    room.game.voteAfterRound = room.game.round + 1; // one more clue round, then vote again
    beginRound(room);
  }));

  socket.on('skipGuess', hostOnly(() => {
    if (room.phase !== 'guess') return 'Not in guessing phase.';
    finishGuess(room, null);
  }));

  socket.on('backToLobby', hostOnly(() => {
    room.phase = 'lobby';
    room.game = null;
    for (const p of room.players) {
      p.inGame = false;
      p.alive = false;
    }
  }));

  socket.on('clue', ({ text } = {}, ack) => {
    if (!room || room.phase !== 'clues') return ack?.({ error: 'Not accepting clues now.' });
    const g = room.game;
    if (g.roundOrder[g.turnIndex] !== me.id) return ack?.({ error: "It's not your turn." });
    text = clean(text, 40);
    if (!text) return ack?.({ error: 'Type a clue first.' });
    g.clues.push({ round: g.round, playerId: me.id, text });
    advanceTurn(room);
    ack?.({ ok: true });
    broadcast(room);
  });

  socket.on('vote', ({ targetId } = {}, ack) => {
    if (!room || room.phase !== 'voting') return ack?.({ error: 'Voting is not open.' });
    if (!me.inGame || !me.alive) return ack?.({ error: "You can't vote." });
    const target = findPlayer(room, targetId);
    if (!target || !target.inGame || !target.alive || target.id === me.id) return ack?.({ error: 'Invalid vote.' });
    room.game.votes[me.id] = target.id;
    if (votingComplete(room)) tallyVotes(room);
    ack?.({ ok: true });
    broadcast(room);
  });

  socket.on('guess', ({ text } = {}, ack) => {
    if (!room || room.phase !== 'guess') return ack?.({ error: 'Not guessing now.' });
    if (me.id !== room.game.imposterId) return ack?.({ error: 'Only the imposter can guess.' });
    text = clean(text, 40);
    if (!text) return ack?.({ error: 'Type your guess.' });
    finishGuess(room, text);
    ack?.({ ok: true });
    broadcast(room);
  });

  socket.on('leave', () => {
    if (!room) return;
    const r = room;
    if (r.phase === 'lobby' || r.phase === 'over' || !me.inGame) removeFromLobby(r, me.id);
    else {
      me.connected = false;
      me.socketId = null;
      onGone(r, me);
    }
    socket.leave(r.code);
    room = null;
    me = null;
    if (rooms.has(r.code)) broadcast(r);
  });

  socket.on('disconnect', () => {
    if (!room || !me || me.socketId !== socket.id) return;
    me.connected = false;
    me.socketId = null;
    const r = room;
    const p = me;
    if (r.phase === 'lobby' || !p.inGame) {
      // Give them a moment to refresh before dropping them from the lobby.
      setTimeout(() => {
        if (!p.connected && rooms.get(r.code) === r && (r.phase === 'lobby' || !p.inGame)) {
          removeFromLobby(r, p.id);
          if (rooms.has(r.code)) broadcast(r);
        }
      }, 30000);
    }
    onGone(r, p);
    broadcast(r);
  });

  function onGone(r, p) {
    ensureHost(r);
    if (r.phase === 'clues' && r.game.roundOrder[r.game.turnIndex] === p.id) advanceTurn(r);
    else if (r.phase === 'voting' && Object.keys(r.game.votes).length && votingComplete(r)) tallyVotes(r);
  }
});

// Clean up abandoned rooms.
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [code, r] of rooms) {
    if (!r.players.some((p) => p.connected) && r.lastActive < cutoff) rooms.delete(code);
  }
}, 5 * 60 * 1000);

server.listen(PORT, () => console.log(`Imposter running on http://localhost:${PORT}`));
