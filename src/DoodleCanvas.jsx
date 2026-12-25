import React, { useEffect, useRef } from 'react';

// The drawing is a list of strokes on a 1000 × 750 sheet, the same on every screen.
export const COLORS = [
  ['White', '#ffffff'], ['Black', '#1c1c1c'], ['Grey', '#8a8f98'], ['Red', '#d63a2f'], ['Orange', '#f0892b'], ['Yellow', '#f7d038'],
  ['Green', '#4caf50'], ['Dark green', '#1f6b3a'], ['Blue', '#2563c9'], ['Light blue', '#66bdee'], ['Purple', '#8a4fc0'], ['Brown', '#8b5a2b']
];
export const SIZES = [['Small', 6], ['Medium', 14], ['Big', 30], ['Huge', 60]];
export const emptyDrawing = () => ({ strokes: [], cleared: null });

// The same rules as applyOp in server/doodle.js.
export function applyOp(drawing, op) {
  const [type, ...rest] = op;
  if (type === 'u') {
    if (!drawing.strokes.length && drawing.cleared) { drawing.strokes = drawing.cleared; drawing.cleared = null; }
    else drawing.strokes.pop();
  } else if (type === 'x') {
    if (drawing.strokes.length) drawing.cleared = drawing.strokes;
    drawing.strokes = [];
  } else if (type === 'b') {
    const [c, w, ...p] = rest;
    drawing.strokes.push({ c, w, p });
  } else if (type === 'p') {
    drawing.strokes[drawing.strokes.length - 1]?.p.push(...rest);
  }
}

function paint(canvas, strokes) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(canvas.clientWidth * ratio), height = Math.round(width * 0.75);
  if (!width) return;
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(width / 1000, 0, 0, width / 1000, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 1000, 750);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const { c, w, p } of strokes) {
    ctx.strokeStyle = COLORS[c][1];
    ctx.lineWidth = SIZES[w][1];
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    if (p.length === 2) ctx.lineTo(p[0] + 0.1, p[1]);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    ctx.stroke();
  }
}

// `repaint` is filled with a function the owner calls after changing `drawing.current`.
export default function DoodleCanvas({ drawing, repaint, canDraw, color, size, onOp }) {
  const ref = useRef(null);
  const pointer = useRef(null);    // { id, x, y } while a finger or pen is down

  useEffect(() => {
    let frame = 0;
    const request = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (ref.current) paint(ref.current, drawing.current.strokes); }); };
    repaint.current = request;
    const observer = new ResizeObserver(request);
    observer.observe(ref.current);
    request();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); repaint.current = null; };
  }, []);
  useEffect(() => { if (!canDraw) pointer.current = null; }, [canDraw]);

  function position(e) {
    const box = ref.current.getBoundingClientRect();
    const clamp = (n, max) => Math.max(0, Math.min(max, Math.round(n)));
    return [clamp((e.clientX - box.left) * 1000 / box.width, 1000), clamp((e.clientY - box.top) * 750 / box.height, 750)];
  }
  function down(e) {
    if (!canDraw || pointer.current || e.button > 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const [x, y] = position(e);
    pointer.current = { id: e.pointerId, x, y };
    onOp(['b', color, size, x, y]);
  }
  function move(e) {
    const at = pointer.current;
    if (!at || at.id !== e.pointerId) return;
    const events = e.nativeEvent.getCoalescedEvents?.() || [];
    const added = [];
    for (const event of events.length ? events : [e.nativeEvent]) {
      const [x, y] = position(event);
      if (Math.hypot(x - at.x, y - at.y) < 3) continue;
      at.x = x; at.y = y;
      added.push(x, y);
    }
    if (added.length) onOp(['p', ...added]);
  }
  const up = e => { if (pointer.current?.id === e.pointerId) pointer.current = null; };

  return <canvas ref={ref} className={`dd-canvas ${canDraw ? 'drawing' : ''}`} role="img" aria-label="Drawing"
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
    onContextMenu={e => e.preventDefault()} />;
}
