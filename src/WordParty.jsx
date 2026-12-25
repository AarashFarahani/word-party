import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, formatTime, nextName, safeFetch, unlockAudio, useLeaveWarning, useWakeLock } from './shared.js';
import { TimeUp } from './ui.jsx';

const DIFFICULTIES = [
  { id: 'easy', name: 'Easy', points: 1, note: 'Easy words' },
  { id: 'medium', name: 'Medium', points: 2, note: 'A little trickier' },
  { id: 'hard', name: 'Hard', points: 5, note: 'Challenge words' }
];
const TURN_OPTIONS = [2, 3, 5, 7, 10, 15];   // minutes per turn, chosen on the setup screen
const DEFAULT_MINUTES = 7;
const STORAGE_KEY = 'word-party:v1';
const MAX_PLAYERS = 12;
const MODES = [
  { id: 'explain', name: 'Explain', icon: '💬', detail: 'Talk. Don’t say the word.' },
  { id: 'act', name: 'Act it out', icon: '🎭', detail: 'Move. Don’t talk.' },
  { id: 'sound', name: 'Make sounds', icon: '🔊', detail: 'Make sounds. Don’t talk.' }
];
const MEDALS = ['🥇', '🥈', '🥉'];

const pointsFor = id => DIFFICULTIES.find(d => d.id === id)?.points ?? 0;
// Scores are always derived from a turn's word log, so correcting a word in the review updates everything.
const summarize = log => log.reduce((s, e) => e.result === 'guessed'
  ? { ...s, guessed: s.guessed + 1, points: s.points + pointsFor(e.difficulty) }
  : { ...s, skipped: s.skipped + 1 }, { points: 0, guessed: 0, skipped: 0 });

// A little data kept on this device only (nothing leaves the browser): turn length and words already played.
const loadStore = () => { try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { return {}; } };
const saveStore = patch => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...loadStore(), ...patch })); } catch { /* storage unavailable */ } };
const loadSeen = () => { const s = loadStore().seen; return Array.isArray(s) ? s.filter(u => u && typeof u.id === 'string') : []; };

// The unfinished game last played on this device, for the Resume / Start over question.
// Groups are shared by every device, so only this device's own game counts.
export async function findSaved() {
  const id = loadStore().lastGameId;
  if (!id) return null;
  let groups = null;
  try { groups = await api('groups'); } catch { /* still offer it: the server may be back in a moment */ }
  const group = groups?.find(g => g.activeGame?.id === id);
  if (groups && !group) { saveStore({ lastGameId: null }); return null; }
  return {
    detail: group ? `${group.name} · ${group.activeGame.turnsPlayed}/${group.activeGame.players} played` : 'Your last game',
    resume: () => {},
    clear: async () => saveStore({ lastGameId: null })   // the game stays under Saved groups
  };
}

function AllTimeBoard({ board, groupName }) {
  if (!board || !board.games) return null;
  const top = board.players[0];
  return <div className="alltime">
    <div className="section-heading"><h2>All games{groupName ? ` · ${groupName}` : ''}</h2><span>{board.games} game{board.games > 1 ? 's' : ''}</span></div>
    <div className="alltime-table" role="table" aria-label="Scores from all games">
      <div className="alltime-row head" role="row"><span>#</span><span>Player</span><span>Wins</span><span>Points</span><span>Best</span></div>
      {board.players.map(p => <div className={`alltime-row ${top && p.rank === 1 && p.wins > 0 ? 'first' : ''}`} role="row" key={p.name}>
        <span>{p.rank <= 3 && p.wins + p.points > 0 ? MEDALS[p.rank - 1] : p.rank}</span>
        <span className="alltime-name"><b>{p.name}</b><small>{p.games} game{p.games > 1 ? 's' : ''} · {p.guessed} correct</small></span>
        <span>{p.wins}</span><span>{p.points}</span><span>{p.best}</span>
      </div>)}
    </div>
  </div>;
}

function DifficultyPicker({ value, onChange, compact }) {
  return <div className={`difficulty-grid ${compact ? 'compact' : ''}`} role="group" aria-label="Difficulty">
    {DIFFICULTIES.map(d => <button key={d.id} type="button" aria-pressed={value === d.id}
      className={`difficulty ${value === d.id ? 'selected' : ''} ${d.id}`} onClick={() => onChange(d.id)}>
      <b>{d.name}</b><strong>{d.points} pt{d.points > 1 ? 's' : ''}</strong>
    </button>)}
  </div>;
}

function ReviewCard({ name, log, onSet, onClose }) {
  const s = summarize(log);
  return <div className="review-card">
    <div className="review-head"><div><b>{name}'s words</b><small>{s.guessed} correct · {s.skipped} skipped · {s.points} pts</small></div>{onClose && <button className="text-button" onClick={onClose}>Done</button>}</div>
    <p className="review-hint">Tap to change.</p>
    {log.length ? <ul className="review-list">{log.map((e, k) => <li key={k} className="review-row">
      <div className="review-word"><b>{e.word}</b><small>{e.category} · {e.difficulty} · {pointsFor(e.difficulty)} pt{pointsFor(e.difficulty) > 1 ? 's' : ''}{e.timeUp ? ' · time ran out' : ''}</small></div>
      <div className="review-toggle" role="group" aria-label={`Result for ${e.word}`}>
        <button type="button" aria-pressed={e.result === 'guessed'} className={e.result === 'guessed' ? 'on guessed' : ''} onClick={() => onSet(k, 'guessed')}>✓ Correct</button>
        <button type="button" aria-pressed={e.result === 'skipped'} className={e.result === 'skipped' ? 'on skipped' : ''} onClick={() => onSet(k, 'skipped')}>Skipped</button>
      </div>
    </li>)}</ul> : <p className="review-empty">No words were shown this turn.</p>}
  </div>;
}

export default function WordParty({ onExit, resume, guard }) {
  const [loading, setLoading] = useState(() => !!resume && !!loadStore().lastGameId);
  const [players, setPlayers] = useState(['Player 1', 'Player 2']);
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('all');
  const [difficulty, setDifficulty] = useState('easy');
  const [mode, setMode] = useState('explain');
  const [logs, setLogs] = useState({});           // per player index: the words shown on their turn { id, word, category, difficulty, result: 'guessed' | 'skipped' }
  const [played, setPlayed] = useState([]);         // player indexes that finished their turn
  const [activeIndex, setActiveIndex] = useState(null);
  const [phase, setPhase] = useState('setup');      // setup | ready | playing | results
  const [word, setWord] = useState(null);
  const [turnMinutes, setTurnMinutes] = useState(() => { const m = loadStore().turnMinutes; return TURN_OPTIONS.includes(m) ? m : DEFAULT_MINUTES; });
  const [seconds, setSeconds] = useState(turnMinutes * 60);
  const [pickingCategory, setPickingCategory] = useState(false);
  const [lastTurn, setLastTurn] = useState(null);       // { name, index } of the player who just finished
  const [reviewFor, setReviewFor] = useState(null);       // player index whose words are open for review
  const [pop, setPop] = useState(null);
  const [timeUp, setTimeUp] = useState(null);       // alarm overlay: { name, points }
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);   // guards against starting a game twice
  const startingRef = useRef(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [copied, setCopied] = useState(false);
  const [groups, setGroups] = useState([]);           // saved groups from the server
  const [groupId, setGroupId] = useState(null);       // the saved group this game belongs to
  const [groupName, setGroupName] = useState('');
  const [gameId, setGameId] = useState(null);         // server record of the current game (progress is saved after each turn)
  const [board, setBoard] = useState(null);           // all-time leaderboard of the current group
  const [saveError, setSaveError] = useState('');
  const usedRef = useRef(null);     // words already shown on this device, kept across games: { id, category, difficulty }
  if (usedRef.current === null) usedRef.current = loadSeen();
  const [seenCount, setSeenCount] = useState(() => usedRef.current.length);
  const deadlineRef = useRef(0);    // timestamp the current turn ends at
  const turnToken = useRef(0);      // invalidates in-flight word requests when a turn ends
  const gameWords = useRef(new Set()); // ids shown in the current game: never repeated, even when a pool is reshuffled
  const pendingSave = useRef(null); // game progress waiting to be sent to the server { gameId, body }

  // API URLs are relative on purpose (no leading slash): the app is served at / directly and at /word-party/ behind Caddy.
  useEffect(() => { fetch('api/categories').then(r => r.json()).then(setCategories).catch(() => {}); }, []);
  useEffect(() => { if (phase === 'setup') refreshGroups(); }, [phase]);

  // Save progress whenever a turn finishes or a review changes a result, so closing the tab loses nothing.
  // Nothing is sent mid-turn; an interrupted turn is simply replayed after resuming.
  useEffect(() => {
    if (!gameId || !(phase === 'ready' || phase === 'results')) return;
    const status = phase === 'results' ? 'finished' : 'playing';
    const body = { logs, played, status };
    pendingSave.current = { gameId, body };
    const t = setTimeout(() => {
      pendingSave.current = null;
      api(`games/${gameId}`, { method: 'PUT', body })
        .then(() => { setSaveError(''); if (status === 'finished' && groupId) return api(`groups/${groupId}/leaderboard`).then(setBoard); })
        .catch(() => setSaveError('Can’t save the scores. You can still play.'));
    }, 400);
    return () => clearTimeout(t);
  }, [gameId, groupId, logs, played, phase]);

  // Send a save that is still waiting (debounced) right away: when leaving a game, or when the tab is closed.
  function flushSave() {
    const p = pendingSave.current;
    if (!p) return;
    pendingSave.current = null;
    fetch(`api/games/${p.gameId}`, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p.body) }).catch(() => {});
  }
  useEffect(() => {
    window.addEventListener('pagehide', flushSave);
    return () => { window.removeEventListener('pagehide', flushSave); flushSave(); };   // also when going Home
  }, []);

  // Home asks only when something would be lost.
  if (guard) guard.current = () => {
    if (phase === 'playing') return window.confirm('Stop this turn? You will play it again.');
    if (phase !== 'setup' && !gameId && saveError) return window.confirm('This game is not saved. Leave?');
    return true;
  };

  // After a refresh or Resume, go back into the game.
  async function loadLast() {
    setMessage('');
    try {
      const id = loadStore().lastGameId;
      const group = (await api('groups')).find(g => g.activeGame?.id === id);
      if (group) await resumeGame(group);
      setLoading(false);
    } catch (e) { setMessage(e.message); }
  }
  useEffect(() => { if (loading) loadLast(); }, []);

  const activePlayer = activeIndex === null ? '' : players[activeIndex];
  const categoryLabel = category === 'all' ? 'All categories' : category;
  // "Make sounds" only uses words you can clue with a noise, so it only offers categories that have some.
  const soundMode = mode === 'sound';
  const modeCategories = categories.filter(c => !soundMode || c.soundCount > 0).map(c => ({ ...c, count: soundMode ? c.soundCount : c.count }));
  const selectedMode = MODES.find(m => m.id === mode);
  const current = statsFor(activeIndex);
  const lt = lastTurn ? statsFor(lastTurn.index) : null;
  const turnSeconds = turnMinutes * 60;

  const ranked = useMemo(() => {
    const rows = players.map((name, i) => ({ name, i, ...statsFor(i) })).sort((a, b) => b.points - a.points);
    return rows.map(r => ({ ...r, rank: rows.findIndex(x => x.points === r.points) + 1 }));
  }, [players, logs]);
  const topPoints = ranked[0]?.points || 0;
  const winners = ranked.filter(r => r.rank === 1);
  const totals = ranked.reduce((t, r) => ({ guessed: t.guessed + r.guessed, skipped: t.skipped + r.skipped }), { guessed: 0, skipped: 0 });

  // The timer runs off a fixed deadline, so nothing else on screen (pickers, word requests) can affect it.
  useEffect(() => {
    if (phase !== 'playing') return;
    const tick = () => setSeconds(Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000)));
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [phase, activeIndex]);

  useEffect(() => {
    if (phase === 'playing' && seconds === 0) { setTimeUp({ name: players[activeIndex], points: current.points }); finishTurn(); }
  }, [seconds, phase]);

  useWakeLock(phase === 'ready' || phase === 'playing');

  useLeaveWarning(phase === 'playing');
  useEffect(() => { window.scrollTo(0, 0); }, [phase]);

  // Bring the review panel into view when it opens on the "Who's up?" screen.
  useEffect(() => {
    if (phase === 'ready' && reviewFor !== null) document.getElementById('review-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [reviewFor, phase]);

  function statsFor(i) { return summarize(logs[i] || []); }
  function updatePlayer(i, value) { setPlayers(p => p.map((name, idx) => idx === i ? value : name)); }
  function addPlayer() { if (players.length < MAX_PLAYERS) setPlayers(p => [...p, nextName(p)]); }
  function removePlayer(i) { if (players.length > 2) setPlayers(p => p.filter((_, idx) => idx !== i)); }

  function saveSeen() { saveStore({ seen: usedRef.current }); setSeenCount(usedRef.current.length); }
  function forgetPlayedWords() { usedRef.current = []; saveSeen(); }
  function chooseMode(m) {
    setMode(m);
    // Switching to "Make sounds" from a category with no sound words falls back to All categories.
    if (m === 'sound' && category !== 'all' && !categories.some(c => c.id === category && c.soundCount > 0)) setCategory('all');
  }
  function chooseMinutes(m) { setTurnMinutes(m); setSeconds(m * 60); saveStore({ turnMinutes: m }); }

  async function drawWord(cat = category, diff = difficulty) {
    const token = turnToken.current;
    setBusy(true); setMessage('');
    try {
      const inPool = u => (cat === 'all' || u.category === cat) && u.difficulty === diff;
      // POST, because the list of already-played ids can be far too long for a URL.
      const request = () => safeFetch('api/word', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: cat, difficulty: diff, mode: soundMode ? 'sound' : '', exclude: usedRef.current.filter(inPool).map(u => u.id) }) });
      let response = await request();
      let data = await response.json().catch(() => ({}));
      if (response.status === 404 && data.exhausted) {
        // This pool is used up: forget only the words from this pool and reshuffle it.
        // Words already shown in this game stay excluded, so a small pool never repeats within one game.
        const pool = new Set(data.poolIds || []);
        usedRef.current = usedRef.current.filter(u => !pool.has(u.id) || gameWords.current.has(u.id));
        response = await request();
        data = await response.json().catch(() => ({}));
      }
      if (token !== turnToken.current) return;
      if (!response.ok) throw new Error(data.error || 'Could not get a word');
      usedRef.current.push({ id: data.id, category: data.category, difficulty: data.difficulty });
      gameWords.current.add(data.id);
      saveSeen();
      setWord(data);
    } catch (e) {
      if (token === turnToken.current) { setMessage(e.message); setWord(null); }
    } finally {
      if (token === turnToken.current) setBusy(false);
    }
  }

  function logWord(w, result, extra = {}) {
    setLogs(l => ({ ...l, [activeIndex]: [...(l[activeIndex] || []), { id: w.id, word: w.word, category: w.category, difficulty: w.difficulty, result, ...extra }] }));
  }
  function setResult(playerIndex, k, result) {
    setLogs(l => ({ ...l, [playerIndex]: (l[playerIndex] || []).map((e, i) => i === k ? { ...e, result } : e) }));
  }

  function resetRound() {
    turnToken.current += 1;
    gameWords.current = new Set();
    setLogs({}); setPlayed([]); setReviewFor(null); setActiveIndex(null); setLastTurn(null); setWord(null);
    setPickingCategory(false); setConfirmEnd(false); setMessage(''); setPop(null); setBusy(false); setSeconds(turnSeconds);
  }

  function refreshGroups() { api('groups').then(setGroups).catch(() => setGroups([])); }

  function loadGroup(g) {
    setGroupId(g.id); setGroupName(g.name); setPlayers(g.players); setMessage('');
    if (TURN_OPTIONS.includes(g.turnMinutes)) chooseMinutes(g.turnMinutes);
  }
  function newGroup() { setGroupId(null); setGroupName(''); setPlayers(['Player 1', 'Player 2']); setMessage(''); }
  async function deleteGroup(g) {
    if (!window.confirm(`Delete "${g.name}" and its scores? You can’t undo this.`)) return;
    try { await api(`groups/${g.id}`, { method: 'DELETE' }); } catch (e) { setMessage(e.message); return; }
    if (groupId === g.id) newGroup();
    refreshGroups();
  }

  // Creates the server record for a new game of the current group (falls back to an unsaved game if the server is unreachable).
  async function createGame(gid, list) {
    setGameId(null); setBoard(null); saveStore({ lastGameId: null });
    if (!gid) { setSaveError('Can’t save the scores. You can still play.'); return; }
    try { const game = await api(`groups/${gid}/games`, { method: 'POST', body: { players: list, turnMinutes } }); setGameId(game.id); setSaveError(''); saveStore({ lastGameId: game.id }); }
    catch { setSaveError('Can’t save the scores. You can still play.'); }
  }

  // Runs one start or continue at a time.
  async function once(action) {
    if (startingRef.current) return;
    startingRef.current = true; setStarting(true);
    try { await action(); } finally { startingRef.current = false; setStarting(false); }
  }

  async function startGame() {
    const clean = players.map(p => p.trim()).filter(Boolean);
    if (clean.length < 2) { setMessage('Add at least two players with names.'); return; }
    if (new Set(clean.map(p => p.toLowerCase())).size !== clean.length) {
      setMessage('Give each player a different name so everyone can find theirs.'); return;
    }
    if (groups.find(g => g.id === groupId)?.activeGame && !window.confirm('Start a new game? The old game will be deleted.')) return;
    let gid = groupId;
    try {
      const body = { name: groupName.trim(), players: clean, turnMinutes };
      const g = gid ? await api(`groups/${gid}`, { method: 'PUT', body }).catch(e => { if (/not found/i.test(e.message)) return api('groups', { method: 'POST', body }); throw e; })
        : await api('groups', { method: 'POST', body });
      gid = g.id; setGroupId(g.id); setGroupName(g.name);
    } catch { gid = null; setGroupId(null); }
    resetRound(); setPlayers(clean); setPhase('ready');
    await createGame(gid, clean);
  }

  async function resumeGame(g) {
    try {
      const game = await api(`games/${g.activeGame.id}`);
      resetRound();
      setGroupId(g.id); setGroupName(g.name); setPlayers(game.players);
      if (TURN_OPTIONS.includes(game.turnMinutes)) { setTurnMinutes(game.turnMinutes); setSeconds(game.turnMinutes * 60); }
      setLogs(game.logs || {}); setPlayed(game.played || []);
      gameWords.current = new Set(Object.values(game.logs || {}).flat().map(e => e.id)); setGameId(game.id); setSaveError(''); saveStore({ lastGameId: game.id });
      const remaining = game.players.map((_, i) => i).filter(i => !(game.played || []).includes(i));
      setActiveIndex(remaining.length === 1 ? remaining[0] : null);
      setPhase(remaining.length ? 'ready' : 'results');
    } catch (e) { setMessage(e.message); refreshGroups(); }
  }

  async function startTurn() {
    if (activeIndex === null) { setMessage('Tap your name first.'); return; }
    unlockAudio();   // must run inside the tap, before any await, so the alarm can sound later
    turnToken.current += 1;
    deadlineRef.current = Date.now() + turnSeconds * 1000;
    setLogs(l => ({ ...l, [activeIndex]: [] })); setReviewFor(null);
    setLastTurn(null); setPickingCategory(false); setConfirmEnd(false); setWord(null); setPop(null); setMessage('');
    setSeconds(turnSeconds); setPhase('playing');
    await drawWord();
  }

  async function guessedIt() {
    if (!word || busy) return;
    const pts = pointsFor(word.difficulty);
    logWord(word, 'guessed');
    setPop({ pts, key: Date.now() });
    setWord(null);
    await drawWord();
  }

  async function skipWord() {
    if (!word || busy) return;
    logWord(word, 'skipped');
    setWord(null);
    await drawWord();
  }

  // Leaves the category picker and immediately swaps the current word for one from the new category.
  async function drawFromPicker() {
    if (busy) return;
    if (word) { logWord(word, 'skipped'); setWord(null); }
    setPickingCategory(false);
    await drawWord();
  }

  function requestEndTurn() {
    if (confirmEnd) { finishTurn(); return; }
    setConfirmEnd(true); setTimeout(() => setConfirmEnd(false), 3000);
  }

  function finishTurn() {
    turnToken.current += 1;
    // A word still on screen when the turn ends counts as skipped; it can be corrected in the review.
    if (word) logWord(word, 'skipped', { timeUp: true });
    setLastTurn({ name: players[activeIndex], index: activeIndex }); setReviewFor(null);
    const nowPlayed = [...played, activeIndex];
    setPlayed(nowPlayed);
    setWord(null); setPickingCategory(false); setConfirmEnd(false); setBusy(false); setMessage(''); setSeconds(turnSeconds);
    if (nowPlayed.length >= players.length) { setActiveIndex(null); setPhase('results'); return; }
    const remaining = players.map((_, i) => i).filter(i => !nowPlayed.includes(i));
    setActiveIndex(remaining.length === 1 ? remaining[0] : null);
    setPhase('ready');
  }

  function playAgain() { flushSave(); resetRound(); setPhase('ready'); createGame(groupId, players); }
  function newGame() { flushSave(); saveStore({ lastGameId: null }); resetRound(); setGameId(null); setBoard(null); setPhase('setup'); }
  function quitGame() {
    if (!window.confirm('Stop this game? You will lose the scores.')) return;
    pendingSave.current = null;
    if (gameId) api(`games/${gameId}`, { method: 'DELETE' }).catch(() => {});
    newGame();
  }

  async function copyResults() {
    const text = ['Word Party scores 🏆', ...ranked.map(r =>
      `${topPoints > 0 && r.rank <= 3 ? MEDALS[r.rank - 1] : `${r.rank}.`} ${r.name} — ${r.points} pts (${r.guessed} correct, ${r.skipped} skipped)`)].join('\n');
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } finally { document.body.removeChild(ta); }
    }
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  }

  return <>
    {loading && <section className="panel ready bi-center">
      <h1 className="ready-title">{message ? 'No connection' : 'Loading…'}</h1>
      {message && <><p className="error" role="alert">{message}</p><button type="button" className="primary start" onClick={loadLast}>Try again <span>↻</span></button></>}
    </section>}

    {!loading && phase === 'setup' && <section className="panel setup">
      <button type="button" className="back-link" onClick={onExit}>← All games</button>
      <h1>Word <span>Party</span></h1>
      {groups.length > 0 && <>
        <div className="section-heading"><h2>Saved groups</h2></div>
        <div className="group-list">{groups.map(g => <div className={`group-card ${groupId === g.id ? 'selected' : ''}`} key={g.id}>
          <button type="button" className="group-main" aria-pressed={groupId === g.id} onClick={() => loadGroup(g)}>
            <b>{g.name}</b>
            <small>{g.players.length} players · {g.gamesPlayed} game{g.gamesPlayed === 1 ? '' : 's'} played</small>
            <small className="group-names">{g.players.join(', ')}</small>
          </button>
          <div className="group-actions">
            {g.activeGame && <button type="button" className="group-resume" disabled={starting} onClick={() => once(() => resumeGame(g))}>Continue · {g.activeGame.turnsPlayed}/{g.activeGame.players}</button>}
            <button type="button" className="group-delete" onClick={() => deleteGroup(g)} aria-label={`Delete group ${g.name}`}>Delete</button>
          </div>
        </div>)}</div>
      </>}
      <div className="section-heading"><h2>Group name</h2>{groupId && <button className="text-button" onClick={newGroup}>＋ New group</button>}</div>
      <div className="player-input group-name"><input aria-label="Group name" value={groupName} maxLength="40" onChange={e => setGroupName(e.target.value)} placeholder="e.g. Friday game night"/></div>
      <div className="section-heading"><h2>Who's playing?</h2><span>{players.length}/{MAX_PLAYERS} players</span></div>
      <div className="player-list">{players.map((p, i) => <div className="player-input" key={i}><span className="player-number">{i + 1}</span><input aria-label={`Player ${i + 1} name`} value={p} maxLength="24" onFocus={e => e.target.select()} onChange={e => updatePlayer(i, e.target.value)} placeholder={`Player ${i + 1}`}/>{players.length > 2 && <button className="remove" onClick={() => removePlayer(i)} aria-label={`Remove ${p}`}>×</button>}</div>)}</div>
      <button className="add-player" onClick={addPlayer} disabled={players.length >= MAX_PLAYERS}>＋ Add player</button>
      <div className="section-heading"><h2>Time for each turn</h2></div>
      <div className="time-grid" role="group" aria-label="Turn length in minutes">{TURN_OPTIONS.map(m => <button key={m} type="button" aria-pressed={turnMinutes === m} className={`difficulty time-option ${turnMinutes === m ? 'selected' : ''}`} onClick={() => chooseMinutes(m)}><b>{m}</b><strong>min</strong></button>)}</div>
      {message && <p className="error" role="alert">{message}</p>}
      <button className="primary start" disabled={starting} onClick={() => once(startGame)}>{starting ? 'Starting…' : 'Start'} <span>→</span></button>
      {seenCount > 0 && <p className="fine-print"><button className="text-button" onClick={forgetPlayedWords}>Use old words again</button></p>}
    </section>}

    {phase === 'ready' && <section className="panel ready">
      {lastTurn && <div className="turn-recap-wrap">
        <div className="turn-recap"><span className="recap-emoji">🎉</span><div><b>Well done, {lastTurn.name}!</b><small>{lt.points} pts · {lt.guessed} correct · {lt.skipped} skipped</small></div><button className="recap-review" onClick={() => setReviewFor(reviewFor === lastTurn.index ? null : lastTurn.index)}>{reviewFor === lastTurn.index ? 'Hide words' : 'Check words'}</button></div>
      </div>}
      <div className="eyebrow">TURN {played.length + 1} OF {players.length}</div>
      <h1 className="ready-title">Who plays now?</h1>
      <div className="player-picks">{players.map((name, i) => {
        const done = played.includes(i);
        return <div className="player-slot" key={i}><button type="button" disabled={done} aria-pressed={activeIndex === i} className={`player-pick ${activeIndex === i ? 'selected' : ''} ${done ? 'done' : ''}`} onClick={() => { setActiveIndex(i); setMessage(''); }}>
          <span className="avatar">{name.charAt(0).toUpperCase()}</span>
          <div><b>{name}</b><small>{done ? `✓ Played · ${statsFor(i).points} pts` : ''}</small></div>
        </button>
        {done && <button type="button" className="slot-review" aria-expanded={reviewFor === i} onClick={() => setReviewFor(reviewFor === i ? null : i)}>{reviewFor === i ? 'Hide words' : 'Check words'}</button>}
        </div>;
      })}</div>
      {reviewFor !== null && played.includes(reviewFor) && <div className="ready-review" id="review-panel"><ReviewCard name={players[reviewFor]} log={logs[reviewFor] || []} onSet={(k, r) => setResult(reviewFor, k, r)} onClose={() => setReviewFor(null)} /></div>}

      <div className="two-col">
        <div><div className="section-heading tight"><h2>Category</h2></div><select aria-label="Category" value={category} onChange={e => setCategory(e.target.value)}><option value="all">All categories</option>{modeCategories.map(c => <option key={c.id} value={c.id}>{c.name} ({c.count})</option>)}</select></div>
        <div><div className="section-heading tight"><h2>Level</h2></div><DifficultyPicker value={difficulty} onChange={setDifficulty} /></div>
      </div>
      <div className="section-heading"><h2>How to play</h2></div>
      <div className="mode-grid">{MODES.map(m => <button key={m.id} type="button" aria-pressed={mode === m.id} onClick={() => chooseMode(m.id)} className={`mode-card ${mode === m.id ? 'selected' : ''}`}><span>{m.icon}</span><b>{m.name}</b><small>{m.detail}</small></button>)}</div>
      {message && <p className="error" role="alert">{message}</p>}
      {!('wakeLock' in navigator) && <p className="setup-hint">Keep the screen on. Turn off auto-lock.</p>}
      <button className="primary start" onClick={startTurn} disabled={activeIndex === null}>{activePlayer ? `Start ${activePlayer}'s turn` : 'Tap your name to start'} <span>→</span></button>
      {saveError && <p className="error" role="alert">{saveError}</p>}
      <button className="text-button centered" onClick={quitGame}>Quit game</button>
    </section>}

    {phase === 'playing' && <section className="panel game-panel">
      <div className="game-meta"><span className="eyebrow">TURN {played.length + 1} OF {players.length}</span><span className="category-chip">{categoryLabel}</span></div>
      <div className="player-turn"><div><div className="muted-label">IT'S YOUR TURN</div><h1>{activePlayer}</h1></div><div className={`timer ${seconds <= 10 ? 'urgent' : seconds <= 30 ? 'warn' : ''}`} role="timer" aria-label="Time left"><span>TIME LEFT</span><strong>{formatTime(seconds)}</strong></div></div>
      <div className="progress"><div style={{ width: `${(seconds / turnSeconds) * 100}%` }}/></div>

      {pickingCategory ? <div className="picker">
        <div className="picker-head"><button className="back-link" onClick={() => setPickingCategory(false)}>← Back to my word</button><span className="timer-note">⏱ Time is still running</span></div>
        <h2>Change category</h2>
        <div className="chip-grid">{[{ id: 'all', name: 'All categories' }, ...modeCategories].map(c => <button key={c.id} type="button" aria-pressed={category === c.id} className={`chip ${category === c.id ? 'selected' : ''}`} onClick={() => setCategory(c.id)}>{c.name}{c.count ? <small>{c.count}</small> : null}</button>)}</div>
        <div className="game-actions">
          <button className="secondary" onClick={() => setPickingCategory(false)}>Keep my word <span>↩</span></button>
          <button className="primary" onClick={drawFromPicker} disabled={busy}>New word now <span>{categoryLabel}</span></button>
        </div>
      </div> : <div className="game-body"><div className="game-main">
        <div className="word-card"><div className="word-top"><span>YOUR WORD</span>{word && <span className={`difficulty-tag ${word.difficulty}`}>{word.difficulty} · {pointsFor(word.difficulty)} point{pointsFor(word.difficulty) > 1 ? 's' : ''}</span>}</div>
          {word ? <><div className="secret-word">{word.word}</div><div className="word-category">{word.category}</div></> : <div className="secret-word waiting">{busy ? 'Choosing a word…' : 'No word available'}</div>}
          <div className="mode-hint">{selectedMode.icon} <b>{selectedMode.name}:</b> {selectedMode.detail}</div>
        </div>
        <div className="howto"><span className="howto-icon">👀</span><p><b>Don’t show the others.</b></p></div>
        </div><div className="game-side">
        <div className="turn-stats">
          <div><b>{current.guessed}</b><span>Correct</span></div>
          <div><b>{current.skipped}</b><span>Skipped</span></div>
          <div className="points-stat"><b>{current.points}</b><span>Points</span>{pop && <i className="score-pop" key={pop.key}>+{pop.pts}</i>}</div>
        </div>
        <div className="next-word">
          <div className="next-head"><span>NEXT WORD LEVEL</span><button className="text-button" onClick={() => setPickingCategory(true)}>{categoryLabel} · Change category</button></div>
          <DifficultyPicker compact value={difficulty} onChange={setDifficulty} />
        </div>
        {message && <p className="error" role="alert">{message}</p>}
        {word || busy
          ? <div className="game-actions"><button className="secondary" onClick={skipWord} disabled={!word || busy}>Skip <span>↷</span></button><button className="primary" onClick={guessedIt} disabled={!word || busy}>Correct <span>+{pointsFor(word?.difficulty)} pts</span></button></div>
          : <div className="game-actions single"><button className="primary" onClick={() => drawWord()}>Get a new word <span>↻</span></button></div>}
        <div className="game-footer"><span/><button className="text-button" onClick={requestEndTurn}>{confirmEnd ? 'Tap again to end' : 'End turn'}</button></div>
      </div></div>}
    </section>}

    {phase === 'results' && <section className="panel results">
      <div className="trophy">{topPoints > 0 ? '🏆' : '🎲'}</div>
      {topPoints > 0 ? <>
        <h1>{winners.length === 1 ? 'Winner!' : 'Same score!'}</h1>
        <p className="winner-names">{winners.map(w => w.name).join(' & ')}</p>
        <p className="winner-sub">{winners.length === 1 ? 'wins' : 'share the win'} with {topPoints} point{topPoints > 1 ? 's' : ''}</p>
      </> : <>
        <h1>No points this time</h1>
      </>}
      <div className="summary-stats">
        <div className="stat-chip"><b>{players.length}</b><span>Players</span></div>
        <div className="stat-chip"><b>{totals.guessed}</b><span>Correct</span></div>
        <div className="stat-chip"><b>{totals.skipped}</b><span>Skipped</span></div>
      </div>
      <div className="leaderboard">{ranked.map(r => <div className={`leader-row ${topPoints > 0 && r.rank === 1 ? 'first' : ''}`} key={r.i}>
        <span className="rank">{topPoints > 0 && r.rank <= 3 ? MEDALS[r.rank - 1] : r.rank}</span>
        <div className="leader-info"><b>{r.name}</b><small>{r.guessed} correct · {r.skipped} skipped</small><div className="bar"><i style={{ width: `${topPoints ? (r.points / topPoints) * 100 : 0}%` }}/></div></div>
        <strong>{r.points} <small>pts</small></strong>
        <button className="row-review" aria-expanded={reviewFor === r.i} onClick={() => setReviewFor(reviewFor === r.i ? null : r.i)}>{reviewFor === r.i ? 'Hide' : 'Check'}</button>
        {reviewFor === r.i && <div className="leader-review"><ReviewCard name={r.name} log={logs[r.i] || []} onSet={(k, res) => setResult(r.i, k, res)} onClose={() => setReviewFor(null)} /></div>}
      </div>)}</div>
      <AllTimeBoard board={board} groupName={groupName} />
      {saveError && <p className="error" role="alert">{saveError}</p>}
      <div className="result-actions">
        <button className="primary" onClick={playAgain}>Play again <span>↻</span></button>
        <button className="secondary" onClick={copyResults}>{copied ? '✓ Copied to clipboard' : 'Copy results'}</button>
        <button className="text-button centered" onClick={newGame}>Change players</button>
        <button className="text-button centered" onClick={onExit}>← All games</button>
      </div>
    </section>}
    {timeUp && <TimeUp detail={`${timeUp.name}: ${timeUp.points} pts`} onDone={() => setTimeUp(null)} />}
  </>;
}
