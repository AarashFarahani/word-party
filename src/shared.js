import { useEffect, useRef } from 'react';

export const formatTime = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

// fetch with a time limit and a readable message, so a dropped Wi-Fi never leaves a button stuck.
export async function safeFetch(url, options = {}) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 8000);
  try { return await fetch(url, { ...options, signal: abort.signal }); }
  catch { throw new Error('Can’t connect. Try again.'); }
  finally { clearTimeout(timer); }
}

// The lowest "Player N" not already in use.
export function nextName(names) {
  let n = 1;
  while (names.some(name => name.trim().toLowerCase() === `player ${n}`)) n += 1;
  return `Player ${n}`;
}

// Ask before the page is closed or refreshed while `active`.
export function useLeaveWarning(active) {
  useEffect(() => {
    if (!active) return;
    const warn = e => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
}

// Paths are relative on purpose (no leading slash) so the app works behind the Caddy prefix.
export async function api(path, { method = 'GET', body, key } = {}) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'X-Key': key } : {}) };
  const res = await safeFetch(`api/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

// Keep a tablet's screen awake while `active` (ignored where unsupported).
export function useWakeLock(active) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock = null, cancelled = false;
    const acquire = () => navigator.wakeLock.request('screen').then(l => { if (cancelled) l.release().catch(() => {}); else lock = l; }).catch(() => {});
    const onVisible = () => { if (document.visibilityState === 'visible') acquire(); };
    acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisible); if (lock) lock.release().catch(() => {}); };
  }, [active]);
}

// Run `fn` every `ms` while `active`, one call at a time, pausing when the page is hidden.
export function usePoll(fn, ms, active) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!active) return;
    let timer = null, stopped = false, running = false;
    const run = async () => {
      if (stopped || running) return;
      clearTimeout(timer);
      running = true;
      try { await latest.current(); } catch { /* the caller handles errors */ }
      running = false;
      if (!stopped && !document.hidden) timer = setTimeout(run, ms);
    };
    const onVisible = () => { if (!document.hidden) run(); else clearTimeout(timer); };
    run();
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [active, ms]);
}

/* ---- Time-up alarm: generated with Web Audio, so there are no sound files ---- */
let audio = null;
let alarmTimers = [];

// Browsers (iOS especially) only allow sound after a tap, so call this directly from a button handler.
export function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    if (!audio) audio = new Ctx();
    audio.resume().catch(() => {});
    const source = audio.createBufferSource();
    source.buffer = audio.createBuffer(1, 1, 22050);
    source.connect(audio.destination);
    source.start(0);
  } catch { /* sound is optional */ }
}

export function beep() {
  try {
    navigator.vibrate?.([250, 100, 250]);
    if (!audio) return;
    audio.resume().catch(() => {});
    [880, 660, 880].forEach((freq, i) => {
      const osc = audio.createOscillator(), gain = audio.createGain(), at = audio.currentTime + i * 0.22;
      osc.type = 'square';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.25, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.2);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.2);
    });
  } catch { /* sound is optional */ }
}

export function stopAlarm() {
  alarmTimers.forEach(clearTimeout);
  alarmTimers = [];
  try { navigator.vibrate?.(0); } catch { /* not supported */ }
}

// Beeps once a second for up to 30 seconds.
export function startAlarm() {
  stopAlarm();
  for (let i = 0; i < 30; i++) alarmTimers.push(setTimeout(beep, i * 1000));
}

/* ---- Rooms ---- */
export const isLocalHost = () => ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

// Phones can't open "localhost", so in that case ask for this computer's network address.
export function joinUrl(code, address, param = 'join') {
  const { protocol, port, pathname } = window.location;
  let host = window.location.host;
  if (isLocalHost()) {
    const typed = address.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!typed) return null;
    host = typed.includes(':') || !port ? typed : `${typed}:${port}`;
  }
  return `${protocol}//${host}${pathname}?${param}=${code}`;
}

// A live feed of server events. It uses fetch, not EventSource, so the key can go in a header.
// Reconnects by itself; `onGone(status)` means the key or the room is no longer valid.
export function openStream(path, key, { onEvent, onStatus, onGone }) {
  let stopped = false, abort = null, wake = null, tries = 0;
  async function run() {
    while (!stopped) {
      abort = new AbortController();
      let quiet;
      const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => abort.abort(), 35000); };
      try {
        alive();
        const res = await fetch(`api/${path}`, { headers: { 'X-Key': key }, cache: 'no-store', signal: abort.signal });
        if (res.status === 401 || res.status === 404) { clearTimeout(quiet); if (!stopped) onGone(res.status); return; }
        if (!res.ok) throw new Error('bad response');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done || stopped) break;
          alive(); tries = 0; onStatus(true);
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop();
          for (const frame of frames) if (frame.startsWith('data: ') && !stopped) onEvent(JSON.parse(frame.slice(6)));
        }
      } catch { /* reconnect below */ }
      clearTimeout(quiet);
      if (stopped) return;
      onStatus(false);
      await new Promise(resolve => { wake = resolve; setTimeout(resolve, [500, 1000, 2000, 4000][Math.min(tries++, 3)]); });
    }
  }
  const reconnect = () => { if (!document.hidden) { tries = 0; abort?.abort(); wake?.(); } };
  const close = () => { stopped = true; document.removeEventListener('visibilitychange', reconnect); abort?.abort(); wake?.(); };
  document.addEventListener('visibilitychange', reconnect);
  run();
  return { close, reconnect };
}
