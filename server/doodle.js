// Doodle Night: draw and guess. Rooms live in memory (a restart closes them) and are separate from Blend In.
// There is no login; anyone on the network who has the code can join.
const crypto = require('crypto');
const express = require('express');
const WORDS = require('./doodle-words.json');

for (const [theme, min] of [['christmas', 150], ['general', 300]]) {
  const list = WORDS[theme];
  if (new Set(list.map(w => w.toLowerCase())).size !== list.length || list.length < min || list.some(w => !/^[A-Za-z -]{3,22}$/.test(w))) {
    throw new Error(`doodle-words.json: check the "${theme}" list`);
  }
}

const MAX_PLAYERS = 12, MAX_ROOMS = 100, TTL_MS = 3 * 60 * 60 * 1000, EMPTY_MS = 10 * 60 * 1000;
const CHOOSE_MS = 15000, REVEAL_MS = 6000, DRAWER_AWAY_MS = 15000, HOST_AWAY_MS = 60000;
const THEMES = ['christmas', 'general', 'mixed'], ROUNDS = [2, 3, 4, 5], SECONDS = [60, 80, 100, 120];
const COLORS = 12, SIZES = 4, MAX_STROKES = 1500, MAX_POINTS = 30000, MAX_OPS = 50, MAX_NUMBERS = 1000;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const newKey = () => crypto.randomBytes(16).toString('hex');
const newCode = () => Array.from({ length: 5 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
const cleanName = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
const simple = s => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
const online = p => !!p.stream;
const find = (room, id) => room.players.find(p => p.id === id);

/* ---- Sending ---- */
function write(player, text) {
  const res = player.stream;
  if (!res) return;
  if (res.writableLength > 1024 * 1024) { res.destroy(); return; }
  res.write(text);
}
const send = (player, data) => write(player, `data: ${JSON.stringify(data)}\n\n`);
const sendAll = (room, data, except) => room.players.forEach(p => { if (p.id !== except) send(p, data); });

function mask(room) {
  return room.word && [...room.word].map((c, i) => c === ' ' || c === '-' || room.shown.has(i) ? c : null);
}

// Each player only gets what they may see: the choices go to the drawer, the word to those who know it.
function view(room, me) {
  const drawer = me.id === room.drawerId;
  const inTurn = room.status === 'draw' || room.status === 'reveal';
  return {
    t: 'state', you: me.id, hostId: room.hostId, status: room.status, settings: room.settings,
    round: room.round, turnNo: room.turnNo, drawerId: room.drawerId,
    leftMs: room.endsAt ? Math.max(0, room.endsAt - Date.now()) : 0, totalMs: room.totalMs,
    mask: inTurn ? mask(room) : null,
    choices: room.status === 'choose' && drawer ? room.choices : undefined,
    word: room.status === 'reveal' || (room.status === 'draw' && (drawer || room.guessed.has(me.id))) ? room.word : undefined,
    players: room.players.map(p => ({ id: p.id, name: p.name, score: p.score, online: online(p), guessed: room.guessed.has(p.id), gained: p.gained }))
  };
}
const update = room => room.players.forEach(p => send(p, view(room, p)));

function addChat(room, item) {
  const entry = { id: ++room.chatId, ...item };
  room.chat.push(entry);
  if (room.chat.length > 50) room.chat.shift();
  sendAll(room, { t: 'chat', items: [entry] });
}
const canvas = room => ({ t: 'canvas', turnNo: room.turnNo, seq: room.lastSeq, strokes: room.strokes, cleared: room.cleared });

/* ---- Turns ---- */
function clearTimers(room) { room.timers.forEach(clearTimeout); room.timers = []; }
function later(room, ms, fn) { room.timers.push(setTimeout(fn, ms)); }
function phase(room, status, ms) {
  clearTimers(room);
  room.status = status;
  room.totalMs = ms;
  room.endsAt = ms ? Date.now() + ms : 0;
}
function clearDrawing(room) { room.strokes = []; room.cleared = null; room.points = 0; room.open = false; room.lastSeq = 0; }

function idle(room, status) {
  phase(room, status, 0);
  room.drawerId = null; room.word = null; room.choices = null; room.guessed = new Map();
  room.players.forEach(p => { p.gained = 0; });
  update(room);
}

function takeWords(room) {
  const { theme } = room.settings;
  const all = theme === 'mixed' ? [...new Set([...WORDS.christmas, ...WORDS.general])] : WORDS[theme];
  let pool = all.filter(w => !room.used.has(w));
  if (pool.length < 3) { room.used.clear(); pool = [...all]; }
  return Array.from({ length: 3 }, () => {
    const [word] = pool.splice(crypto.randomInt(pool.length), 1);
    room.used.add(word);
    return word;
  });
}

function nextTurn(room) {
  if (room.players.filter(online).length < 2) return idle(room, 'wait');
  let drawer = room.players.find(p => online(p) && !room.drawn.has(p.id));
  if (!drawer) {
    if (room.round >= room.settings.rounds) return idle(room, 'over');
    room.round += 1;
    room.drawn.clear();
    drawer = room.players.find(online);
  }
  phase(room, 'choose', CHOOSE_MS);
  room.turnNo += 1;
  room.drawerId = drawer.id;
  room.drawn.add(drawer.id);
  room.choices = takeWords(room);
  room.word = null;
  room.shown = new Set();
  room.guessed = new Map();
  room.eligible = new Set(room.players.filter(p => online(p) && p.id !== drawer.id).map(p => p.id));
  room.players.forEach(p => { p.gained = 0; });
  clearDrawing(room);
  update(room);
  sendAll(room, canvas(room));
  later(room, CHOOSE_MS, () => startDrawing(room, crypto.randomInt(room.choices.length)));
}

function startDrawing(room, index) {
  const ms = room.settings.seconds * 1000;
  phase(room, 'draw', ms);
  room.word = room.choices[index];
  const hidden = [...room.word].map((c, i) => c === ' ' || c === '-' ? -1 : i).filter(i => i >= 0);
  const hints = Math.min(3, Math.floor(hidden.length / 3));
  [0.5, 0.7, 0.85].slice(0, hints).forEach(at => later(room, ms * at, () => {
    const [i] = hidden.splice(crypto.randomInt(hidden.length), 1);
    room.shown.add(i);
    update(room);
  }));
  later(room, ms, () => endTurn(room));
  update(room);
}

function endTurn(room, drawerLeft = false) {
  const drawer = find(room, room.drawerId);
  if (drawer && !drawerLeft && room.eligible.size) {
    const points = Math.round(200 * Math.min(1, room.guessed.size / room.eligible.size));
    drawer.score += points;
    drawer.gained = points;
  }
  phase(room, 'reveal', REVEAL_MS);
  addChat(room, { kind: 'info', text: `The word was ${room.word}` });
  update(room);
  later(room, REVEAL_MS, () => nextTurn(room));
}

function checkAllGuessed(room) {
  if (room.status !== 'draw') return false;
  const guessers = room.players.filter(p => online(p) && p.id !== room.drawerId);
  if (!room.guessed.size || guessers.some(p => !room.guessed.has(p.id))) return false;
  endTurn(room);
  return true;
}

// The drawer is gone for good (left, removed or offline too long).
function dropDrawer(room) {
  if (room.status === 'draw') endTurn(room, true);
  else if (room.status === 'choose') nextTurn(room);
}

function passHost(room) {
  const next = room.players.find(p => online(p) && p.id !== room.hostId);
  if (next) room.hostId = next.id;
}

function destroy(room) {
  clearTimers(room);
  room.players.forEach(p => { send(p, { t: 'bye', reason: 'closed' }); p.stream?.end(); p.stream = null; });
  rooms.delete(room.code);
}

function sweep() {
  const now = Date.now();
  for (const room of rooms.values()) {
    const connected = room.players.some(online);
    if (connected) room.emptySince = now;
    if (now - room.emptySince > EMPTY_MS || (!connected && now - room.seen > TTL_MS)) { destroy(room); continue; }
    const host = find(room, room.hostId);
    if (connected && (!host || (!online(host) && now - host.offlineSince > HOST_AWAY_MS))) { passHost(room); update(room); }
    const drawer = find(room, room.drawerId);
    if (drawer && !online(drawer) && now - drawer.offlineSince > DRAWER_AWAY_MS && (room.status === 'draw' || room.status === 'choose')) dropDrawer(room);
  }
}
setInterval(sweep, 5000).unref();
setInterval(() => { for (const room of rooms.values()) room.players.forEach(p => write(p, ': ping\n\n')); }, 15000).unref();

/* ---- Routes ---- */
const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(express.json({ limit: '32kb' }));

function addPlayer(room, name) {
  const player = { id: room.nextId++, key: newKey(), name, score: 0, gained: 0, stream: null, offlineSince: Date.now(), chatTimes: [], drawTimes: [] };
  room.players.push(player);
  room.seen = Date.now();
  return player;
}
const tooFast = (times, max, ms) => {
  const now = Date.now();
  while (times.length && now - times[0] > ms) times.shift();
  if (times.length >= max) return true;
  times.push(now);
  return false;
};

router.post('/', (req, res) => {
  const name = cleanName(req.body?.name);
  if (!name) return res.status(400).json({ error: 'Enter your name' });
  sweep();
  if (rooms.size >= MAX_ROOMS) return res.status(503).json({ error: 'Too many open rooms' });
  let code = newCode();
  while (rooms.has(code)) code = newCode();
  const room = {
    code, players: [], nextId: 1, settings: { theme: 'christmas', rounds: 3, seconds: 80 }, status: 'lobby',
    round: 0, turnNo: 0, drawn: new Set(), drawerId: null, choices: null, word: null, shown: new Set(),
    endsAt: 0, totalMs: 0, guessed: new Map(), eligible: new Set(), chat: [], chatId: 0, used: new Set(),
    timers: [], seen: Date.now(), emptySince: Date.now()
  };
  clearDrawing(room);
  rooms.set(code, room);
  const me = addPlayer(room, name);
  room.hostId = me.id;
  res.status(201).json({ code, id: me.id, key: me.key, name });
});

router.param('code', (req, res, next, code) => {
  const room = rooms.get(String(code).toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room closed' });
  req.room = room;
  next();
});

function auth(req, res, next) {
  const key = req.get('X-Key');
  req.player = key ? req.room.players.find(p => p.key === key) : undefined;
  if (!req.player) return res.status(401).json({ error: 'Join the room first' });
  req.room.seen = Date.now();
  next();
}
const host = [auth, (req, res, next) => req.player.id === req.room.hostId ? next() : res.status(403).json({ error: 'Host only' })];
const stale = res => res.status(409).json({ error: 'That turn has ended' });

router.post('/:code/players', (req, res) => {
  const { room } = req;
  const name = cleanName(req.body?.name);
  if (!name) return res.status(400).json({ error: 'Enter your name' });
  if (room.players.some(p => p.name.toLowerCase() === name.toLowerCase())) return res.status(409).json({ error: 'Name taken' });
  if (room.players.length >= MAX_PLAYERS) return res.status(409).json({ error: 'Room is full' });
  const me = addPlayer(room, name);
  update(room);
  res.status(201).json({ id: me.id, key: me.key, name });
});

// Lets a saved seat be checked without opening the live feed (which would take over from another tab).
router.get('/:code', auth, (_req, res) => res.status(204).end());

router.get('/:code/stream', auth, (req, res) => {
  const { room, player } = req;
  if (player.stream) { send(player, { t: 'bye', reason: 'replaced' }); player.stream.end(); }
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.socket.setNoDelay(true);
  res.write(`: ${' '.repeat(2048)}\n\n`);   // some browsers hold back the first small chunks
  player.stream = res;
  res.on('close', () => {
    if (player.stream !== res) return;
    player.stream = null;
    player.offlineSince = Date.now();
    if (rooms.get(room.code) === room && !checkAllGuessed(room)) update(room);
  });
  send(player, { t: 'chat', reset: true, items: room.chat });
  send(player, canvas(room));
  if (room.status === 'draw' && player.id !== room.drawerId) room.eligible.add(player.id);
  if (room.status === 'wait' && room.players.filter(online).length >= 2) nextTurn(room);
  else update(room);
});

router.put('/:code/settings', host, (req, res) => {
  const { room } = req;
  if (room.status !== 'lobby') return res.status(409).json({ error: 'The game has started' });
  const { theme, rounds, seconds } = req.body || {};
  if (THEMES.includes(theme)) room.settings.theme = theme;
  if (ROUNDS.includes(rounds)) room.settings.rounds = rounds;
  if (SECONDS.includes(seconds)) room.settings.seconds = seconds;
  update(room);
  res.status(204).end();
});

router.post('/:code/start', host, (req, res) => {
  const { room } = req;
  if (room.status !== 'lobby' && room.status !== 'over') return res.status(409).json({ error: 'The game is running' });
  if (room.players.filter(online).length < 2) return res.status(409).json({ error: 'Need 2 players' });
  room.players.forEach(p => { p.score = 0; });
  room.round = 1;
  room.drawn.clear();
  nextTurn(room);
  res.status(204).end();
});

router.post('/:code/lobby', host, (req, res) => {
  const { room } = req;
  if (room.status !== 'over') return res.status(409).json({ error: 'The game is running' });
  room.round = 0;
  room.players.forEach(p => { p.score = 0; });
  idle(room, 'lobby');
  res.status(204).end();
});

router.post('/:code/pick', auth, (req, res) => {
  const { room, player } = req;
  const { turnNo, index } = req.body || {};
  if (room.status !== 'choose' || turnNo !== room.turnNo) return stale(res);
  if (player.id !== room.drawerId) return res.status(403).json({ error: 'Not your turn' });
  if (![0, 1, 2].includes(index)) return res.status(400).json({ error: 'Pick a word' });
  startDrawing(room, index);
  res.status(204).end();
});

/* ---- Drawing ---- */
const clamp = (n, max) => Math.max(0, Math.min(max, Math.round(n)));
const points = list => list.map((n, i) => clamp(n, i % 2 ? 750 : 1000));
const validPoints = list => list.length >= 2 && list.length % 2 === 0 && list.every(Number.isFinite);

// Returns the cleaned op, null for a bad one, or false when the drawing is full.
// src/DoodleCanvas.jsx applies the same rules; keep the two in step.
function applyOp(room, op) {
  if (!Array.isArray(op)) return null;
  const [type, ...rest] = op;
  if (type === 'u') {
    if (!room.strokes.length && room.cleared) { room.strokes = room.cleared; room.cleared = null; }
    else room.strokes.pop();
    room.points = room.strokes.reduce((n, s) => n + s.p.length / 2, 0);
    room.open = false;
    return ['u'];
  }
  if (type === 'x') {
    if (room.strokes.length) room.cleared = room.strokes;
    room.strokes = []; room.points = 0; room.open = false;
    return ['x'];
  }
  if (type === 'b') {
    const [c, w, ...p] = rest;
    if (!Number.isInteger(c) || c < 0 || c >= COLORS || !Number.isInteger(w) || w < 0 || w >= SIZES || !validPoints(p)) return null;
    if (room.strokes.length >= MAX_STROKES || room.points + p.length / 2 > MAX_POINTS) { room.open = false; return false; }
    const clean = points(p);
    room.strokes.push({ c, w, p: clean });
    room.points += p.length / 2; room.open = true;
    return ['b', c, w, ...clean];
  }
  if (type === 'p') {
    if (!validPoints(rest) || !room.open) return null;
    if (room.points + rest.length / 2 > MAX_POINTS) { room.open = false; return false; }
    const clean = points(rest);
    room.strokes[room.strokes.length - 1].p.push(...clean);
    room.points += rest.length / 2;
    return ['p', ...clean];
  }
  return null;
}

router.post('/:code/draw', auth, (req, res) => {
  const { room, player } = req;
  const { turnNo, seq, ops } = req.body || {};
  if (room.status !== 'draw' || turnNo !== room.turnNo) return stale(res);
  if (player.id !== room.drawerId) return res.status(403).json({ error: 'Not your turn' });
  if (tooFast(player.drawTimes, 40, 1000)) return res.status(429).json({ error: 'Too fast' });
  if (!Array.isArray(ops) || ops.length > MAX_OPS || ops.reduce((n, op) => n + (Array.isArray(op) ? op.length : 0), 0) > MAX_NUMBERS + MAX_OPS * 3) {
    return res.status(400).json({ error: 'Bad drawing' });
  }
  if (!Number.isInteger(seq) || seq > room.lastSeq + 1) return res.status(409).json({ error: 'Drawing out of step' });
  if (seq <= room.lastSeq) return res.json({ seq: room.lastSeq });   // a retry of a batch already applied
  let full = false;
  const accepted = [];
  for (const op of ops) {
    const clean = applyOp(room, op);
    if (clean === false) full = true; else if (clean) accepted.push(clean);
  }
  room.lastSeq = seq;
  if (accepted.length) sendAll(room, { t: 'draw', turnNo, ops: accepted }, player.id);
  if (full) send(player, canvas(room));
  res.json({ seq, full });
});

/* ---- Chat and guesses ---- */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

router.post('/:code/chat', auth, (req, res) => {
  const { room, player } = req;
  const text = String(req.body?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!text) return res.status(400).json({ error: 'Type something' });
  if (req.body.turnNo !== room.turnNo) return stale(res);
  const playing = room.status === 'choose' || room.status === 'draw';
  if (playing && player.id === room.drawerId) return res.status(403).json({ error: 'You are drawing' });
  if (room.status === 'draw' && room.guessed.has(player.id)) return res.status(403).json({ error: 'You already got it' });
  if (tooFast(player.chatTimes, 5, 3000)) return res.status(429).json({ error: 'Slow down' });
  if (room.status === 'draw') {
    const guess = simple(text), word = simple(room.word);
    if (guess === word) {
      const gained = 50 + Math.round(250 * Math.max(0, room.endsAt - Date.now()) / room.totalMs);
      room.guessed.set(player.id, gained);
      room.eligible.add(player.id);
      player.score += gained;
      player.gained = gained;
      addChat(room, { kind: 'good', text: `${player.name} got it!` });
      if (!checkAllGuessed(room)) update(room);
      return res.json({ result: 'correct', points: gained });
    }
    if (guess.includes(word)) return res.json({ result: 'only' });
    const slack = word.length >= 8 ? 2 : word.length >= 4 ? 1 : 0;
    if (slack && distance(guess, word) <= slack) return res.json({ result: 'close' });
  }
  addChat(room, { kind: 'chat', name: player.name, text });
  res.json({ result: 'sent' });
});

router.delete('/:code/players/:id', auth, (req, res) => {
  const { room, player } = req;
  const target = find(room, Number(req.params.id));
  if (!target) return res.status(204).end();
  if (target !== player && player.id !== room.hostId) return res.status(403).json({ error: 'Not allowed' });
  if (target.id === room.hostId) passHost(room);
  room.players = room.players.filter(p => p !== target);
  send(target, { t: 'bye', reason: 'removed' });
  target.stream?.end();
  target.stream = null;
  room.eligible.delete(target.id);
  room.guessed.delete(target.id);
  if (!room.players.length) destroy(room);
  else {
    if (!find(room, room.hostId)) room.hostId = room.players[0].id;
    if (target.id === room.drawerId) dropDrawer(room);
    if (!checkAllGuessed(room)) update(room);
  }
  res.status(204).end();
});

// Bad JSON and the like.
router.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: 'Bad request' }));

module.exports = router;
