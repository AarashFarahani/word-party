import React, { useEffect, useRef, useState } from 'react';
import { api, beep, formatTime, isLocalHost, joinUrl, openStream, unlockAudio, useWakeLock } from './shared.js';
import { QrCode } from './ui.jsx';
import DoodleCanvas, { applyOp, COLORS, emptyDrawing, SIZES } from './DoodleCanvas.jsx';

const KEY = 'doodle:me';          // { code, id, key, name }, so a refresh comes back to the same seat
const ADDRESS = 'doodle:address';
const MAX_PLAYERS = 12;
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const write = v => { try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY); } catch { /* storage unavailable */ } };
const setUrl = code => window.history.replaceState(null, '', code ? `${window.location.pathname}?doodle=${code}` : window.location.pathname);
const THEMES = [['christmas', '🎄 Christmas'], ['general', 'General'], ['mixed', 'Both']];

// The saved seat, for the Resume / Start over question.
export async function findSaved() {
  const s = read();
  if (!s.code || !s.key) return null;
  const forget = () => write(s.name ? { name: s.name } : null);
  try { await api(`doodle/${s.code}`, { key: s.key }); }
  catch (e) { if (e.status === 404 || e.status === 401) { forget(); return { closed: true }; } }
  return {
    detail: `Room ${s.code}`,
    ask: 'Leave this room? You will lose your points.',
    resume: () => ({ doodle: s.code }),
    clear: async () => { await api(`doodle/${s.code}/players/${s.id}`, { method: 'DELETE', key: s.key }).catch(() => {}); forget(); }
  };
}

// Name form first (make a room, or join the one in the link), then the room itself.
export default function Doodle({ initialCode, note, onExit }) {
  const [code, setCode] = useState(initialCode || null);
  const [me, setMe] = useState(() => { const s = read(); return s.code && s.code === initialCode ? s : null; });
  const [name, setName] = useState(() => read().name || '');
  const [message, setMessage] = useState(note || '');
  const [busy, setBusy] = useState(false);

  function enter(seat) { write(seat); setMe(seat); setCode(seat.code); setUrl(seat.code); setMessage(''); }
  function out(text) {
    const s = read();
    write(s.name ? { name: s.name } : null);
    setMe(null); setMessage(text || '');
    if (text === 'Room closed' || !text) { setCode(null); setUrl(null); }
  }

  async function submit(e) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    unlockAudio();
    setBusy(true); setMessage('');
    try {
      const seat = code
        ? await api(`doodle/${code}/players`, { method: 'POST', body: { name } })
        : await api('doodle', { method: 'POST', body: { name } });
      enter({ code: code || seat.code, id: seat.id, key: seat.key, name: seat.name });
    } catch (err) {
      if (err.status === 404) { setCode(null); setUrl(null); }
      setMessage(err.message);
    }
    setBusy(false);
  }

  if (me) return <Room key={me.key} me={me} onOut={out} onExit={onExit} />;

  return <section className="panel ready bi-center">
    <button type="button" className="back-link" onClick={onExit}>← All games</button>
    <div className="eyebrow">{code ? `DOODLE NIGHT · ROOM ${code}` : 'DRAW AND GUESS'}</div>
    <h1 className="ready-title">{code ? 'Your name?' : 'Doodle Night'}</h1>
    {!code && <p className="intro dd-intro">One player draws. Everyone else guesses. Each player uses their own phone or tablet.</p>}
    <form onSubmit={submit}>
      <div className="player-input group-name"><input aria-label="Your name" placeholder="Your name" value={name} maxLength="24" onChange={e => setName(e.target.value)} /></div>
      {message && <p className="error" role="alert">{message}</p>}
      <button type="submit" className="primary start" disabled={!name.trim() || busy}>{code ? 'Join' : 'Make room'} <span>→</span></button>
    </form>
  </section>;
}

function Room({ me, onOut, onExit }) {
  const [state, setState] = useState(null);
  const [chat, setChat] = useState([]);
  const [online, setOnline] = useState(true);
  const [replaced, setReplaced] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [color, setColor] = useState(1);
  const [size, setSize] = useState(1);
  const [text, setText] = useState('');
  const [deadline, setDeadline] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [address, setAddress] = useState(() => { try { return localStorage.getItem(ADDRESS) || ''; } catch { return ''; } });
  const drawing = useRef(emptyDrawing());
  const repaint = useRef(null);
  const stream = useRef(null);
  const latest = useRef(null);
  const outbox = useRef({ turnNo: 0, seq: 0, batch: null, ops: [], sending: false });
  const noteId = useRef(0);
  const chatBox = useRef(null);

  /* ---- Server events ---- */
  function onEvent(event) {
    if (event.t === 'state') {
      if (event.status === 'reveal' && latest.current?.status === 'draw') beep();
      latest.current = event;
      setState(event);
      setDeadline(Date.now() + event.leftMs);
      setSeconds(Math.ceil(event.leftMs / 1000));
    } else if (event.t === 'chat') {
      setChat(list => event.reset ? event.items : [...list, ...event.items].slice(-60));
    } else if (event.t === 'canvas') {
      const box = outbox.current;
      drawing.current = { strokes: event.strokes, cleared: event.cleared };
      if (box.turnNo !== event.turnNo) Object.assign(box, { turnNo: event.turnNo, batch: null, ops: [] });
      box.seq = event.seq;
      if (box.batch && box.batch.seq <= event.seq) box.batch = null;
      // Put back what this device has drawn but the server has not confirmed yet.
      [...(box.batch?.ops || []), ...box.ops].forEach(op => applyOp(drawing.current, structuredClone(op)));
      repaint.current?.();
    } else if (event.t === 'draw') {
      event.ops.forEach(op => applyOp(drawing.current, op));
      repaint.current?.();
    } else if (event.t === 'bye') {
      stream.current?.close();
      if (event.reason === 'replaced') setReplaced(true);
      else onOut(event.reason === 'removed' ? 'You were removed. Join again?' : 'Room closed');
    }
  }

  useEffect(() => {
    if (replaced) return;
    stream.current = openStream(`doodle/${me.code}/stream`, me.key, {
      onEvent, onStatus: setOnline,
      onGone: status => onOut(status === 404 ? 'Room closed' : 'You were removed. Join again?')
    });
    return () => stream.current.close();
  }, [replaced]);

  /* ---- Sending the drawing: small batches, one request at a time, resent if it fails ---- */
  useEffect(() => {
    const id = setInterval(async () => {
      const box = outbox.current;
      if (box.sending) return;
      if (!box.batch) {
        if (!box.ops.length) return;
        const ops = [];
        let numbers = 0;
        while (box.ops.length && ops.length < 50 && numbers + box.ops[0].length <= 900) { numbers += box.ops[0].length; ops.push(box.ops.shift()); }
        box.batch = { turnNo: box.turnNo, seq: box.seq + 1, ops };
      }
      box.sending = true;
      const batch = box.batch;
      try {
        await api(`doodle/${me.code}/draw`, { method: 'POST', key: me.key, body: batch });
        if (box.turnNo === batch.turnNo) { box.seq = Math.max(box.seq, batch.seq); if (box.batch === batch) box.batch = null; }
      } catch (e) {
        // The turn moved on, or the two copies differ: drop it and fetch the server's drawing.
        if (e.status && e.status !== 429 && box.batch === batch) { box.batch = null; box.ops = []; stream.current?.reconnect(); }
      }
      box.sending = false;
    }, 50);
    return () => clearInterval(id);
  }, []);

  function addOp(op) {
    applyOp(drawing.current, structuredClone(op));
    const { ops } = outbox.current;
    const last = ops[ops.length - 1];
    if (op[0] === 'p' && (last?.[0] === 'p' || last?.[0] === 'b') && last.length + op.length < 400) last.push(...op.slice(1));
    else ops.push(op);
    repaint.current?.();
  }

  /* ---- Clock, chat scrolling, screen size ---- */
  useEffect(() => {
    const id = setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 250);
    return () => clearInterval(id);
  }, [deadline]);
  useEffect(() => { const box = chatBox.current; if (box) box.scrollTop = box.scrollHeight; }, [chat, state?.status]);
  useEffect(() => { window.scrollTo(0, 0); }, [state?.status, state?.turnNo]);
  // The on-screen keyboard shrinks the visible area; size the drawing from what is left.
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const fit = () => document.documentElement.style.setProperty('--vvh', `${view.height}px`);
    fit();
    view.addEventListener('resize', fit);
    return () => { view.removeEventListener('resize', fit); document.documentElement.style.removeProperty('--vvh'); };
  }, []);
  useWakeLock(!!state && state.status !== 'lobby' && state.status !== 'over');

  /* ---- Actions ---- */
  async function attempt(action) {
    if (busy) return;
    setBusy(true); setMessage('');
    try { await action(); }
    catch (e) { setMessage(e.message); }
    setBusy(false);
  }
  const call = (path, method = 'POST', body) => api(`doodle/${me.code}${path}`, { method, body, key: me.key });
  const note = line => setChat(list => [...list, { id: `n${noteId.current++}`, kind: 'note', text: line }]);

  async function say(e) {
    e.preventDefault();
    const line = text.trim();
    if (!line) return;
    setText(''); setMessage('');
    try {
      const { result, points } = await call('/chat', 'POST', { turnNo: latest.current.turnNo, text: line });
      if (result === 'correct') note(`Correct! +${points}`);
      if (result === 'close') note(`“${line}” is very close!`);
      if (result === 'only') note('Type only the word.');
    } catch (err) { setText(line); setMessage(err.message); }
  }

  function leave() {
    if (!window.confirm('Leave the game?')) return;
    stream.current?.close();
    call(`/players/${me.id}`, 'DELETE').catch(() => {});
    onOut('');
    onExit();
  }
  const remove = player => { if (window.confirm(`Remove ${player.name}?`)) attempt(() => call(`/players/${player.id}`, 'DELETE')); };

  const error = message && <p className="error" role="alert">{message}</p>;
  const offline = !online && <p className="error" role="alert">Connecting again…</p>;
  const leaveButton = <button type="button" className="text-button centered" onClick={leave}>Leave</button>;

  if (replaced) return <section className="panel ready bi-center">
    <h1 className="ready-title">Open on another tab</h1>
    <button type="button" className="primary start" onClick={() => setReplaced(false)}>Play here <span>→</span></button>
  </section>;
  if (!state) return <section className="panel ready bi-center">
    <h1 className="ready-title">Joining…</h1>{offline}
    <button type="button" className="text-button centered" onClick={onExit}>← All games</button>
  </section>;

  const { status, players, settings } = state;
  const isHost = state.hostId === me.id;
  const drawer = players.find(p => p.id === state.drawerId);
  const drawingNow = state.drawerId === me.id;
  const mine = players.find(p => p.id === me.id);
  const ranked = [...players].sort((a, b) => b.score - a.score);
  const rank = p => ranked.findIndex(r => r.score === p.score) + 1;
  const connected = players.filter(p => p.online).length;

  const scores = <ul className="dd-scores">{ranked.map(p => <li key={p.id} className={p.guessed ? 'got' : ''}>
    <span className="dd-rank">{rank(p)}</span>
    <b>{p.name}{p.id === me.id && ' (you)'}{p.id === state.drawerId && <span role="img" aria-label="drawing"> ✏️</span>}{p.guessed && <span role="img" aria-label="guessed"> ✓</span>}{!p.online && <small> away</small>}</b>
    {status === 'reveal' && p.gained > 0 && <em>+{p.gained}</em>}
    <strong>{p.score}</strong>
    {isHost && p.id !== me.id && <button type="button" className="dd-remove" aria-label={`Remove ${p.name}`} onClick={() => remove(p)}>×</button>}
  </li>)}</ul>;

  const talking = status === 'choose' || status === 'draw';
  const chatPanel = <div className="dd-chat">
    {!(talking && (drawingNow || (status === 'draw' && mine?.guessed))) && <form onSubmit={say}>
      <div className="player-input"><input aria-label={status === 'draw' ? 'Your guess' : 'Message'} placeholder={status === 'draw' ? 'Type your guess' : 'Say something'} value={text} maxLength="60" autoComplete="off" autoCorrect="off" enterKeyHint="send" onChange={e => setText(e.target.value)} /></div>
      <button type="submit" className="secondary">Send</button>
    </form>}
    <ul ref={chatBox} aria-live="polite">{chat.map(c => <li key={c.id} className={c.kind}>{c.name && <b>{c.name}: </b>}{c.text}</li>)}</ul>
  </div>;

  if (status === 'lobby') {
    const url = joinUrl(me.code, address, 'doodle');
    const choice = (key, value, label) => <button key={value} type="button" className={`chip ${settings[key] === value ? 'selected' : ''}`} aria-pressed={settings[key] === value} disabled={!isHost} onClick={() => attempt(() => call('/settings', 'PUT', { [key]: value }))}>{label}</button>;
    return <section className={`panel ready bi-center ${settings.theme === 'christmas' ? 'dd-xmas' : ''}`}>
      <div className="eyebrow">ROOM {me.code}</div>
      <h1 className="ready-title">{url ? 'Scan to join' : 'Type the address to get the QR code'}</h1>
      {isLocalHost() && <label className="bi-address">This computer’s Wi-Fi address<span className="player-input group-name"><input placeholder="192.168.1.20" inputMode="decimal" value={address} onChange={e => { setAddress(e.target.value); try { localStorage.setItem(ADDRESS, e.target.value); } catch { /* storage unavailable */ } }} /></span></label>}
      {url && <><QrCode url={url} /><p className="bi-link">{url}</p></>}
      {offline}
      <div className="section-heading"><h2>Players</h2><span>{players.length}/{MAX_PLAYERS}</span></div>
      {scores}
      <div className="section-heading"><h2>Words</h2></div>
      <div className="dd-choices" role="group" aria-label="Words">{THEMES.map(([id, label]) => choice('theme', id, label))}</div>
      <div className="section-heading"><h2>Rounds</h2></div>
      <div className="dd-choices" role="group" aria-label="Rounds">{[2, 3, 4, 5].map(n => choice('rounds', n, n))}</div>
      <div className="section-heading"><h2>Seconds to draw</h2></div>
      <div className="dd-choices" role="group" aria-label="Seconds to draw">{[60, 80, 100, 120].map(n => choice('seconds', n, n))}</div>
      {error}
      {isHost
        ? <button type="button" className="primary start" disabled={connected < 2 || busy} onClick={() => { unlockAudio(); attempt(() => call('/start')); }}>{connected < 2 ? 'Need 2 players' : 'Start'} <span>→</span></button>
        : <p className="intro dd-intro">Waiting to start…</p>}
      {chatPanel}
      {leaveButton}
    </section>;
  }

  if (status === 'over') {
    const best = ranked[0]?.score || 0;
    return <section className="panel results">
      <div className="trophy">🏆</div>
      <h1>{best ? ranked.filter(p => p.score === best).map(p => p.name).join(' & ') : 'No winner'}{best ? ' wins!' : ''}</h1>
      {scores}
      {error}{offline}
      {isHost ? <div className="result-actions">
        <button type="button" className="primary" disabled={connected < 2 || busy} onClick={() => attempt(() => call('/start'))}>Play again <span>↻</span></button>
        <button type="button" className="secondary" disabled={busy} onClick={() => attempt(() => call('/lobby'))}>Change settings</button>
      </div> : <p>Waiting for the host…</p>}
      {chatPanel}
      {leaveButton}
    </section>;
  }

  return <section className={`panel dd-play ${settings.theme === 'christmas' ? 'dd-xmas' : ''}`}>
    <div className="dd-head">
      <span className="category-chip">Round {state.round}/{settings.rounds}</span>
      <div className="dd-word">
        {status === 'wait' && <h1>Waiting for players…</h1>}
        {status === 'choose' && <h1>{drawingNow ? 'Pick a word' : `${drawer?.name ?? 'Someone'} is picking a word`}</h1>}
        {status === 'draw' && (state.word
          ? <><small>{drawingNow ? 'Draw this' : 'You got it'}</small><h1>{state.word}</h1></>
          : <><small>{drawer?.name} is drawing · {state.mask.filter(c => c !== ' ' && c !== '-').length} letters</small><h1 className="dd-blanks">{state.mask.map(c => c === null ? '_' : c === ' ' ? '\u2003' : c).join(' ')}</h1></>)}
        {status === 'reveal' && <><small>The word was</small><h1>{state.word}</h1></>}
      </div>
      {(status === 'choose' || status === 'draw') && <div className={`dd-clock ${seconds <= 10 ? 'urgent' : seconds <= 30 && status === 'draw' ? 'warn' : ''}`} role="timer" aria-label="Time left">{formatTime(seconds)}</div>}
    </div>
    {offline}
    <div className="dd-body">
      <div className="dd-main">
        {status === 'choose' && drawingNow && <div className="dd-pick">{state.choices?.map((word, i) => <button key={word} type="button" className="primary" disabled={busy} onClick={() => attempt(() => call('/pick', 'POST', { turnNo: state.turnNo, index: i }))}>{word} <span>→</span></button>)}</div>}
        <DoodleCanvas drawing={drawing} repaint={repaint} canDraw={status === 'draw' && drawingNow} color={color} size={size} onOp={addOp} />
        {status === 'draw' && drawingNow && <div className="dd-tools">
          <div role="group" aria-label="Color">{COLORS.slice(1).map(([label, hex], i) => <button key={label} type="button" className="dd-color" style={{ background: hex }} aria-label={label} aria-pressed={color === i + 1} onClick={() => setColor(i + 1)}>{color === i + 1 ? '✓' : ''}</button>)}</div>
          <div role="group" aria-label="Brush size">{SIZES.map(([label, px], i) => <button key={label} type="button" className="dd-tool" aria-label={`${label} brush`} aria-pressed={size === i} onClick={() => setSize(i)}><i style={{ width: 6 + px / 3, height: 6 + px / 3 }} /></button>)}</div>
          <div>
            <button type="button" className="dd-tool" aria-pressed={color === 0} onClick={() => setColor(0)}>Eraser</button>
            <button type="button" className="dd-tool" onClick={() => addOp(['u'])}>Undo</button>
            <button type="button" className="dd-tool" onClick={() => addOp(['x'])}>Clear</button>
          </div>
        </div>}
      </div>
      <div className="dd-side">
        {chatPanel}
        {error}
        {scores}
        {leaveButton}
      </div>
    </div>
  </section>;
}
