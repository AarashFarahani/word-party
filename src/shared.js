import { useEffect } from 'react';

export const formatTime = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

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
