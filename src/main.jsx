import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import WordParty from './WordParty.jsx';
import BlendIn from './BlendIn.jsx';

// Every game on the menu. To add one: write its component (it gets `onExit` to return here) and list it below.
const GAMES = [
  { id: 'word-party', name: 'Word Party', icon: '💬', detail: 'One secret word, one clue-giver, everyone else guesses.', players: '2–12 players', Component: WordParty },
  { id: 'blend-in', name: 'Blend In', icon: '🕵️', detail: 'Everyone knows the secret place except one spy. Find them out.', players: '3–12 players', Component: BlendIn }
];

function App() {
  const [gameId, setGameId] = useState(null);     // null = the game menu, which is where every visit starts
  const game = GAMES.find(g => g.id === gameId);
  useEffect(() => { window.scrollTo(0, 0); }, [gameId]);

  return <main className="shell">
    <header className="topbar"><div className="brand-mark">G</div><div><div className="brand">GAME NIGHT</div><div className="tagline">Gather round. Pick a game. Have fun.</div></div><span className="top-pill">PASS & PLAY</span></header>

    {game ? <game.Component onExit={() => setGameId(null)} /> : <section className="panel menu">
      <div className="eyebrow">THE GAME MENU</div>
      <h1>What shall we play?</h1>
      <p className="intro">Pick a game, then pass the screen around.</p>
      <div className="game-list">{GAMES.map(g => <button key={g.id} type="button" className="game-card" onClick={() => setGameId(g.id)}>
        <span className="game-icon" aria-hidden="true">{g.icon}</span>
        <span className="game-info"><b>{g.name}</b><small>{g.detail}</small><em>{g.players}</em></span>
        <span className="game-go" aria-hidden="true">→</span>
      </button>)}</div>
      <p className="fine-print">More games are on the way.</p>
    </section>}

    <footer>GAME NIGHT <span>·</span> GOOD GAMES. GREAT COMPANY.</footer>
  </main>;
}

createRoot(document.getElementById('root')).render(<App />);
