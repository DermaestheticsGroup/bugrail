"use client";

import { useState } from 'react';
import { prepareLoginFor } from '@/components/app-provider';
import { Overlays } from '@/components/ds';
import { clearSnapshot, fetchConfig, saveConfig, saveSnapshot } from '@/lib/client/boot';

// Without JavaScript the form posts form-encoded and the route redirects.
export default function Login() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="br-login">
      <form method="post" action="/api/auth/login" onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const f = new FormData(e.currentTarget);
        setError(null); setBusy(true);
        try {
        const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: f.get('email'), password: f.get('password') }) });
        if (res.ok) {
          const { userId } = await res.json();
          // A different user on this device: drop the previous user's local data first (warns if it holds unsent changes).
          if (!(await prepareLoginFor(userId))) { await fetch('/api/auth/logout', { method: 'POST' }); return; }
          // Never leave the previous user's snapshot behind: it would send this browser into their workspace.
          clearSnapshot();
          const r = await fetchConfig();
          if (r.kind !== 'ok') { await fetch('/api/auth/logout', { method: 'POST' }); setError('Berhasil masuk, tapi workspace tidak bisa dimuat dari server. Coba lagi.'); return; }
          saveConfig(r.config); saveSnapshot(r.config.me);
          location.href = '/';
        } else setError(res.status === 429 ? 'Terlalu banyak percobaan. Coba lagi nanti.' : 'Email atau password salah.');
        } catch { setError('Tidak bisa menghubungi server. Cek koneksi, lalu coba lagi.'); } finally { setBusy(false); }
      }}>
        <span className="br-brand"><span className="br-mark">B</span>BugRail</span>
        <h1>Masuk</h1>
        <p>Test case, bug report, dan validasi QA.</p>
        <input name="email" type="email" autoComplete="username" placeholder="Email" aria-label="Email" required />
        <input name="password" type="password" autoComplete="current-password" placeholder="Password" aria-label="Password" required />
        {error ? <p role="alert">{error}</p> : null}
        <button type="submit" disabled={busy}>{busy ? 'Memeriksa…' : 'Masuk'}</button>
      </form>
      <Overlays />
    </main>
  );
}
