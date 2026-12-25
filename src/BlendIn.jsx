import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import WORDS from '../server/blend-words.json';
import { api, formatTime, joinUrl, nextName, unlockAudio, usePoll, useWakeLock } from './shared.js';
import { HoldCard, QrCode, TimeUp } from './ui.jsx';
import { findSeat } from './JoinRoom.jsx';

const ROUND_MS = 7 * 60 * 1000;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 12;
const STORAGE_KEY = 'blend-in:v1';     // names, scores, used words, chosen way to deal
const HOST_KEY = 'blend-in:host';      // the QR room this device is hosting, so a refresh can return to it. Never the spy or word.
const ROUND_KEY = 'blend-in:round';    // the pass-the-device round in progress, so a refresh can carry on
const PHASES = ['deal', 'ready', 'round', 'peek', 'accuse', 'claim', 'caught', 'guess', 'timeup', 'result'];
const ALL_WORDS = Object.entries(WORDS).flatMap(([category, list]) => list.map(word => ({ word, category })));

const read = key => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; } };
const write = (key, value) => { try { value ? localStorage.setItem(key, JSON.stringify(value)) : localStorage.removeItem(key); } catch { /* storage unavailable */ } };
const loadStore = () => read(STORAGE_KEY);
const saveStore = patch => write(STORAGE_KEY, { ...loadStore(), ...patch });
const usedWords = () => { const u = loadStore().used; return Array.isArray(u) ? u : []; };
const randomInt = n => Math.floor(Math.random() * n);
const scoreKey = name => name.trim().toLowerCase();
const timeLeft = s => Math.max(0, Math.min(ROUND_MS, Number(s.deadline ? s.deadline - Date.now() : s.remaining ?? ROUND_MS) || 0));
const seats = (list, count) => Array.isArray(list) ? list.filter(i => Number.isInteger(i) && i >= 0 && i < count) : [];

// The saved pass-the-device round, or null. Anything that doesn't make sense is thrown away.
function loadRound() {
  const saved = read(ROUND_KEY);
  const r = saved.round;
  const names = r?.players;
  const seat = i => Number.isInteger(i) && i >= 0 && i < names.length;
  const ok = PHASES.includes(saved.phase)
    && Array.isArray(names) && names.length >= MIN_PLAYERS && names.length <= MAX_PLAYERS && names.every(n => typeof n === 'string')
    && seat(r.spy) && seat(r.starter)
    && typeof r.id === 'string' && typeof r.word === 'string' && !!r.word && typeof r.category === 'string'
    && (saved.phase !== 'result' || ['spy', 'group'].includes(saved.result?.winner));
  if (!ok) { write(ROUND_KEY, null); return null; }
  return saved;
}

// What there is to resume: this phone's seat, then a hosted room, then a pass-the-device round.
export async function findSaved() {
  const seat = await findSeat();
  if (seat && !seat.closed) return seat;
  let closed = !!seat?.closed;
  const host = read(HOST_KEY);
  if (host.code) {
    let gone = false;
    try { await api(`rooms/${host.code}`, { key: host.hostKey }); }
    catch (e) { gone = e.status === 404 || e.status === 401; }
    if (gone) { write(HOST_KEY, null); closed = true; }
    else return {
      detail: `Room ${host.code}`,
      ask: 'Close this room? Everyone must scan again.',
      resume: () => saveStore({ mode: 'qr' }),
      clear: async () => { await api(`rooms/${host.code}`, { method: 'DELETE', key: host.hostKey }).catch(() => {}); write(HOST_KEY, null); }
    };
  }
  const saved = loadRound();
  if (saved && saved.phase !== 'result') return {
    detail: saved.round.players.join(', '),
    ask: 'Start over? This round will be lost.',
    resume: () => saveStore({ mode: 'pass' }),
    clear: async () => write(ROUND_KEY, null)
  };
  return closed ? { closed: true } : null;
}

// Pass mode: "Pass to Sam" first, then the card, so the previous player never sees the next one's secret.
function PassCard({ name, text, doneLabel, onDone }) {
  const [confirmed, setConfirmed] = useState(false);
  const [seen, setSeen] = useState(false);
  if (!confirmed) return <>
    <h1 className="ready-title bi-name">Pass to {name}</h1>
    <button type="button" className="primary start" onClick={() => setConfirmed(true)}>I’m {name} <span>→</span></button>
  </>;
  return <>
    <h1 className="ready-title bi-name">{name}</h1>
    <HoldCard text={text} onSeen={() => setSeen(true)} />
    <button type="button" className="primary start" disabled={!seen} onClick={onDone}>{doneLabel} <span>→</span></button>
  </>;
}

function PlayerGrid({ players, selected, onPick, disabled = () => false }) {
  return <div className="player-picks">{players.map((name, i) => <div className="player-slot" key={i}>
    <button type="button" disabled={disabled(i)} aria-pressed={selected === i} className={`player-pick ${selected === i ? 'selected' : ''} ${disabled(i) ? 'done' : ''}`} onClick={() => onPick(i)}>
      <span className="avatar">{name.charAt(0).toUpperCase()}</span>
      <div><b>{name}</b></div>
    </button>
  </div>)}</div>;
}

export default function BlendIn({ onExit, resume: reopened, note, guard }) {   // reopened: 'refresh' | 'tapped' | null
  const [mode, setMode] = useState(() => loadStore().mode === 'qr' ? 'qr' : 'pass');
  const [players, setPlayers] = useState(() => {
    const saved = loadStore().players;
    return Array.isArray(saved) && saved.length >= MIN_PLAYERS ? saved.slice(0, MAX_PLAYERS).map(String) : ['Player 1', 'Player 2', 'Player 3'];
  });
  const [scores, setScores] = useState(() => loadStore().scores || {});
  // setup | lobby | deal | ready | round | peek | accuse | claim | caught | guess | timeup | result
  const [phase, setPhase] = useState('setup');
  const [round, setRound] = useState(null);          // { players, category, starter, spy?, word?, no? }: QR rounds get spy and word only on reveal
  const [dealIndex, setDealIndex] = useState(0);
  const [accusedBy, setAccusedBy] = useState([]);
  const [accuser, setAccuser] = useState(null);
  const [suspect, setSuspect] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [returnTo, setReturnTo] = useState('round');
  const [route, setRoute] = useState('early');       // how the spy got to guess: early | caught
  const [peekFor, setPeekFor] = useState(null);
  const [result, setResult] = useState(null);        // { winner, spy, word }
  const [seconds, setSeconds] = useState(ROUND_MS / 1000);
  const [timeUp, setTimeUp] = useState(false);       // the alarm overlay
  const [message, setMessage] = useState(note || '');
  const [busy, setBusy] = useState(false);
  const [room, setRoom] = useState(null);            // { code, hostKey, playerKey? }
  const [members, setMembers] = useState([]);        // people in the QR room
  const [hostCard, setHostCard] = useState(null);
  const [address, setAddress] = useState(() => loadStore().address || '');
  const [hostName, setHostName] = useState('');
  const [offline, setOffline] = useState(false);
  // Loading the hosted room again after a refresh or Resume.
  const [restoring, setRestoring] = useState(() => { const s = read(HOST_KEY); return !!reopened && loadStore().mode === 'qr' && !!s.code; });
  const [muted, setMuted] = useState(false);         // a restored clock: browsers need a tap before any sound
  const deadlineRef = useRef(0);
  const remainingRef = useRef(ROUND_MS);
  const scoredRef = useRef(false);

  const qr = mode === 'qr';
  useWakeLock(phase !== 'setup' && phase !== 'result');
  useEffect(() => { window.scrollTo(0, 0); }, [phase, dealIndex, peekFor]);

  function outOfTime() {
    remainingRef.current = 0;
    setSeconds(0); setSuspect(null); setConfirming(false); setTimeUp(true); setPhase('timeup');
  }

  // The clock runs off a fixed deadline and only while the round screen is showing; other screens pause it.
  useEffect(() => {
    if (phase !== 'round') return;
    const tick = () => {
      const left = Math.max(0, deadlineRef.current - Date.now());
      setSeconds(Math.ceil(left / 1000));
      if (left === 0) outOfTime();
    };
    tick();
    const id = setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [phase]);

  // Remember the round and the clock, so a refresh can carry on. Nothing is cleared here: see the places that leave.
  useEffect(() => {
    const clock = phase === 'round' ? { deadline: deadlineRef.current } : { remaining: remainingRef.current };
    if (qr) { if (room) write(HOST_KEY, { ...room, ...clock, accusedBy, roundNo: round?.no, phase, route, returnTo }); }
    else if (phase !== 'setup' && round) write(ROUND_KEY, { phase, round, dealIndex, accusedBy, route, returnTo, result, ...clock });
  }, [room, phase, round, dealIndex, accusedBy, route, returnTo, result]);

  // After a refresh, go straight back to where the game was.
  useLayoutEffect(() => {
    if (restoring) loadRoom();
    else if (reopened && !qr) { const saved = loadRound(); if (saved) restoreRound(saved); }
  }, []);

  useEffect(() => {
    if (!muted) return;
    const tap = () => { unlockAudio(); setMuted(false); };
    document.addEventListener('pointerdown', tap);
    return () => document.removeEventListener('pointerdown', tap);
  }, [muted]);

  usePoll(async () => {
    try {
      const view = await api(`rooms/${room.code}`, { key: room.hostKey });
      setMembers(view.players); setOffline(false);
    } catch (e) {
      if (e.status === 404 || e.status === 401) { forgetRoom(); setMessage('The room closed.'); setPhase('setup'); }
      else setOffline(true);
    }
  }, 2000, !!room && (phase === 'lobby' || phase === 'result'));

  function forgetRoom() { write(HOST_KEY, null); setRoom(null); setMembers([]); }

  // Runs a server action, keeping the screen as it is if it fails.
  async function attempt(action) {
    if (busy) return;
    setBusy(true); setMessage('');
    try { await action(); }
    catch (e) { setMessage(e.status ? e.message : 'Can’t reach the server. Try again.'); }
    setBusy(false);
  }

  function chooseMode(m) { setMode(m); setMessage(''); saveStore({ mode: m }); }

  function resetRoundState() {
    setDealIndex(0); setAccusedBy([]); setAccuser(null); setSuspect(null); setConfirming(false);
    setPeekFor(null); setResult(null); setMessage(''); setTimeUp(false); setHostCard(null);
    remainingRef.current = ROUND_MS; setSeconds(ROUND_MS / 1000); scoredRef.current = false;
  }

  function markUsed(word) {
    const used = usedWords();
    if (!used.includes(word)) saveStore({ used: [...used, word] });
  }

  function deal(names) {
    let used = new Set(usedWords());
    let pool = ALL_WORDS.filter(w => !used.has(w.word));
    if (!pool.length) { saveStore({ used: [] }); pool = ALL_WORDS; }
    const { word, category } = pool[randomInt(pool.length)];
    markUsed(word);
    resetRoundState();
    setRound({ id: `${Date.now().toString(36)}-${randomInt(1e6)}`, players: names, word, category, spy: randomInt(names.length), starter: randomInt(names.length) });
    setPhase('deal');
  }

  function startPass() {
    const names = players.map(p => p.trim()).filter(Boolean);
    if (names.length < MIN_PLAYERS) { setMessage(`Add at least ${MIN_PLAYERS} players.`); return; }
    if (new Set(names.map(scoreKey)).size !== names.length) { setMessage('Use a different name for each player.'); return; }
    const saved = loadRound();
    if (saved && saved.phase !== 'result' && !window.confirm('Start over? The saved round will be lost.')) return;
    setPlayers(names); saveStore({ players: names }); deal(names);
  }

  const openRoom = () => attempt(async () => {
    const old = read(HOST_KEY);   // close the previous room so its phones don't wait forever
    if (old.code) await api(`rooms/${old.code}`, { method: 'DELETE', key: old.hostKey }).catch(() => {});
    const created = await api('rooms', { method: 'POST' });
    write(HOST_KEY, created);   // at once, so leaving now can't lose the room
    resetRoundState(); setRoom(created); setMembers([]); setPhase('lobby');
  });

  const startQrRound = () => attempt(async () => {
    const next = await api(`rooms/${room.code}/round`, { method: 'POST', key: room.hostKey, body: { exclude: usedWords() } });
    if (next.reset) saveStore({ used: [] });
    resetRoundState();
    setRound({ players: next.players, category: next.category, starter: next.starter, no: next.roundNo });
    setPhase('ready');
  });

  // Puts the clock and used votes back. A running clock kept running while the page was away.
  function restoreClock(saved) {
    remainingRef.current = timeLeft(saved);
    deadlineRef.current = Date.now() + remainingRef.current;
    setSeconds(Math.ceil(remainingRef.current / 1000));
    setRoute(saved.route === 'caught' ? 'caught' : 'early');
    setReturnTo(saved.returnTo === 'timeup' ? 'timeup' : 'round');
  }

  function restoreRound(saved) {
    const { round: r, phase: was } = saved;
    resetRoundState();
    restoreClock(saved);
    setRound(r);
    setDealIndex(Math.max(0, Math.min(r.players.length - 1, Number(saved.dealIndex) || 0)));
    setAccusedBy(seats(saved.accusedBy, r.players.length));
    if (was === 'result') {
      award(r.id, r.players, r.spy, saved.result.winner);
      scoredRef.current = true;
      setResult({ winner: saved.result.winner, spy: r.spy, word: r.word });
    }
    if (was === 'round' && reopened === 'refresh') setMuted(true);
    setPhase(was);
  }

  // Stays on the loading screen while the server can't be reached; a closed room goes to setup.
  async function loadRoom() {
    let loaded = false;
    await resumeRoom(() => { loaded = true; });
    setRestoring(!loaded && !!read(HOST_KEY).code);
  }

  const resumeRoom = done => attempt(async () => {
    const saved = read(HOST_KEY);
    let view;
    try { view = await api(`rooms/${saved.code}`, { key: saved.hostKey }); }
    catch (e) { if (e.status === 404 || e.status === 401) write(HOST_KEY, null); throw e; }
    done();
    resetRoundState();
    setRoom({ code: saved.code, hostKey: saved.hostKey, playerKey: saved.playerKey, playerId: saved.playerId });
    setMembers(view.players);
    if (view.status === 'lobby' || (view.status === 'over' && saved.phase === 'lobby')) { setPhase('lobby'); return; }
    const r = { ...view.round, no: view.roundNo };
    setRound(r);
    if (view.status === 'over') {
      award(`${saved.code}:${r.no}`, r.players, r.spy, r.winner);
      scoredRef.current = true;
      setResult({ winner: r.winner, spy: r.spy, word: r.word });
      setPhase('result');
      return;
    }
    // A round is running. What was saved counts only if it is about this round.
    if (saved.roundNo !== view.roundNo) { setPhase('ready'); return; }
    restoreClock(saved);
    setAccusedBy(seats(saved.accusedBy, r.players.length));
    // Trust the saved screen, not "revealed": a vote reveals before it knows whether it was right.
    let next = ['ready', 'round', 'accuse', 'claim', 'caught', 'guess', 'timeup'].includes(saved.phase) ? saved.phase : 'ready';
    if ((next === 'caught' || next === 'guess') && r.spy === undefined) next = 'ready';
    if (next === 'ready' && !timeLeft(saved)) next = 'timeup';
    if (next === 'round' && reopened === 'refresh') setMuted(true);
    setPhase(next);
  });

  const closeRoom = () => {
    if (!window.confirm('Close this room?')) return;
    api(`rooms/${room.code}`, { method: 'DELETE', key: room.hostKey }).catch(() => {});
    forgetRoom(); setPhase('setup');
  };

  const addHost = () => attempt(async () => {
    const me = await api(`rooms/${room.code}/players`, { method: 'POST', body: { name: hostName } });
    setRoom(r => ({ ...r, playerKey: me.key, playerId: me.id }));
    setMembers(m => [...m, { id: me.id, name: me.name }]);
  });
  const removeMember = member => {
    if (!window.confirm(`Remove ${member.name}?`)) return;
    attempt(async () => {
      await api(`rooms/${room.code}/players/${member.id}`, { method: 'DELETE', key: room.hostKey });
      setMembers(m => m.filter(p => p.id !== member.id));
      if (member.id === room.playerId) setRoom(r => ({ ...r, playerKey: undefined, playerId: undefined }));
    });
  };
  const showHostCard = () => attempt(async () => setHostCard((await api(`rooms/${room.code}`, { key: room.playerKey })).card));
  function voteBack() {
    setConfirming(false);
    if (suspect !== null) setSuspect(null);
    else if (accuser !== null) setAccuser(null);
    else resume();
  }

  function pauseTo(next) {
    remainingRef.current = Math.max(0, deadlineRef.current - Date.now());
    setSeconds(Math.ceil(remainingRef.current / 1000));
    setAccuser(null); setSuspect(null); setConfirming(false); setPeekFor(null); setMessage('');
    if (remainingRef.current) setPhase(next); else outOfTime();
  }
  function resume() {
    unlockAudio();
    deadlineRef.current = Date.now() + remainingRef.current;
    setMessage(''); setPhase('round');
  }

  // The spy and the word: known locally in pass mode, asked from the server in QR mode.
  async function reveal() {
    if (!qr) return { spy: round.spy, word: round.word };
    const secret = await api(`rooms/${room.code}/reveal`, { method: 'POST', key: room.hostKey, body: { roundNo: round.no } });
    setRound(r => ({ ...r, ...secret }));
    return secret;
  }

  // Spy win: 2 points to the spy. Group win: 1 point to everyone else.
  // The round's id is saved with the scores, so a refresh can never count a round twice.
  function award(id, names, spy, winner) {
    const store = loadStore();
    if (store.lastScored === id) return;
    const next = { ...store.scores };
    names.forEach((name, i) => {
      const pts = winner === 'spy' ? (i === spy ? 2 : 0) : (i === spy ? 0 : 1);
      next[scoreKey(name)] = (next[scoreKey(name)] || 0) + pts;
    });
    saveStore({ scores: next, lastScored: id }); setScores(next);
  }

  async function settle(winner) {
    if (scoredRef.current) return;
    const secret = qr ? await api(`rooms/${room.code}/finish`, { method: 'POST', key: room.hostKey, body: { roundNo: round.no, winner } }) : { spy: round.spy, word: round.word };
    scoredRef.current = true;
    markUsed(secret.word);
    award(qr ? `${room.code}:${round.no}` : round.id, round.players, secret.spy, winner);
    setRound(r => ({ ...r, ...secret }));
    setResult({ winner, ...secret }); setPhase('result');
  }
  const finishRound = winner => attempt(() => settle(winner));

  const convict = () => {
    if (!confirming) { setConfirming(true); return; }
    attempt(async () => {
      const secret = await reveal();
      if (suspect === secret.spy) { setRoute('caught'); setPhase('caught'); }
      else await settle('spy');   // wrong person: the spy wins straight away
    });
  };

  const claim = () => {
    if (!confirming) { setConfirming(true); return; }
    attempt(async () => { await reveal(); setRoute('early'); setPhase('caught'); });
  };

  function cancelRound() {
    if (!window.confirm('End this round? Nobody scores.')) return;
    if (!qr) { write(ROUND_KEY, null); setRound(null); setPhase('setup'); return; }
    attempt(async () => {
      const secret = await api(`rooms/${room.code}/finish`, { method: 'POST', key: room.hostKey, body: { roundNo: round.no, winner: null } });
      markUsed(secret.word);
      setRound(null); setPhase('lobby');
    });
  }

  function openCard() {
    pauseTo('peek');
    if (!qr) return;
    setHostCard(null);
    showHostCard();
  }

  // Leaving from the result screen: this round is done, so a refresh must not bring it back.
  function changePlayers() {
    if (!qr) write(ROUND_KEY, null);
    setMessage(''); setRound(null); setPhase(qr ? 'lobby' : 'setup');
  }
  function leaveResult() {
    onExit();
  }

  // Leaving by Home loses nothing: a running clock is paused, and a finished pass round is forgotten.
  if (guard) guard.current = () => {
    if (!qr && phase === 'result') write(ROUND_KEY, null);
    if (phase === 'round') {
      const key = qr ? HOST_KEY : ROUND_KEY;
      const { deadline, ...saved } = read(key);
      write(key, { ...saved, remaining: Math.max(0, deadlineRef.current - Date.now()) });
    }
    return true;
  };

  function resetScores() {
    if (!window.confirm('Reset all scores?')) return;
    saveStore({ scores: {} }); setScores({});
  }

  const error = message && <p className="error" role="alert">{message}</p>;
  const screenHint = !('wakeLock' in navigator) && <p className="intro bi-hint">Keep the screen on. Turn off auto-lock.</p>;
  const spyName = round?.players[round.spy];
  const endButton = <button type="button" className="text-button centered" onClick={cancelRound}>End round</button>;
  const paused = <div className="eyebrow">PAUSED · {formatTime(seconds)}</div>;
  const claimButton = from => <button type="button" className="secondary" onClick={() => { setReturnTo(from); if (from === 'round') pauseTo('claim'); else { setConfirming(false); setPhase('claim'); } }}>I’m the spy <span aria-hidden="true">🕵️</span></button>;

  function screen() {
    if (restoring) return <section className="panel ready bi-center">
      <h1 className="ready-title">{message ? 'No connection' : 'Loading…'}</h1>
      {error}{message && <button type="button" className="primary start" disabled={busy} onClick={loadRoom}>Try again <span>↻</span></button>}
      <button type="button" className="text-button centered" onClick={onExit}>← All games</button>
    </section>;

    if (phase === 'setup') {
      const scored = players.map(p => p.trim()).filter(p => scores[scoreKey(p)] !== undefined);
      return <section className="panel setup">
        <button type="button" className="back-link" onClick={onExit}>← All games</button>
        <h1>Blend <span>In</span></h1>
        <div className="bi-modes" role="group" aria-label="How to deal">
          {[['pass', '📱', 'Share this device'], ['qr', '🔳', 'Scan QR code']].map(([id, icon, label]) => <button key={id} type="button" aria-pressed={mode === id} className={`mode-card ${mode === id ? 'selected' : ''}`} onClick={() => chooseMode(id)}><span>{icon}</span><b>{label}</b></button>)}
        </div>
        {qr ? <>
          {error}
          <button type="button" className="primary start" disabled={busy} onClick={openRoom}>Make QR code <span>→</span></button>
        </> : <>
          <div className="player-list">{players.map((p, i) => <div className="player-input" key={i}><span className="player-number">{i + 1}</span><input aria-label={`Player ${i + 1} name`} value={p} maxLength="24" onFocus={e => e.target.select()} onChange={e => setPlayers(list => list.map((n, k) => k === i ? e.target.value : n))} placeholder={`Player ${i + 1}`}/>{players.length > MIN_PLAYERS && <button type="button" className="remove" onClick={() => setPlayers(list => list.filter((_, k) => k !== i))} aria-label={`Remove ${p}`}>×</button>}</div>)}</div>
          <button type="button" className="add-player" onClick={() => setPlayers(list => [...list, nextName(list)])} disabled={players.length >= MAX_PLAYERS}>＋ Add player</button>
          {error}
          <button type="button" className="primary start" onClick={startPass}>Start <span>→</span></button>
          {scored.length > 0 && <p className="fine-print">{scored.map(p => `${p} ${scores[scoreKey(p)]}`).join(' · ')} · <button type="button" className="text-button" onClick={resetScores}>Reset scores</button></p>}
        </>}
      </section>;
    }

    if (phase === 'lobby') {
      const url = joinUrl(room.code, address);
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
      const joined = !!room.playerKey;
      return <section className="panel ready bi-center">
        <div className="eyebrow">ROOM {room.code}</div>
        <h1 className="ready-title">{url ? 'Scan to join' : 'Type the address to get the QR code'}</h1>
        {local && <label className="bi-address">This computer’s Wi-Fi address<span className="player-input group-name"><input placeholder="192.168.1.20" inputMode="decimal" value={address} onChange={e => { setAddress(e.target.value); saveStore({ address: e.target.value }); }} /></span></label>}
        {offline && <p className="error" role="alert">Connecting again…</p>}
        {url && <><QrCode url={url} /><p className="bi-link">{url}</p></>}
        <div className="section-heading"><h2>Players</h2><span>{members.length}/{MAX_PLAYERS}</span></div>
        <ul className="bi-members">{members.map(p => <li key={p.id}>{p.name}<button type="button" aria-label={`Remove ${p.name}`} onClick={() => removeMember(p)}>×</button></li>)}</ul>
        {!joined && <form className="bi-host" onSubmit={e => { e.preventDefault(); addHost(); }}>
          <div className="player-input"><input aria-label="Your name" placeholder="Your name" maxLength="24" value={hostName} onChange={e => setHostName(e.target.value)} /></div>
          <button type="submit" className="secondary" disabled={!hostName.trim() || busy}>I’m playing too</button>
        </form>}
        {error}
        <button type="button" className="primary start" disabled={members.length < MIN_PLAYERS || busy} onClick={startQrRound}>{members.length < MIN_PLAYERS ? `Need ${MIN_PLAYERS} players` : 'Start'} <span>→</span></button>
        <button type="button" className="text-button centered" onClick={closeRoom}>Close room</button>
      </section>;
    }

    if (phase === 'deal') return <section className="panel ready bi-center">
      <div className="eyebrow">{dealIndex + 1} / {round.players.length}</div>
      <PassCard key={dealIndex} name={round.players[dealIndex]} text={dealIndex === round.spy ? 'Spy' : round.word} doneLabel="Next"
        onDone={() => dealIndex + 1 < round.players.length ? setDealIndex(dealIndex + 1) : setPhase('ready')} />
      {endButton}
    </section>;

    if (phase === 'ready') return <section className="panel ready bi-center">
      <span className="category-chip">{round.category}</span>
      <h1 className="ready-title bi-name">{round.players[round.starter]} asks first</h1>
      {qr && <p className="intro bi-hint">Check your phone.</p>}
      {screenHint}
      {qr && room?.playerKey && (hostCard ? <HoldCard text={hostCard} /> : <button type="button" className="secondary bi-hold" disabled={busy} onClick={showHostCard}>My card</button>)}
      <button type="button" className="primary start" onClick={resume}>Start <span>→</span></button>
      {error}{endButton}
    </section>;

    if (phase === 'round') return <section className="panel game-panel bi-center">
      <span className="category-chip">{round.category}</span>
      {muted && <p className="intro bi-hint">Tap the screen to turn the sound on.</p>}
      <div className={`bi-clock ${seconds <= 10 ? 'urgent' : seconds <= 30 ? 'warn' : ''}`} role="timer" aria-label="Time left">{formatTime(seconds)}</div>
      <div className="progress"><div style={{ width: `${(seconds * 1000 / ROUND_MS) * 100}%` }}/></div>
      <p className="intro bi-asks">{round.players[round.starter]} asks first</p>
      <div className="bi-actions">
        <button type="button" className="primary" disabled={accusedBy.length >= round.players.length} onClick={() => pauseTo('accuse')}>Vote <span>☝</span></button>
        {claimButton('round')}
        {(!qr || room?.playerKey) && <button type="button" className="secondary" onClick={openCard}>My card <span>👀</span></button>}
      </div>
      {error}{endButton}
    </section>;

    if (phase === 'peek') return <section className="panel ready bi-center">
      {paused}
      {qr ? <>
        {hostCard ? <HoldCard text={hostCard} /> : <p className="intro">Loading…</p>}
        {error}
        <button type="button" className="primary start" onClick={resume}>Done <span>→</span></button>
      </> : peekFor === null ? <>
        <h1 className="ready-title">Whose card?</h1>
        <PlayerGrid players={round.players} onPick={setPeekFor} />
        <button type="button" className="text-button centered" onClick={resume}>Back</button>
      </> : <>
        <PassCard name={round.players[peekFor]} text={peekFor === round.spy ? 'Spy' : round.word} doneLabel="Done" onDone={resume} />
        <button type="button" className="text-button centered" onClick={() => setPeekFor(null)}>Back</button>
      </>}
    </section>;

    if (phase === 'accuse') return <section className="panel ready">
      {paused}
      {accuser === null ? <>
        <h1 className="ready-title">Who is voting?</h1>
        <PlayerGrid players={round.players} onPick={setAccuser} disabled={i => accusedBy.includes(i)} />
      </> : suspect === null ? <>
        <h1 className="ready-title">Who is the spy?</h1>
        <PlayerGrid players={round.players} onPick={setSuspect} disabled={i => i === accuser} />
      </> : <>
        <h1 className="ready-title bi-name">Is it {round.players[suspect]}?</h1>
        <div className="result-actions">
          <button type="button" className="primary" disabled={busy} onClick={convict}>{confirming ? 'Tap again to show' : 'Yes, all agree'} <span>✓</span></button>
          <button type="button" className="secondary" onClick={() => { setAccusedBy(a => [...a, accuser]); resume(); }}>No <span>↩</span></button>
        </div>
        {error}
      </>}
      <button type="button" className="text-button centered" onClick={voteBack}>Back</button>
    </section>;

    if (phase === 'timeup') return <section className="panel ready bi-timeup">
      <div className="bi-clock urgent">0:00</div>
      <h1 className="ready-title">Who is the spy?</h1>
      <PlayerGrid players={round.players} selected={suspect} onPick={i => { setSuspect(i); setConfirming(false); }} />
      <div className="result-actions">
        <button type="button" className="primary" disabled={suspect === null || busy} onClick={convict}>{suspect === null ? 'Pick a player' : confirming ? 'Tap again to show' : `Yes, all agree: ${round.players[suspect]}`} <span>✓</span></button>
        <button type="button" className="secondary" disabled={busy} onClick={() => finishRound('spy')}>We don’t agree <span>✕</span></button>
        {claimButton('timeup')}
      </div>
      {error}{endButton}
    </section>;

    if (phase === 'claim') return <section className="panel ready bi-center">
      {returnTo === 'round' && paused}
      <h1 className="ready-title">Are you the spy?</h1>
      <div className="result-actions">
        <button type="button" className="primary" disabled={busy} onClick={claim}>{confirming ? 'Tap again to show' : 'Yes, I’m the spy'} <span>→</span></button>
        <button type="button" className="secondary" onClick={() => { setConfirming(false); if (returnTo === 'round') resume(); else setPhase(returnTo); }}>Back <span>↩</span></button>
      </div>
      {error}
    </section>;

    if (phase === 'caught') return <section className="panel ready bi-center">
      <h1 className="ready-title bi-name">{spyName} is the spy!</h1>
      <p className="intro bi-hint">Say the word you think it is.</p>
      <button type="button" className="primary start" onClick={() => setPhase('guess')}>Show word <span>→</span></button>
      {route === 'early' && <button type="button" className="text-button centered" onClick={cancelRound}>Mistake? End round</button>}
      {error}
    </section>;

    if (phase === 'guess') return <section className="panel ready bi-center">
      <p className="bi-reveal">{round.word}</p>
      <h1 className="ready-title">Was {spyName} right?</h1>
      <div className="result-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => finishRound('spy')}>Right <span>✓</span></button>
        <button type="button" className="secondary" disabled={busy} onClick={() => finishRound('group')}>Wrong <span>✕</span></button>
      </div>
      {error}
    </section>;

    const ranked = round.players.map((name, i) => ({ name, i, score: scores[scoreKey(name)] || 0 })).sort((a, b) => b.score - a.score);
    return <section className="panel results">
      <div className="trophy">{result.winner === 'spy' ? '🕵️' : '🏆'}</div>
      <h1>{result.winner === 'spy' ? 'Spy wins!' : 'Group wins!'}</h1>
      <p className="bi-reveal">{result.word}</p>
      <p>Spy: <b>{round.players[result.spy]}</b></p>
      <div className="section-heading"><h2>Total points</h2></div>
      <div className="leaderboard">{ranked.map(r => <div className="leader-row" key={r.i}>
        <div className="leader-info"><b>{r.name}</b></div>
        <strong>{r.score} <small>pts</small></strong>
      </div>)}</div>
      {error}
      <div className="result-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => qr ? startQrRound() : deal(round.players)}>Play again <span>↻</span></button>
        <button type="button" className="secondary" onClick={changePlayers}>Change players</button>
        <button type="button" className="text-button centered" onClick={leaveResult}>← All games</button>
      </div>
    </section>;
  }

  return <>
    {screen()}
    {timeUp && <TimeUp detail="Vote now." onDone={() => setTimeUp(false)} />}
  </>;
}
