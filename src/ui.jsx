import React, { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { startAlarm, stopAlarm } from './shared.js';

export const HOLD_MS = 600;   // a card must be held this long before moving on

// The secret is only in the page while the button is held. "Spy" and every other word share one layout,
// so a glance at the screen from across the table gives nothing away.
export function HoldCard({ text, onSeen }) {
  const [held, setHeld] = useState(false);
  const timer = useRef(null);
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
    <div className="bi-card"><strong>{held ? text : '🤫'}</strong></div>
    <button type="button" className="secondary bi-hold"
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); show(); }}
      onPointerUp={hide} onPointerCancel={hide} onLostPointerCapture={hide} onBlur={hide}
      onContextMenu={e => e.preventDefault()}
      onKeyDown={e => { if (isHoldKey(e)) { e.preventDefault(); if (!e.repeat) show(); } }}
      onKeyUp={e => { if (isHoldKey(e)) { e.preventDefault(); hide(); } }}>Hold to see</button>
  </>;
}

// Full-screen alert with sound until it is stopped.
export function TimeUp({ detail, onDone }) {
  const [ready, setReady] = useState(false);   // so a tap meant for the game doesn't dismiss it at once
  const button = useRef(null);
  useEffect(() => {
    startAlarm();
    const t = setTimeout(() => setReady(true), 700);
    return () => { clearTimeout(t); stopAlarm(); };
  }, []);
  useEffect(() => { if (ready) button.current?.focus(); }, [ready]);
  return <div className="timeup" role="alertdialog" aria-modal="true" aria-label="Time's up">
    <div className="timeup-clock">0:00</div>
    <h2>Time’s up!</h2>
    {detail && <p>{detail}</p>}
    <button type="button" ref={button} disabled={!ready} onClick={onDone}>Stop</button>
  </div>;
}

export function QrCode({ url, label = 'QR code to join' }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    // The library keeps one byte per character, so hand it UTF-8 bytes or non-English text is garbled.
    qr.addData(String.fromCharCode(...new TextEncoder().encode(url))); qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { size: n + 8, path: d };
  }, [url]);
  return <svg className="bi-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
    <rect width={size} height={size} fill="#fff" /><path d={path} fill="#000" />
  </svg>;
}
