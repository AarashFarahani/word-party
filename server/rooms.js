// QR mode for Blend In: short-lived rooms kept in memory (a restart closes them).
// There is no login; anyone on the network who has the code can join.
const crypto = require('crypto');
const express = require('express');
const wordData = require('./blend-words.json');

const ALL = Object.entries(wordData).flatMap(([category, list]) => list.map(word => ({ word, category })));
const unique = new Set(ALL.map(w => w.word.toLowerCase()));
if (unique.size !== ALL.length || unique.has('spy') || ALL.length < 300) {
  throw new Error('blend-words.json needs at least 300 unique words, none of them "Spy"');
}

const MIN_PLAYERS = 3, MAX_PLAYERS = 12, MAX_ROOMS = 100, TTL_MS = 3 * 60 * 60 * 1000;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const newKey = () => crypto.randomBytes(16).toString('hex');
const newCode = () => Array.from({ length: 5 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');

function sweep() { for (const [code, room] of rooms) if (Date.now() - room.seen > TTL_MS) rooms.delete(code); }
setInterval(sweep, 10 * 60 * 1000).unref();

const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.post('/', (_req, res) => {
  sweep();
  if (rooms.size >= MAX_ROOMS) return res.status(503).json({ error: 'Too many open rooms' });
  let code = newCode();
  while (rooms.has(code)) code = newCode();
  const room = { code, hostKey: newKey(), players: [], nextId: 1, status: 'lobby', roundNo: 0, round: null, seen: Date.now() };
  rooms.set(code, room);
  res.status(201).json({ code, hostKey: room.hostKey });
});

router.param('code', (req, res, next, code) => {
  const room = rooms.get(String(code).toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room closed' });
  req.room = room;
  next();
});

// Sets req.isHost / req.player from the X-Key header.
function auth(req, res, next) {
  const key = req.get('X-Key');
  req.isHost = key === req.room.hostKey;
  req.player = key ? req.room.players.find(p => p.key === key) : undefined;
  if (!req.isHost && !req.player) return res.status(401).json({ error: 'Join the room first' });
  req.room.seen = Date.now();
  next();
}
const hostOnly = [auth, (req, res, next) => req.isHost ? next() : res.status(403).json({ error: 'Host only' })];

router.post('/:code/players', (req, res) => {
  const { room } = req;
  const name = String(req.body?.name ?? '').trim().slice(0, 24);
  if (!name) return res.status(400).json({ error: 'Enter your name' });
  if (room.players.some(p => p.name.toLowerCase() === name.toLowerCase())) return res.status(409).json({ error: 'Name taken' });
  if (room.players.length >= MAX_PLAYERS) return res.status(409).json({ error: 'Room is full' });
  const player = { id: room.nextId++, key: newKey(), name };
  room.players.push(player);
  room.seen = Date.now();
  res.status(201).json({ id: player.id, key: player.key, name });
});

// Each caller only gets what they may see: a phone its own card, the host no secrets until reveal or finish.
router.get('/:code', auth, (req, res) => {
  const { room } = req;
  const { round, status } = room;
  const over = status === 'over';
  const shown = round && (round.revealed || over) ? { spy: round.spy, word: round.word, winner: round.winner } : {};
  if (req.isHost) {
    return res.json({
      status, roundNo: room.roundNo,
      players: room.players.map(({ id, name }) => ({ id, name })),
      round: round && { players: round.players, category: round.category, starter: round.starter, ...shown }
    });
  }
  const seat = round ? round.ids.indexOf(req.player.id) : -1;
  const inRound = status !== 'lobby' && seat >= 0;
  res.json({
    id: req.player.id, name: req.player.name, status, roundNo: room.roundNo, inRound,
    card: status === 'playing' && inRound ? (seat === round.spy ? 'Spy' : round.word) : undefined,
    result: over ? { spy: round.players[round.spy], word: round.word, winner: round.winner } : undefined
  });
});

router.post('/:code/round', hostOnly, (req, res) => {
  const { room } = req;
  if (room.status === 'playing') return res.status(409).json({ error: 'A round is already running' });
  if (room.players.length < MIN_PLAYERS) return res.status(409).json({ error: `Need at least ${MIN_PLAYERS} players` });
  const used = new Set(Array.isArray(req.body?.exclude) ? req.body.exclude : []);
  let pool = ALL.filter(w => !used.has(w.word));
  const reset = !pool.length;
  if (reset) pool = ALL;
  const { word, category } = pool[crypto.randomInt(pool.length)];
  const count = room.players.length;
  room.round = { ids: room.players.map(p => p.id), players: room.players.map(p => p.name), spy: crypto.randomInt(count), starter: crypto.randomInt(count), word, category, revealed: false, winner: null };
  room.status = 'playing';
  room.roundNo += 1;
  res.status(201).json({ roundNo: room.roundNo, reset, players: room.round.players, category, starter: room.round.starter });
});

function currentRound(req, res, next) {
  const { room } = req;
  if (!room.round || req.body?.roundNo !== room.roundNo) return res.status(409).json({ error: 'That round has ended' });
  next();
}
router.post('/:code/reveal', hostOnly, currentRound, (req, res) => {
  req.room.round.revealed = true;
  res.json({ spy: req.room.round.spy, word: req.room.round.word });
});
router.post('/:code/finish', hostOnly, currentRound, (req, res) => {
  const { room } = req;
  const winner = ['spy', 'group'].includes(req.body.winner) ? req.body.winner : null;
  if (room.status === 'playing') {
    room.round.winner = winner;
    room.status = winner ? 'over' : 'lobby';   // no winner: the round was cancelled
  }
  res.json({ spy: room.round.spy, word: room.round.word });
});

router.delete('/:code/players/:id', auth, (req, res) => {
  const id = Number(req.params.id);
  if (!req.isHost && req.player.id !== id) return res.status(403).json({ error: 'Not allowed' });
  // A player may leave mid-round (the round keeps its own copy of the line-up); the host must wait.
  if (req.isHost && req.room.status === 'playing') return res.status(409).json({ error: 'Wait for the round to end' });
  req.room.players = req.room.players.filter(p => p.id !== id);
  res.status(204).end();
});
router.delete('/:code', hostOnly, (req, res) => { rooms.delete(req.room.code); res.status(204).end(); });

module.exports = router;
