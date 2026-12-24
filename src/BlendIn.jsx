import React, { useEffect, useRef, useState } from 'react';
import LOCATIONS from './locations.js';
import { formatTime, useWakeLock } from './shared.js';

const ROUND_MS = 8 * 60 * 1000;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 12;
const HOLD_MS = 600;                 // a card must be held this long before the device can move on
const STORAGE_KEY = 'blend-in:v1';   // player names, running score and recently used places. Never the current round.
const SORTED_PLACES = [...LOCATIONS].sort((a, b) => a.name.localeCompare(b.name));

const loadStore = () => { try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { return {}; } };
const saveStore = patch => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...loadStore(), ...patch })); } catch { /* storage unavailable */ } };
const randomInt = n => Math.floor(Math.random() * n);
const shuffle = list => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const scoreKey = name => name.trim().toLowerCase();

// The secret is only in the page while the button is held. Spy and non-spy cards share one layout,
// so a glance at the screen from across the table gives nothing away.
function HoldCard({ round, index, onSeen }) {
  const [held, setHeld] = useState(false);
  const timer = useRef(null);
  const isSpy = index === round.spy;

  function show() {
    if (timer.current) return;
    setHeld(true);
    timer.current = setTimeout(() => onSeen?.(), HOLD_MS);
  }
  function hide() {
    clearTimeout(timer.current); timer.current = null;
    setHeld(false);
  }
  useEffect(() => {
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', hide);
    return () => { clearTimeout(timer.current); window.removeEventListener('blur', hide); document.removeEventListener('visibilitychange', hide); };
  }, []);

  const isHoldKey = e => e.key === ' ' || e.key === 'Enter';
  return <>
    <div className="bi-card">
      {held ? <>
        <span className="bi-card-label">YOUR CARD</span>
        <strong>{isSpy ? 'You’re the spy' : round.location.name}</strong>
        <span className="bi-card-line">{isSpy ? 'Blend in. Work out where you are.' : `You are: ${round.roles[index]}`}</span>
      </> : <>
        <span className="bi-card-label">CARD HIDDEN</span>
        <strong>🤫</strong>
        <span className="bi-card-line">Make sure only you can see the screen.</span>
      </>}
    </div>
    <button type="button" className="secondary bi-hold"
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); show(); }}
      onPointerUp={hide} onPointerCancel={hide} onLostPointerCapture={hide} onBlur={hide}
      onContextMenu={e => e.preventDefault()}
      onKeyDown={e => { if (isHoldKey(e)) { e.preventDefault(); if (!e.repeat) show(); } }}
      onKeyUp={e => { if (isHoldKey(e)) { e.preventDefault(); hide(); } }}>Hold to see your card</button>
  </>;
}

// "Pass to Sam" first, then the card, so the previous player never sees the next one's secret.
function PrivateCard({ round, index, doneLabel, onDone }) {
  const [confirmed, setConfirmed] = useState(false);
  const [seen, setSeen] = useState(false);
  const name = round.players[index];
  if (!confirmed) return <>
    <h1 className="ready-title bi-name">Pass to {name}</h1>
    <p className="intro">Everyone else: look away.</p>
    <button type="button" className="primary start" onClick={() => setConfirmed(true)}>I’m {name} <span>→</span></button>
  </>;
  return <>
    <h1 className="ready-title bi-name">{name}</h1>
    <HoldCard round={round} index={index} onSeen={() => setSeen(true)} />
    <button type="button" className="primary start" disabled={!seen} onClick={onDone}>{doneLabel} <span>→</span></button>
  </>;
}

function PlayerGrid({ players, selected, onPick, disabled = () => false, note }) {
  return <div className="player-picks">{players.map((name, i) => <div className="player-slot" key={i}>
    <button type="button" disabled={disabled(i)} aria-pressed={selected === i} className={`player-pick ${selected === i ? 'selected' : ''} ${disabled(i) ? 'done' : ''}`} onClick={() => onPick(i)}>
      <span className="avatar">{name.charAt(0).toUpperCase()}</span>
      <div><b>{name}</b>{note && <small>{note(i)}</small>}</div>
    </button>
  </div>)}</div>;
}

export default function BlendIn({ onExit }) {
  const [players, setPlayers] = useState(() => {
    const saved = loadStore().players;
    return Array.isArray(saved) && saved.length >= MIN_PLAYERS ? saved.slice(0, MAX_PLAYERS).map(String) : ['Player 1', 'Player 2', 'Player 3'];
  });
  const [scores, setScores] = useState(() => loadStore().scores || {});
  // setup | deal | ready | round | peek | accuse | claim | caught | guess | timeup | result
  const [phase, setPhase] = useState('setup');
  const [round, setRound] = useState(null);           // { players, spy, location, roles, starter }: memory only
  const [dealIndex, setDealIndex] = useState(0);
  const [accusedBy, setAccusedBy] = useState([]);     // players who have used their one accusation
  const [accuser, setAccuser] = useState(null);
  const [suspect, setSuspect] = useState(null);       // accused player (accusation or final vote)
  const [confirming, setConfirming] = useState(false);
  const [returnTo, setReturnTo] = useState('round');  // where "Go back" on the spy warning leads
  const [guessRoute, setGuessRoute] = useState('early'); // early | caught
  const [guess, setGuess] = useState(null);
  const [peekFor, setPeekFor] = useState(null);
  const [result, setResult] = useState(null);         // { winner: 'spy' | 'group', reason, guess? }
  const [seconds, setSeconds] = useState(ROUND_MS / 1000);
  const [message, setMessage] = useState('');
  const deadlineRef = useRef(0);
  const remainingRef = useRef(ROUND_MS);
  const scoredRef = useRef(false);                    // a round is scored once

  useWakeLock(phase !== 'setup' && phase !== 'result');
  useEffect(() => { window.scrollTo(0, 0); }, [phase, dealIndex, peekFor]);

  // The clock runs off a fixed deadline and only while the round screen is showing; other screens pause it.
  useEffect(() => {
    if (phase !== 'round') return;
    const tick = () => {
      const left = Math.max(0, deadlineRef.current - Date.now());
      setSeconds(Math.ceil(left / 1000));
      if (left === 0) { remainingRef.current = 0; setSuspect(null); setConfirming(false); setPhase('timeup'); }
    };
    tick();
    const id = setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [phase]);

  function pauseTo(next) {
    remainingRef.current = Math.max(0, deadlineRef.current - Date.now());
    setSeconds(Math.ceil(remainingRef.current / 1000));
    setAccuser(null); setSuspect(null); setConfirming(false); setPeekFor(null);
    setPhase(remainingRef.current ? next : 'timeup');
  }
  function resume() { deadlineRef.current = Date.now() + remainingRef.current; setPhase('round'); }

  function deal(names) {
    const recent = loadStore().recent;
    const history = Array.isArray(recent) ? recent : [];
    const keep = Math.floor(LOCATIONS.length / 2);
    const blocked = new Set(history.slice(-keep));
    const pool = LOCATIONS.filter(l => !blocked.has(l.id));
    const location = pool[randomInt(pool.length)];
    const spy = randomInt(names.length);
    const roles = shuffle(location.roles).slice(0, names.length);
    saveStore({ recent: [...history, location.id].slice(-keep) });
    setRound({ players: names, spy, location, roles, starter: randomInt(names.length) });
    setDealIndex(0); setAccusedBy([]); setAccuser(null); setSuspect(null); setConfirming(false);
    setGuess(null); setPeekFor(null); setResult(null); setMessage('');
    remainingRef.current = ROUND_MS; setSeconds(ROUND_MS / 1000); scoredRef.current = false;
    setPhase('deal');
  }

  function startGame() {
    const names = players.map(p => p.trim()).filter(Boolean);
    if (names.length < MIN_PLAYERS) { setMessage(`Add at least ${MIN_PLAYERS} players with names.`); return; }
    if (new Set(names.map(scoreKey)).size !== names.length) { setMessage('Give each player a different name.'); return; }
    setPlayers(names); saveStore({ players: names }); deal(names);
  }

  // Spy win: 2 points to the spy. Group win: 1 point to everyone else.
  function finishRound(outcome) {
    if (scoredRef.current) return;
    scoredRef.current = true;
    const next = { ...loadStore().scores };
    round.players.forEach((name, i) => {
      const pts = outcome.winner === 'spy' ? (i === round.spy ? 2 : 0) : (i === round.spy ? 0 : 1);
      next[scoreKey(name)] = (next[scoreKey(name)] || 0) + pts;
    });
    saveStore({ scores: next }); setScores(next); setResult(outcome); setPhase('result');
  }

  function convict() {
    const name = round.players[suspect];
    if (!confirming) { setConfirming(true); return; }
    if (suspect === round.spy) { setGuess(null); setGuessRoute('caught'); setPhase('caught'); }
    else finishRound({ winner: 'spy', reason: `The group convicted ${name}, who was not the spy.` });
  }

  function lockGuess() {
    const correct = guess === round.location.id;
    const name = round.players[round.spy];
    const said = LOCATIONS.find(l => l.id === guess).name;
    finishRound(correct
      ? { winner: 'spy', reason: `${name} guessed the place correctly.`, guess: said }
      : { winner: 'group', reason: guessRoute === 'caught' ? `${name} was caught and guessed wrong.` : `${name} gave themselves up and guessed wrong.`, guess: said });
  }

  function cancelRound(ask) {
    if (ask && !window.confirm('End this round? Nobody scores.')) return;
    setRound(null); setPhase('setup');
  }

  function resetScores() {
    if (!window.confirm('Reset all Blend In scores?')) return;
    saveStore({ scores: {} }); setScores({});
  }

  const spyName = round?.players[round.spy];
  const places = <div className="bi-places">
    <div className="section-heading"><h2>Possible places</h2><span>{LOCATIONS.length} in all</span></div>
    <ul>{SORTED_PLACES.map(l => <li key={l.id}>{l.name}</li>)}</ul>
  </div>;
  const claimButton = from => <button type="button" className="secondary" onClick={() => { setReturnTo(from); if (from === 'round') pauseTo('claim'); else { setConfirming(false); setPhase('claim'); } }}>I’m the spy <span>🕵️</span></button>;

  if (phase === 'setup') {
    const scored = players.map(p => p.trim()).filter(p => scores[scoreKey(p)] !== undefined);
    return <section className="panel setup">
      <button type="button" className="back-link" onClick={onExit}>← All games</button>
      <div className="eyebrow">BLEND IN</div><h1>Everyone knows where.<br/><span>Except one.</span></h1>
      <p className="intro">You all share a secret place, apart from one spy. Ask each other questions, find the spy, and don’t give the place away. Rounds last 8 minutes.</p>
      <div className="section-heading"><h2>Who’s playing?</h2><span>{players.length}/{MAX_PLAYERS} players</span></div>
      <div className="player-list">{players.map((p, i) => <div className="player-input" key={i}><span className="player-number">{i + 1}</span><input aria-label={`Player ${i + 1} name`} value={p} maxLength="24" onChange={e => setPlayers(list => list.map((n, k) => k === i ? e.target.value : n))} placeholder={`Player ${i + 1}`}/>{players.length > MIN_PLAYERS && <button type="button" className="remove" onClick={() => setPlayers(list => list.filter((_, k) => k !== i))} aria-label="Remove player">×</button>}</div>)}</div>
      <button type="button" className="add-player" onClick={() => setPlayers(list => [...list, `Player ${list.length + 1}`])} disabled={players.length >= MAX_PLAYERS}>＋ Add another player</button>
      <div className="setup-hint">Pass the screen around so everyone can secretly check their card. Then take turns asking one open question, such as “What are you wearing?”</div>
      {message && <p className="error">{message}</p>}
      <button type="button" className="primary start" onClick={startGame}>Deal the cards <span>→</span></button>
      {scored.length > 0 && <p className="fine-print">Scores so far: {scored.map(p => `${p} ${scores[scoreKey(p)]}`).join(' · ')} · <button type="button" className="text-button" onClick={resetScores}>Reset scores</button></p>}
    </section>;
  }

  if (phase === 'deal') return <section className="panel ready bi-center">
    <div className="eyebrow">CARD {dealIndex + 1} OF {round.players.length}</div>
    <PrivateCard key={dealIndex} round={round} index={dealIndex} doneLabel="Hide and pass on"
      onDone={() => dealIndex + 1 < round.players.length ? setDealIndex(dealIndex + 1) : setPhase('ready')} />
    <button type="button" className="text-button centered" onClick={() => cancelRound(true)}>End round</button>
  </section>;

  if (phase === 'ready') return <section className="panel ready bi-center">
    <div className="eyebrow">CARDS ARE DEALT</div>
    <h1 className="ready-title bi-name">{round.players[round.starter]} asks first</h1>
    <p className="intro">Put the device where everyone can see it.</p>
    <button type="button" className="primary start" onClick={resume}>Start the clock <span>→</span></button>
    <button type="button" className="text-button centered" onClick={() => cancelRound(true)}>End round</button>
  </section>;

  if (phase === 'round') return <section className="panel game-panel">
    <div className="bi-round">
      <div>
        <div className="player-turn"><div><div className="muted-label">ASKED FIRST</div><h2 className="bi-starter">{round.players[round.starter]}</h2></div><div className={`timer ${seconds <= 30 ? 'urgent' : ''}`} role="timer" aria-label="Time left"><span>TIME LEFT</span><strong>{formatTime(seconds)}</strong></div></div>
        <div className="progress"><div style={{ width: `${(seconds * 1000 / ROUND_MS) * 100}%` }}/></div>
        <div className="setup-hint">Answer, then ask someone else. Don’t ask back the person who just asked you.</div>
        <div className="bi-actions">
          <button type="button" className="primary" disabled={accusedBy.length >= round.players.length} onClick={() => pauseTo('accuse')}>Accuse someone <span>☝</span></button>
          {claimButton('round')}
          <button type="button" className="secondary" onClick={() => pauseTo('peek')}>Check my card <span>👀</span></button>
        </div>
        <button type="button" className="text-button centered" onClick={() => cancelRound(true)}>End round</button>
      </div>
      {places}
    </div>
  </section>;

  if (phase === 'peek') return <section className="panel ready bi-center">
    <div className="eyebrow">CLOCK PAUSED · {formatTime(seconds)}</div>
    {peekFor === null ? <>
      <h1 className="ready-title">Whose card?</h1>
      <PlayerGrid players={round.players} onPick={setPeekFor} />
      <button type="button" className="text-button centered" onClick={resume}>Cancel</button>
    </> : <>
      <PrivateCard round={round} index={peekFor} doneLabel="Done, restart the clock" onDone={resume} />
      <button type="button" className="text-button centered" onClick={() => setPeekFor(null)}>Back</button>
    </>}
  </section>;

  if (phase === 'accuse') return <section className="panel ready">
    <div className="eyebrow">CLOCK PAUSED · {formatTime(seconds)}</div>
    {accuser === null ? <>
      <h1 className="ready-title">Who is accusing?</h1>
      <p className="intro">Each player can accuse once per round.</p>
      <PlayerGrid players={round.players} onPick={setAccuser} disabled={i => accusedBy.includes(i)} note={i => accusedBy.includes(i) ? 'Already used' : 'Can accuse'} />
    </> : suspect === null ? <>
      <h1 className="ready-title bi-name">{round.players[accuser]}, who is the spy?</h1>
      <PlayerGrid players={round.players} onPick={setSuspect} disabled={i => i === accuser} />
    </> : <>
      <h1 className="ready-title bi-name">Is it {round.players[suspect]}?</h1>
      <p className="intro">Does everyone except {round.players[suspect]} agree? Vote out loud.</p>
      <div className="result-actions">
        <button type="button" className="primary" onClick={convict}>{confirming ? `Tap again: reveal ${round.players[suspect]}` : 'Everyone agrees'} <span>✓</span></button>
        <button type="button" className="secondary" onClick={() => { setAccusedBy(a => [...a, accuser]); resume(); }}>Not everyone, carry on <span>↩</span></button>
      </div>
    </>}
    <button type="button" className="text-button centered" onClick={resume}>Cancel and restart the clock</button>
  </section>;

  if (phase === 'timeup') return <section className="panel ready">
    <div className="eyebrow">TIME’S UP</div>
    <h1 className="ready-title">Last accusation</h1>
    <p className="intro">On three, everyone points at someone. If everyone but that player agrees, pick them.</p>
    <PlayerGrid players={round.players} selected={suspect} onPick={i => { setSuspect(i); setConfirming(false); }} />
    <div className="result-actions">
      <button type="button" className="primary" disabled={suspect === null} onClick={convict}>{suspect === null ? 'Tap the accused player' : confirming ? `Tap again: reveal ${round.players[suspect]}` : `Everyone agrees on ${round.players[suspect]}`} <span>✓</span></button>
      <button type="button" className="secondary" onClick={() => finishRound({ winner: 'spy', reason: 'Time ran out and the group could not agree.' })}>No agreement <span>✕</span></button>
      {claimButton('timeup')}
    </div>
  </section>;

  if (phase === 'claim') return <section className="panel ready bi-center">
    <div className="eyebrow">{returnTo === 'round' ? `CLOCK PAUSED · ${formatTime(seconds)}` : 'TIME’S UP'}</div>
    <h1 className="ready-title">Are you the spy?</h1>
    <p className="intro">Only the spy should continue. It ends the round and names the spy to everyone.</p>
    <div className="result-actions">
      <button type="button" className="primary" onClick={() => { if (!confirming) { setConfirming(true); return; } setGuess(null); setGuessRoute('early'); setPhase('guess'); }}>{confirming ? 'Tap again to reveal the spy' : 'Continue'} <span>→</span></button>
      <button type="button" className="secondary" onClick={() => { setConfirming(false); if (returnTo === 'round') resume(); else setPhase(returnTo); }}>Go back <span>↩</span></button>
    </div>
  </section>;

  if (phase === 'caught') return <section className="panel ready bi-center">
    <div className="eyebrow">CAUGHT</div>
    <h1 className="ready-title bi-name">{spyName} was the spy!</h1>
    <p className="intro">One last chance: {spyName} can still win by naming the place.</p>
    <button type="button" className="primary start" onClick={() => setPhase('guess')}>Make the guess <span>→</span></button>
  </section>;

  if (phase === 'guess') return <section className="panel ready">
    <div className="eyebrow">THE SPY’S GUESS</div>
    <h1 className="ready-title bi-name">{spyName}, where are you?</h1>
    <div className="chip-grid bi-guess">{SORTED_PLACES.map(l => <button key={l.id} type="button" aria-pressed={guess === l.id} className={`chip ${guess === l.id ? 'selected' : ''}`} onClick={() => setGuess(l.id)}>{l.name}</button>)}</div>
    <button type="button" className="primary start" disabled={!guess} onClick={lockGuess}>Lock in guess <span>→</span></button>
    {guessRoute === 'early' && <button type="button" className="text-button centered" onClick={() => cancelRound(true)}>Pressed by mistake: cancel round</button>}
  </section>;

  const ranked = round.players.map((name, i) => ({ name, i, score: scores[scoreKey(name)] || 0 })).sort((a, b) => b.score - a.score);
  return <section className="panel results">
    <div className="eyebrow">ROUND OVER</div>
    <div className="trophy">{result.winner === 'spy' ? '🕵️' : '🏆'}</div>
    <h1>{result.winner === 'spy' ? 'The spy wins!' : 'The group wins!'}</h1>
    <p>{result.reason}</p>
    <div className="summary-stats bi-summary">
      <div className="stat-chip"><b>{spyName}</b><span>The spy</span></div>
      <div className="stat-chip"><b>{round.location.name}</b><span>The place</span></div>
      {result.guess && <div className="stat-chip"><b>{result.guess}</b><span>Spy’s guess</span></div>}
    </div>
    <div className="leaderboard">{ranked.map(r => <div className="leader-row" key={r.i}>
      <div className="leader-info"><b>{r.name}</b><small>{r.i === round.spy ? 'Spy' : round.roles[r.i]}</small></div>
      <strong>{r.score} <small>pts</small></strong>
    </div>)}</div>
    <p className="review-note">A spy win is worth 2 points to the spy. A group win is worth 1 point to everyone else.</p>
    <div className="result-actions">
      <button type="button" className="primary" onClick={() => deal(round.players)}>Play another round <span>↻</span></button>
      <button type="button" className="secondary" onClick={() => { setRound(null); setPhase('setup'); }}>Change players</button>
      <button type="button" className="text-button centered" onClick={onExit}>← All games</button>
    </div>
  </section>;
}
