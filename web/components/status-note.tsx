'use client';
import { useCallback, useRef, useState } from 'react';
import type { StatusChange } from '@/lib/client/bugs';
import { Modal } from './ds';

const urlsOk = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean).every((l) => { try { return /^https?:$/.test(new URL(l).protocol); } catch { return false; } });

// The reason (required) and links a status change asks for; some moves require the links too. `ask` resolves null when cancelled.
export type AskNote = (label: string, needEvidence?: boolean) => Promise<StatusChange | null>;
export function useStatusNote(): { dialog: React.ReactNode; ask: AskNote } {
  const [open, setOpen] = useState<{ label: string; needEvidence: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [links, setLinks] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const resolver = useRef<((v: StatusChange | null) => void) | null>(null);

  const ask = useCallback<AskNote>((label, needEvidence = false) => new Promise((resolve) => {
    resolver.current?.(null); // a second request supersedes an unanswered one
    resolver.current = resolve;
    setNote(''); setLinks(''); setErr(null); setOpen({ label, needEvidence });
  }), []);
  const done = (v: StatusChange | null) => { resolver.current?.(v); resolver.current = null; setOpen(null); };

  const dialog = open === null ? null : (
    <Modal title="Ubah status bug" kind="status-note" onClose={() => done(null)}>
      <form className="bl-form" aria-label="Status change" onSubmit={(e) => {
        e.preventDefault();
        if (!note.trim()) { setErr('Keterangan wajib diisi.'); return; }
        if (open.needEvidence && !links.trim()) { setErr('Evidence wajib diisi untuk perubahan status ini.'); return; }
        if (!urlsOk(links)) { setErr('Evidence harus berupa URL http/https, satu per baris.'); return; }
        done({ note: note.trim(), attachment: links.trim() });
      }}>
        <p className="full"><strong>{open.label}</strong></p>
        <label className="full">Keterangan *<textarea aria-label="Keterangan" value={note} onChange={(e) => setNote(e.target.value)} autoFocus /></label>
        <label className="full">Evidence {open.needEvidence ? '*' : '(opsional)'}, URL per baris<textarea aria-label="Evidence" value={links} onChange={(e) => setLinks(e.target.value)} /></label>
        {err ? <p role="alert">{err}</p> : null}
        <footer><button type="button" onClick={() => done(null)}>Batal</button><button type="submit">Ubah status</button></footer>
      </form>
    </Modal>
  );
  return { dialog, ask };
}
