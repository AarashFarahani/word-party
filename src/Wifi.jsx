import React, { useEffect, useState } from 'react';
import { api, useWakeLock } from './shared.js';
import { QrCode } from './ui.jsx';

// The text phone cameras understand as "join this Wi-Fi". \ ; , : " must be escaped.
const escape = s => s.replace(/[\\;,:"]/g, '\\$&');
const wifiText = ({ ssid, password, hidden }) =>
  `WIFI:T:${password ? 'WPA' : 'nopass'};S:${escape(ssid)};${password ? `P:${escape(password)};` : ''}${hidden ? 'H:true;' : ''};`;

const EMPTY = { ssid: '', password: '', hidden: false };
const plainInput = { type: 'text', autoComplete: 'off', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false };

export default function Wifi({ onExit }) {
  const [network, setNetwork] = useState(undefined);   // undefined = not loaded, null = nothing saved
  const [form, setForm] = useState(null);              // non-null while adding or editing
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useWakeLock(!!network && !form);

  function show(saved) {
    setNetwork(saved);
    setForm(saved ? null : EMPTY);
    setShowPassword(false);
  }
  async function run(work) {
    setBusy(true); setError('');
    try { await work(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  // The empty form only appears after a good load, so a saved network is never overwritten by mistake.
  const load = () => run(async () => show((await api('wifi')).network));
  useEffect(() => { load(); }, []);

  const save = e => {
    e.preventDefault();
    run(async () => show((await api('wifi', { method: 'PUT', body: form })).network));
  };
  const remove = () => {
    if (window.confirm('Delete this Wi-Fi? The QR code will be removed.')) run(async () => { await api('wifi', { method: 'DELETE' }); show(null); });
  };
  const change = (field, value) => setForm(f => ({ ...f, [field]: value }));

  return <section className="panel setup">
    <button type="button" className="back-link" onClick={onExit}>← Menu</button>
    <h1>Guest Wi-Fi</h1>
    {error && <p className="error" role="alert">{error}</p>}

    {network === undefined ? (error
      ? <button type="button" className="secondary" disabled={busy} onClick={load}>Try again</button>
      : <p>Loading…</p>)
    : form ? <form className="wifi-form" onSubmit={save}>
      <label htmlFor="wifi-ssid">Wi-Fi name</label>
      <div className="player-input"><input id="wifi-ssid" {...plainInput} required value={form.ssid} onChange={e => change('ssid', e.target.value)} /></div>
      <small>Type it exactly. Big and small letters matter.</small>
      <label htmlFor="wifi-password">Password</label>
      <div className="player-input"><input id="wifi-password" {...plainInput} value={form.password} onChange={e => change('password', e.target.value)} /></div>
      <small>Leave empty if there is no password.</small>
      <label className="wifi-check"><input type="checkbox" checked={form.hidden} onChange={e => change('hidden', e.target.checked)} />Hidden network</label>
      <button type="submit" className="primary start" disabled={busy}>{busy ? 'Saving…' : 'Save and show QR code'}</button>
      {network && <button type="button" className="secondary" disabled={busy} onClick={() => { setError(''); setForm(null); }}>Cancel</button>}
      <p className="fine-print">Anyone who can open this app can see this password. Use a guest network if you have one.</p>
    </form>
    : <>
      <QrCode url={wifiText(network)} label="QR code for Wi-Fi" />
      <p className="wifi-name">{network.ssid}</p>
      <p className="wifi-center">Scan with your phone camera, then tap Join.</p>
      {network.password && <div className="wifi-center">
        {showPassword && <p className="bi-link">{network.password}</p>}
        <button type="button" className="text-button" onClick={() => setShowPassword(s => !s)}>{showPassword ? 'Hide password' : 'Show password'}</button>
      </div>}
      <div className="wifi-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => { setError(''); setForm(network); }}>Edit</button>
        <button type="button" className="secondary" disabled={busy} onClick={remove}>Delete</button>
      </div>
    </>}
  </section>;
}
