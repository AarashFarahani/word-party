import React, { useState } from 'react';
import { api, usePoll } from './shared.js';
import { HoldCard } from './ui.jsx';

const KEY = 'blend-in:join';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const save = v => { try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY); } catch { /* storage unavailable */ } };

// This phone's seat in a room, for the Resume / Start over question.
export async function findSeat() {
  const s = load();
  if (!s.code || !s.key) return null;
  const forget = () => save(s.name ? { name: s.name } : null);
  const look = () => api(`rooms/${s.code}`, { key: s.key });
  try { await look(); }
  catch (e) { if (e.status === 404 || e.status === 401) { forget(); return { closed: true }; } }
  return {
    detail: `Room ${s.code}`,
    ask: 'Leave this room?',
    resume: () => ({ join: s.code }),
    clear: async () => {
      try { const view = await look(); await api(`rooms/${s.code}/players/${view.id}`, { method: 'DELETE', key: s.key }); } catch { /* the room is gone or unreachable */ }
      forget();
    }
  };
}

// What a phone shows after scanning the QR code: enter a name, then see your own card.
export default function JoinRoom({ code, onLeave }) {
  const [creds, setCreds] = useState(() => { const s = load(); return s.code === code ? s : null; });
  const [name, setName] = useState(() => load().name || '');
  const [view, setView] = useState(null);
  const [message, setMessage] = useState('');
  const [closed, setClosed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [joining, setJoining] = useState(false);

  usePoll(async () => {
    try { setView(await api(`rooms/${code}`, { key: creds.key })); setOffline(false); }
    catch (e) {
      if (e.status === 401) { if (view) setMessage('You were removed. Join again?'); setCreds(null); setView(null); }
      else if (e.status === 404) setClosed(true);
      else setOffline(true);
    }
  }, 2000, !!creds && !closed);

  async function join(e) {
    e.preventDefault();
    if (joining) return;
    setJoining(true);
    try {
      const player = await api(`rooms/${code}/players`, { method: 'POST', body: { name } });
      const next = { code, key: player.key, name: player.name };
      save(next); setCreds(next); setMessage('');
    } catch (err) {
      if (err.status === 404) setClosed(true); else setMessage(err.message);
    }
    setJoining(false);
  }

  async function leave() {
    if (creds && !closed && !window.confirm('Leave the game?')) return;
    if (creds && view) await api(`rooms/${code}/players/${view.id}`, { method: 'DELETE', key: creds.key }).catch(() => {});
    save(null); onLeave();
  }

  const screen = () => {
    if (closed) return <h1 className="ready-title">Room closed</h1>;
    if (!creds) return <form onSubmit={join}>
      <h1 className="ready-title">Your name?</h1>
      <div className="player-input group-name"><input aria-label="Your name" value={name} maxLength="24" onChange={e => setName(e.target.value)} autoFocus /></div>
      {message && <p className="error" role="alert">{message}</p>}
      <button type="submit" className="primary start" disabled={!name.trim() || joining}>{joining ? 'Joining…' : 'Join'} <span>→</span></button>
    </form>;
    if (!view) return <h1 className="ready-title">Joining…</h1>;
    if (view.status === 'playing' && view.inRound) return <>
      <h1 className="ready-title bi-name">{view.name}</h1>
      <HoldCard key={view.roundNo} text={view.card} />
    </>;
    if (view.status === 'over' && view.result) return <>
      <h1 className="ready-title">{view.result.winner === 'spy' ? 'Spy wins!' : 'Group wins!'}</h1>
      <p className="bi-reveal">{view.result.word}</p>
      <p className="intro">Spy: {view.result.spy}</p>
    </>;
    return <>
      <h1 className="ready-title bi-name">{view.name}</h1>
      <p className="intro">{view.status === 'playing' ? 'You play in the next round.' : 'Waiting to start…'}</p>
    </>;
  };

  return <section className="panel ready bi-center">
    <div className="eyebrow">BLEND IN · ROOM {code}</div>
    {screen()}
    {offline && <p className="error" role="alert">Connecting again…</p>}
    <button type="button" className="text-button centered" onClick={leave}>Leave</button>
  </section>;
}
