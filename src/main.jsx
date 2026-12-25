import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { unlockAudio } from './shared.js';
import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/500.css';
import '@fontsource/dm-sans/600.css';
import '@fontsource/dm-sans/700.css';
import '@fontsource/dm-sans/800.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import './style.css';
import WordParty, { findSaved as findWordParty } from './WordParty.jsx';
import BlendIn, { findSaved as findBlendIn } from './BlendIn.jsx';
import JoinRoom from './JoinRoom.jsx';
import Doodle, { findSaved as findDoodle } from './Doodle.jsx';
import Wifi from './Wifi.jsx';

// Every game on the menu. To add one: write its component (it gets `onExit` to return here) and list it below.
// `findSaved` (optional) returns what there is to resume: see `open` below.
const GAMES = [
  { id: 'word-party', name: 'Word Party', icon: '💬', detail: 'Guess the word.', players: '2–12 players', Component: WordParty, findSaved: findWordParty },
  { id: 'blend-in', name: 'Blend In', icon: '🕵️', detail: 'Find the spy.', players: '3–12 players', Component: BlendIn, findSaved: findBlendIn },
  { id: 'doodle', name: 'Doodle Night', icon: '🎨', detail: 'Draw and guess.', players: '2–12 players', Component: Doodle, findSaved: findDoodle }
];

// The open game, kept for this tab only: a refresh returns to it, a new visit starts at the menu.
const OPEN_KEY = 'game-night:open';
const lastGame = () => { try { const id = sessionStorage.getItem(OPEN_KEY); return GAMES.some(g => g.id === id) ? id : null; } catch { return null; } };

function App() {
  const [gameId, setGameId] = useState(lastGame);     // null = the game menu
  const [how, setHow] = useState(() => gameId ? 'refresh' : null);   // why the game should restore itself: 'refresh' | 'tapped'
  const [choice, setChoice] = useState(null);         // { game, saved }: asking Resume or Start over
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState('');
  const guard = useRef(null);                         // the open game's "may I leave?", run by Home
  const [joinCode, setJoinCode] = useState(() => new URLSearchParams(window.location.search).get('join')?.toUpperCase() || null);   // set by a scanned QR code
  const [doodleCode, setDoodleCode] = useState(() => new URLSearchParams(window.location.search).get('doodle')?.toUpperCase() || null);   // a Doodle Night room link
  const game = GAMES.find(g => g.id === gameId);
  useEffect(() => {
    window.scrollTo(0, 0);
    try { gameId ? sessionStorage.setItem(OPEN_KEY, gameId) : sessionStorage.removeItem(OPEN_KEY); } catch { /* storage unavailable */ }
  }, [gameId]);
  const toMenu = () => {
    guard.current = null;
    window.history.replaceState(null, '', window.location.pathname);
    setHow(null); setNote(''); setChoice(null); setJoinCode(null); setDoodleCode(null); setGameId(null);
  };
  const goHome = () => { if (!guard.current || guard.current()) toMenu(); };

  // Tapping a game: with something saved, ask first. `findSaved` returns null, { closed: true }
  // or { detail, ask, resume, clear }.
  async function open(picked) {
    setChoice(null); setChecking(true);
    const saved = await picked.findSaved?.();
    setChecking(false);
    if (saved && !saved.closed) { setChoice({ game: picked, saved }); return; }
    setNote(saved?.closed ? 'The old room closed.' : '');
    setGameId(picked.id);
  }
  function resume() {
    unlockAudio();   // inside the tap, so a restored clock can still ring
    const go = choice.saved.resume() || {};
    const to = (param, code) => window.history.replaceState(null, '', `${window.location.pathname}?${param}=${code}`);
    setChoice(null); setHow('tapped');
    if (go.join) { to('join', go.join); setJoinCode(go.join); return; }
    if (go.doodle) { to('doodle', go.doodle); setDoodleCode(go.doodle); }
    setGameId(choice.game.id);
  }
  async function startOver() {
    const { game: picked, saved } = choice;
    if (saved.ask && !window.confirm(saved.ask)) return;
    setChecking(true);
    await saved.clear();
    await open(picked);   // anything else still saved is offered too, so nothing is dropped silently
  }
  const away = joinCode || doodleCode || gameId || choice;

  return <main className="shell">
    <header className="topbar"><div className="brand-mark">G</div><div className="brand">GAME NIGHT</div>
      {away && <button type="button" className="home-button" onClick={goHome}><span aria-hidden="true">🏠</span> Home</button>}
    </header>

    {joinCode ? <JoinRoom code={joinCode} onLeave={toMenu} />
    : doodleCode ? <Doodle initialCode={doodleCode} onExit={goHome} />
    : gameId === 'wifi' ? <Wifi onExit={goHome} />
    : game ? <game.Component onExit={goHome} resume={how} note={note} guard={guard} />
    : choice ? <section className="panel ready bi-center">
      <div className="eyebrow">{choice.game.name.toUpperCase()}</div>
      <h1 className="ready-title">Resume?</h1>
      <p className="intro">{choice.saved.detail}</p>
      <div className="result-actions">
        <button type="button" className="primary" disabled={checking} onClick={resume}>Resume <span>→</span></button>
        <button type="button" className="secondary" disabled={checking} onClick={startOver}>Start over <span>↻</span></button>
      </div>
    </section> : <section className="panel menu">
      <h1>Pick a game</h1>
      <div className="game-list">{GAMES.map(g => <button key={g.id} type="button" className="game-card" disabled={checking} onClick={() => open(g)}>
        <span className="game-icon" aria-hidden="true">{g.icon}</span>
        <span className="game-info"><b>{g.name}</b><small>{g.detail}</small><em>{g.players}</em></span>
        <span className="game-go" aria-hidden="true">→</span>
      </button>)}</div>
      <button type="button" className="game-card wifi-entry" disabled={checking} onClick={() => setGameId('wifi')}>
        <span className="game-icon" aria-hidden="true">📶</span>
        <span className="game-info"><b>Guest Wi-Fi</b><small>Scan to connect.</small></span>
        <span className="game-go" aria-hidden="true">→</span>
      </button>
    </section>}
  </main>;
}

createRoot(document.getElementById('root')).render(<App />);
