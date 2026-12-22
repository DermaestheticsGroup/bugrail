'use client';
// Topbar bell. Built from rows that already exist (status, assignment and review events, Open test cases): no notification store.
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { isNewer, seenKey, toDomain, unreadCount } from '@/lib/client/analytics';
import { dueFields, statusName } from '@/lib/client/bug-model';
import { hrefFor } from '@/lib/client/nav';
import { dueAt, isOverdue, resolveLevel } from '@/lib/domain/levels';
import { NotifCalc, type NotifEvent } from '@/lib/domain/notifications';
import { useApp } from './app-provider';
import { useCan, useLevels, useMaster } from './hooks';
import { useLive } from './use-live';

const readSeen = (email: string) => { try { return localStorage.getItem(seenKey(email)) || ''; } catch { return ''; } };
const later = (a: string, b: string) => (isNewer(a, b) ? a : b);

export default function NotifBell({ ws }: { ws: string }) {
  const app = useApp();
  const { me, can } = useCan();
  const { config } = app;
  const levels = useLevels(), master = useMaster();
  const [open, setOpen] = useState(false);
  const [local, setLocal] = useState(() => readSeen(me.email));
  // The server remembers when the bell was last opened on any device; this device's own time covers being offline.
  const seen = later(local, config!.notifSeen || '') || '';
  const files = useLive('SELECT id, name, workspace_id FROM files WHERE deleted_at IS NULL');
  const events = useLive("SELECT * FROM bug_events WHERE kind IN ('status','assignment')");
  const bugs = useLive('SELECT * FROM bugs WHERE deleted_at IS NULL');
  // Open ones for the reminder, and the ones I ran for their review result. Not every test case: this runs on every page.
  const tcs = useLive("SELECT id, code, file_id, status, created_by, created_at, test_case FROM testcases WHERE deleted_at IS NULL AND (status = 'Open' OR id IN (SELECT testcase_id FROM tc_events WHERE kind = 'run' AND lower(email) = lower(?)))", [me.email]);
  const tcEvents = useLive("SELECT * FROM tc_events WHERE testcase_id IN (SELECT testcase_id FROM tc_events WHERE kind = 'run' AND lower(email) = lower(?))", [me.email]);
  const canBug = can('bugreport_read'), canTc = can('testcase_read');
  const data = useMemo(() => {
    if (!files || !tcs || !bugs || !events || !tcEvents || !config) return null;
    const dom = toDomain(files, tcs, bugs, events, levels, tcEvents);
    const raw = new Map(bugs.map((b) => [b.id, dueFields(b)]));
    const off = new Set(config.workspaces.filter((w) => w.approval === false).map((w) => w.id));
    const wsOf = new Map(files.map((f) => [f.id, String(f.workspace_id ?? '')]));
    const top = levels.priority.slice(0, 2).map((l) => l.code);
    return NotifCalc.build({
      bugs: dom.bugs, testcases: dom.tcs, me: me.email, canBug, canTc, statusName: (s) => statusName(master, s),
      overdueAt: (b) => { const d = raw.get(b.id); return d && isOverdue(d) ? dueAt(d) : ''; },
      isHigh: (b) => top.includes(resolveLevel(levels.priority, b.priority)?.code ?? ''),
      approvalOn: (t) => !off.has(wsOf.get(t.fileId) ?? ''),
    });
  }, [files, tcs, bugs, events, tcEvents, config, levels, master, me.email, canBug, canTc]);
  const loaded = !!data;

  // One write per opening, once its data is on screen; closing marks what arrived while it was open, on this device only.
  useEffect(() => {
    if (!open || !loaded) return;
    const mark = () => { const now = new Date().toISOString(); try { localStorage.setItem(seenKey(me.email), now); } catch { /* private mode: the badge just stays */ } setLocal(now); };
    mark();
    if (navigator.onLine) void fetch('/api/notif-seen', { method: 'PUT' }).catch(() => { /* this device still remembers */ });
    return mark;
  }, [open, loaded, me.email]);

  const unread = data ? unreadCount(data.events, seen) + unreadCount(data.reminders, seen) : 0;
  const fileName = (id: string) => String(files?.find((f) => f.id === id)?.name ?? 'Tanpa File');
  const link = ({ target: t }: NotifEvent) => {
    if (!t.fileId) return hrefFor(ws, t.type === 'bug' ? 'bugs' : 'testcases');
    return t.type === 'bug' ? hrefFor(ws, `bugs/${encodeURIComponent(t.fileId)}/${encodeURIComponent(t.id)}`) : `${hrefFor(ws, `testcases/${encodeURIComponent(t.fileId)}`)}?tc=${encodeURIComponent(t.id)}`;
  };

  return (
    <span data-testid="notif" onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
      <button type="button" aria-label={unread ? `Notifikasi, ${unread} belum dibaca` : 'Notifikasi'} aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 0 0 4 0" /></svg>
        <span data-testid="notif-badge">{unread ? (unread > 99 ? '99+' : unread) : ''}</span>
      </button>
      {open ? (
        <div role="region" aria-label="Panel notifikasi" data-testid="notif-panel">
          {data?.reminders.length ? <h4>Pengingat</h4> : null}
          {data?.reminders.map((r) => (
            <p key={r.fileId} data-testid="notif-reminder"><Link href={hrefFor(ws, `testcases/${encodeURIComponent(r.fileId)}`)} onClick={() => setOpen(false)}>{r.count} test case belum dijalankan</Link><small>File: {fileName(r.fileId)}</small></p>
          ))}
          {data?.events.length ? <h4>Aktivitas</h4> : null}
          {data?.events.map((e, i) => (
            <p key={i} data-testid="notif-event"><strong>{e.head}</strong><br /><Link href={link(e)} onClick={() => setOpen(false)}>{e.text}</Link>{e.note ? <small>{e.reject ? 'Alasan' : 'Catatan'}: {e.note}</small> : null}<small>{new Date(e.at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}</small></p>
          ))}
          {data && !data.events.length && !data.reminders.length ? <p>Belum ada notifikasi untuk Anda.</p> : null}
        </div>
      ) : null}
    </span>
  );
}
