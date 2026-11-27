/* global io */
const socket = io();
const app = document.getElementById('app');

let state = null;          // latest state from server
let roomCode = null;       // room we're in (or trying to join)
let cardHidden = true;     // secret card blur
let lastPhaseKey = '';
const params = new URLSearchParams(location.search);
const urlRoom = (params.get('room') || '').toUpperCase().slice(0, 4);

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  // sessionStorage so two tabs on one device can be two players
  sget(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  sset(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
  sdel(k) { try { sessionStorage.removeItem(k); } catch {} },
};

// ---------- utils ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#ff9eb1', '#ffd27a', '#8ce9c0', '#8fd0ff', '#c3a6ff', '#ffb38a', '#a5f0f0', '#f6a6e7', '#d7f28a', '#b9c4ff'];
function colorFor(id) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }
const avatar = (p) => `<span class="avatar" style="background:${colorFor(p.id)}">${esc(p.name[0]?.toUpperCase() || '?')}</span>`;

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

function emit(event, data = {}) {
  return new Promise((resolve) => {
    socket.emit(event, data, (res = {}) => {
      if (res.error) toast(res.error);
      resolve(res);
    });
  });
}

const shareLink = (code) => `${location.origin}${location.pathname}?room=${code}`;

// ---------- connection ----------
function enterRoom(code, playerId) {
  roomCode = code;
  store.sset(`imposter:${code}`, playerId);
  history.replaceState(null, '', `?room=${code}`);
}

socket.on('connect', () => {
  // Re-attach after a refresh or network blip.
  const code = roomCode || urlRoom;
  const pid = code && store.sget(`imposter:${code}`);
  if (code && pid) {
    emit('join', { code, playerId: pid }).then((res) => {
      if (res.error) { store.sdel(`imposter:${code}`); roomCode = null; state = null; render(); }
      else roomCode = res.code;
    });
  }
});
socket.on('disconnect', () => toast('Connection lost — reconnecting…'));
socket.on('state', (s) => {
  const key = s.phase + ':' + (s.game?.round ?? '');
  if (key !== lastPhaseKey && s.phase === 'clues' && s.game?.round === 1) cardHidden = true;
  lastPhaseKey = key;
  state = s;
  render();
});
socket.on('kicked', () => {
  toast('You were removed from the room.');
  store.sdel(`imposter:${roomCode}`);
  roomCode = null; state = null;
  history.replaceState(null, '', location.pathname);
  render();
});

// ---------- rendering ----------
function render() {
  // Preserve typing + focus across re-renders.
  const keep = {};
  app.querySelectorAll('[data-keep]').forEach((el) => (keep[el.dataset.keep] = el.value));
  const active = document.activeElement?.dataset?.keep;

  app.innerHTML = !state ? homeView() : state.phase === 'lobby' ? lobbyView() : gameView();

  app.querySelectorAll('[data-keep]').forEach((el) => {
    if (keep[el.dataset.keep] != null) el.value = keep[el.dataset.keep];
  });
  if (active) app.querySelector(`[data-keep="${active}"]`)?.focus();
}

function homeView() {
  const name = esc(store.get('imposter:name') || '');
  const joining = !!urlRoom;
  return `
    <div class="logo">
      <span class="emoji">🕵️</span>
      <h1>Imposter</h1>
      <p>Everyone gets the secret word — except one.</p>
    </div>
    <div class="card stack">
      <label class="small muted" for="name">Your name</label>
      <input id="name" data-keep="name" maxlength="20" placeholder="e.g. Priya" value="${name}" autocomplete="nickname" />
      ${joining ? `
        <input id="code" data-keep="code" class="code" maxlength="4" value="${esc(urlRoom)}" />
        <button class="block" data-action="join">Join room</button>
        <div class="divider">or</div>
        <button class="block ghost" data-action="create">Create a new room</button>
      ` : `
        <button class="block" data-action="create">Create a room</button>
        <div class="divider">or join with a code</div>
        <div class="row">
          <input id="code" data-keep="code" class="code grow" maxlength="4" placeholder="ABCD" />
          <button class="ghost" data-action="join">Join</button>
        </div>
      `}
    </div>
    <div class="card" style="margin-top:16px">
      <h2>How to play</h2>
      <ol class="rules">
        <li>Everyone gets the same secret word — except the <b>imposter</b>, who only learns the theme.</li>
        <li>Take turns giving a one-word clue. Two clue rounds, then everyone votes.</li>
        <li>Vote out the imposter and the crew wins… unless the imposter guesses the word.</li>
        <li>Vote out an innocent and play another round. If only two players remain, the imposter wins.</li>
      </ol>
    </div>`;
}

function lobbyView() {
  const isHost = state.hostId === state.you;
  const online = state.players.filter((p) => p.connected).length;
  const link = shareLink(state.code);
  return `
    <div class="topbar">
      <div><h3>Room</h3><div class="roomcode">${esc(state.code)}</div></div>
      <button class="link" data-action="leave">Leave</button>
    </div>
    <div class="card stack">
      <div>
        <h2>Invite friends</h2>
        <p class="muted small">Share this link — anyone with it can join.</p>
        <div class="share">
          <input readonly value="${esc(link)}" onclick="this.select()" />
          <button class="ghost" data-action="copy">Copy</button>
        </div>
      </div>
      <div>
        <h2>Players <span class="pill">${online}</span></h2>
        <ul class="players">
          ${state.players.map((p) => `
            <li class="${p.connected ? '' : 'off'}">
              ${avatar(p)}
              <span class="name">${esc(p.name)}${p.id === state.you ? ' <span class="muted small">(you)</span>' : ''}</span>
              ${p.id === state.hostId ? '<span class="pill">host</span>' : ''}
              ${isHost && p.id !== state.you ? `<button class="link" data-action="kick" data-id="${p.id}" title="Remove">✕</button>` : ''}
            </li>`).join('')}
        </ul>
      </div>
      <div>
        <h2>Theme</h2>
        ${isHost ? `
          <select data-action="theme">
            ${['Random', ...state.themes].map((t) => `<option ${t === state.theme ? 'selected' : ''}>${esc(t)}</option>`).join('')}
          </select>` : `<p>${esc(state.theme)}</p>`}
      </div>
      ${isHost
        ? `<button class="block" data-action="start" ${online < state.minPlayers ? 'disabled' : ''}>
             ${online < state.minPlayers ? `Need ${state.minPlayers - online} more player${state.minPlayers - online > 1 ? 's' : ''}` : 'Start game'}
           </button>`
        : `<p class="center muted">Waiting for the host to start…</p>`}
    </div>`;
}

function gameView() {
  const g = state.game;
  const isHost = state.hostId === state.you;
  const me = state.players.find((p) => p.id === state.you);
  const byId = Object.fromEntries(state.players.map((p) => [p.id, p]));
  const name = (id) => esc(byId[id]?.name ?? '?');
  const inGamePlayers = state.players.filter((p) => p.inGame);

  // --- secret card
  let card;
  if (g.role === 'spectator') {
    card = `<div class="secret"><div class="label">Spectating</div><div class="big">👀</div><div class="tap">You joined mid-game. You'll play in the next one.</div></div>`;
  } else if (g.role === 'imposter') {
    card = `
      <div class="secret imposter ${cardHidden ? 'hidden' : ''}" data-action="card">
        <div class="reveal">
          <div class="label">You are the</div>
          <div class="big">IMPOSTER</div>
          <div>Theme: <b>${esc(g.theme)}</b></div>
        </div>
        <div class="tap">${cardHidden ? 'Tap to reveal your card' : 'Tap to hide'}</div>
      </div>`;
  } else {
    card = `
      <div class="secret ${cardHidden ? 'hidden' : ''}" data-action="card">
        <div class="reveal">
          <div class="label">The secret word is</div>
          <div class="big">${esc(g.word)}</div>
          <div class="small muted">Don't make it too obvious — the imposter is listening.</div>
        </div>
        <div class="tap">${cardHidden ? 'Tap to reveal your card' : 'Tap to hide'}</div>
      </div>`;
  }

  // --- phase panel
  let panel = '';
  const amAlive = me?.inGame && me?.alive;

  if (state.phase === 'clues') {
    const roundsLeft = g.voteAfterRound - g.round;
    const turnName = name(g.currentTurn);
    const myTurn = g.currentTurn === state.you;
    panel = `
      <div class="row" style="justify-content:space-between">
        <h2>Round ${g.round}</h2>
        <span class="pill">${roundsLeft === 0 ? 'Vote after this round' : `${roundsLeft} more round${roundsLeft > 1 ? 's' : ''} before voting`}</span>
      </div>
      ${myTurn ? `
        <div class="banner you">
          <b>Your turn!</b> Give a one-word clue.
          <form class="row" style="margin-top:10px" data-form="clue">
            <input class="grow" data-keep="clue" maxlength="40" placeholder="Your clue" autocomplete="off" />
            <button>Submit</button>
          </form>
        </div>` : `
        <div class="banner">Waiting for <b>${turnName}</b> to give a clue…
          ${isHost ? `<button class="link" data-action="skipTurn">Skip</button>` : ''}
        </div>`}`;
  } else if (state.phase === 'voting') {
    const voters = inGamePlayers.filter((p) => p.alive && p.connected);
    panel = `
      <h2>Vote: who is the imposter?</h2>
      <p class="muted small">${g.voted.length} of ${voters.length} voted. You can change your vote until everyone has voted.</p>
      ${amAlive ? `
        <div class="votes">
          ${inGamePlayers.filter((p) => p.alive && p.id !== state.you).map((p) => `
            <button class="${g.myVote === p.id ? 'mine' : ''}" data-action="vote" data-id="${p.id}">${avatar(p)}<span>${esc(p.name)}</span></button>`).join('')}
        </div>` : `<div class="banner">You're out — watching the vote.</div>`}
      ${isHost && g.voted.length ? `<button class="link" data-action="closeVoting">Close voting now</button>` : ''}`;
  } else if (state.phase === 'result') {
    const v = g.lastVote;
    panel = `
      <div class="banner ${v.tie ? '' : 'bad'}">
        ${v.tie
          ? `<b>It's a tie!</b> Nobody was voted out.`
          : v.outId === state.you
            ? `<b>You</b> were voted out… but you weren't the imposter. 😬 You can keep watching.`
            : `<b>${name(v.outId)}</b> was voted out… and was <b>not</b> the imposter. 😬`}
        <div class="small muted" style="margin-top:6px">${tallyText(v, name)}</div>
      </div>
      <p>The imposter is still among you. One more clue round, then vote again.</p>
      ${isHost ? `<button class="block" data-action="nextRound">Next round</button>` : `<p class="muted center">Waiting for the host…</p>`}`;
  } else if (state.phase === 'guess') {
    const imp = g.imposterId === state.you;
    panel = `
      <div class="banner good"><b>${name(g.imposterId)}</b> was the imposter! 🎯
        <div class="small muted" style="margin-top:6px">${tallyText(g.lastVote, name)}</div>
      </div>
      ${imp ? `
        <div class="banner you">
          <b>Last chance!</b> Guess the secret word to steal the win.
          <form class="row" style="margin-top:10px" data-form="guess">
            <input class="grow" data-keep="guess" maxlength="40" placeholder="The word is…" autocomplete="off" />
            <button>Guess</button>
          </form>
        </div>` : `
        <div class="banner">Waiting for <b>${name(g.imposterId)}</b> to guess the word…
          ${isHost ? `<button class="link" data-action="skipGuess">End without guess</button>` : ''}
        </div>`}`;
  } else if (state.phase === 'over') {
    const r = g.result;
    const crewWon = r.winner === 'crew';
    const youWon = me?.inGame && (crewWon ? g.imposterId !== state.you : g.imposterId === state.you);
    const reason = {
      guessed: `${name(g.imposterId)} was caught but guessed the word <b>“${esc(g.guess?.text)}”</b> correctly!`,
      wrongguess: `${name(g.imposterId)} was caught and guessed “${esc(g.guess?.text)}” — wrong!`,
      noguess: `${name(g.imposterId)} was caught and didn't guess.`,
      survived: `${name(g.imposterId)} survived until only two players were left.`,
    }[r.reason];
    panel = `
      <div class="result-hero">
        <div class="emoji">${crewWon ? '🎉' : '🕵️'}</div>
        <h1>${crewWon ? 'Crew wins!' : 'Imposter wins!'}</h1>
        ${me?.inGame ? `<p class="pill ${youWon ? 'good' : 'hot'}">${youWon ? 'You won' : 'You lost'}</p>` : ''}
        <p style="margin-top:12px">${reason}</p>
        <p class="muted">The word was <b style="color:var(--text)">${esc(g.word)}</b> · Theme: ${esc(g.theme)}</p>
      </div>
      ${isHost ? `
        <div class="row">
          <button class="grow" data-action="start">Play again</button>
          <button class="ghost" data-action="backToLobby">Back to lobby</button>
        </div>` : `<p class="muted center">Waiting for the host to start the next game…</p>`}`;
  }

  // --- clue board
  const rounds = Array.from({ length: g.round }, (_, i) => i + 1);
  const board = `
    <div class="board-wrap">
      <table class="board">
        <thead><tr><th>Player</th>${rounds.map((r) => `<th>R${r}</th>`).join('')}</tr></thead>
        <tbody>
          ${inGamePlayers.map((p) => `
            <tr>
              <td class="who">${esc(p.name)}${!p.alive ? ' <span class="pill">out</span>' : ''}${g.imposterId === p.id ? ' <span class="pill hot">imposter</span>' : ''}</td>
              ${rounds.map((r) => {
                const c = g.clues.find((c) => c.round === r && c.playerId === p.id);
                if (!c) return '<td></td>';
                return `<td>${c.text == null ? '<span class="chip skip">skipped</span>' : `<span class="chip">${esc(c.text)}</span>`}</td>`;
              }).join('')}
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;

  // --- player list
  const players = `
    <ul class="players">
      ${state.players.map((p) => {
        const cls = [!p.connected && 'off', p.inGame && !p.alive && 'dead', g.currentTurn === p.id && 'turn'].filter(Boolean).join(' ');
        let tag = '';
        if (state.phase === 'voting' && p.inGame && p.alive) tag = g.voted.includes(p.id) ? '<span class="pill good">voted</span>' : '<span class="pill">thinking</span>';
        if (g.currentTurn === p.id) tag = '<span class="pill hot">clue</span>';
        if (!p.inGame) tag = '<span class="pill">spectator</span>';
        if (!p.connected) tag = '<span class="pill">offline</span>';
        return `<li class="${cls}">${avatar(p)}<span class="name">${esc(p.name)}${p.id === state.you ? ' <span class="muted small">(you)</span>' : ''}</span>${p.id === state.hostId ? '<span class="pill">host</span>' : ''}${tag}</li>`;
      }).join('')}
    </ul>`;

  return `
    <div class="topbar">
      <div><h3>Room</h3><div class="roomcode">${esc(state.code)}</div></div>
      <div class="row">
        <button class="link" data-action="copy">Copy link</button>
        <button class="link" data-action="leave">Leave</button>
      </div>
    </div>
    <div class="stack">
      ${state.phase === 'over' ? '' : card}
      <div class="card">${panel}</div>
      ${g.round ? `<div class="card"><h2>Clues</h2>${board}</div>` : ''}
      <div class="card"><h2>Players</h2>${players}</div>
    </div>`;
}

function tallyText(v, name) {
  const parts = Object.entries(v.tally).sort((a, b) => b[1] - a[1]).map(([id, n]) => `${name(id)}: ${n}`);
  return parts.length ? `Votes — ${parts.join(' · ')}` : '';
}

// ---------- actions ----------
async function createOrJoin(kind) {
  const name = document.getElementById('name').value.trim();
  if (!name) return toast('Enter your name first.');
  store.set('imposter:name', name);
  if (kind === 'create') {
    const res = await emit('create', { name });
    if (res.code) enterRoom(res.code, res.playerId);
  } else {
    const code = document.getElementById('code').value.trim().toUpperCase();
    if (code.length !== 4) return toast('Room codes are 4 letters.');
    const res = await emit('join', { code, name, playerId: store.sget(`imposter:${code}`) });
    if (res.code) enterRoom(res.code, res.playerId);
  }
}

app.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'SELECT') return;
  const a = el.dataset.action;
  if (a === 'create' || a === 'join') return createOrJoin(a);
  if (a === 'card') { cardHidden = !cardHidden; return render(); }
  if (a === 'copy') {
    const link = shareLink(state.code);
    try { await navigator.clipboard.writeText(link); toast('Link copied!'); }
    catch { prompt('Copy this link:', link); }
    return;
  }
  if (a === 'vote') return emit('vote', { targetId: el.dataset.id });
  if (a === 'kick') return emit('kick', { playerId: el.dataset.id });
  if (a === 'leave') {
    if (state?.phase !== 'lobby' && state?.phase !== 'over' && !confirm('Leave this game?')) return;
    socket.emit('leave');
    store.sdel(`imposter:${roomCode}`);
    roomCode = null; state = null;
    history.replaceState(null, '', location.pathname);
    return render();
  }
  if (['start', 'skipTurn', 'closeVoting', 'nextRound', 'skipGuess', 'backToLobby'].includes(a)) return emit(a);
});

app.addEventListener('change', (e) => {
  if (e.target.dataset.action === 'theme') emit('setTheme', { theme: e.target.value });
});

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target.dataset.form;
  const input = e.target.querySelector('input');
  const text = input.value.trim();
  if (!text) return;
  const res = await emit(form, { text });
  if (res.ok) input.value = '';
});

app.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.target.id === 'name' || e.target.id === 'code') && !state) {
    createOrJoin(urlRoom || e.target.id === 'code' ? 'join' : 'create');
  }
});

render();
