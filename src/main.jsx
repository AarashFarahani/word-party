import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/500.css';
import '@fontsource/dm-sans/600.css';
import '@fontsource/dm-sans/700.css';
import '@fontsource/dm-sans/800.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import './style.css';
import WordParty from './WordParty.jsx';
import BlendIn from './BlendIn.jsx';
import JoinRoom from './JoinRoom.jsx';
import Doodle from './Doodle.jsx';
import Wifi from './Wifi.jsx';

// Every game on the menu. To add one: write its component (it gets `onExit` to return here) and list it below.
const GAMES = [
  { id: 'word-party', name: 'Word Party', icon: '💬', detail: 'Guess the word.', players: '2–12 players', Component: WordParty },
  { id: 'blend-in', name: 'Blend In', icon: '🕵️', detail: 'Find the spy.', players: '3–12 players', Component: BlendIn },
  { id: 'doodle', name: 'Doodle Night', icon: '🎨', detail: 'Draw and guess.', players: '2–12 players', Component: Doodle }
];

function App() {
  const [gameId, setGameId] = useState(null);     // null = the game menu, which is where every visit starts
  const [joinCode, setJoinCode] = useState(() => new URLSearchParams(window.location.search).get('join')?.toUpperCase() || null);   // set by a scanned QR code
  const [doodleCode, setDoodleCode] = useState(() => new URLSearchParams(window.location.search).get('doodle')?.toUpperCase() || null);   // a Doodle Night room link
  const game = GAMES.find(g => g.id === gameId);
  useEffect(() => { window.scrollTo(0, 0); }, [gameId]);
  const toMenu = () => { window.history.replaceState(null, '', window.location.pathname); setDoodleCode(null); setGameId(null); };

  return <main className="shell">
    <header className="topbar"><div className="brand-mark">G</div><div className="brand">GAME NIGHT</div></header>

    {joinCode ? <JoinRoom code={joinCode} onLeave={() => { window.history.replaceState(null, '', window.location.pathname); setJoinCode(null); }} />
    : doodleCode ? <Doodle initialCode={doodleCode} onExit={toMenu} />
    : gameId === 'wifi' ? <Wifi onExit={toMenu} />
    : game ? <game.Component onExit={toMenu} /> : <section className="panel menu">
      <h1>Pick a game</h1>
      <div className="game-list">{GAMES.map(g => <button key={g.id} type="button" className="game-card" onClick={() => setGameId(g.id)}>
        <span className="game-icon" aria-hidden="true">{g.icon}</span>
        <span className="game-info"><b>{g.name}</b><small>{g.detail}</small><em>{g.players}</em></span>
        <span className="game-go" aria-hidden="true">→</span>
      </button>)}</div>
      <button type="button" className="game-card wifi-entry" onClick={() => setGameId('wifi')}>
        <span className="game-icon" aria-hidden="true">📶</span>
        <span className="game-info"><b>Guest Wi-Fi</b><small>Scan to connect.</small></span>
        <span className="game-go" aria-hidden="true">→</span>
      </button>
    </section>}
  </main>;
}

createRoot(document.getElementById('root')).render(<App />);
