'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BUG_FORM, BUG_TITLE_MAX } from '@/lib/domain/forms';
import { dueAt, isOverdue, levelColor, levelName, slaLabel, suggestDue } from '@/lib/domain/levels';
import { userName } from '@/lib/domain/notifications';
import { stepsHtmlToText } from '@/lib/domain/steps';
import { ALL_WS, hrefFor } from '@/lib/client/nav';
import { BugFormError, addComment, bulkPriority, changeStatus, deleteBugs, emptyBugForm, saveBug, type BugForm, type StatusChange } from '@/lib/client/bugs';
import {
  boardColumns, bugCodeOf, defaultBugUi, dueFields, filterBugs, inferPlatform, readExtra, reopenCount, reportDay, similarBugs,
  statusName, statusRule, tcPrefill, CLOSE_DENIED_MESSAGE, QA_BLOCK_MESSAGE, type Levels,
} from '@/lib/client/bug-model';
import { effectiveSelection, paginate, uniqueValues } from '@/lib/client/testcase-model';
import type { StatusDef } from '@/lib/domain/status';
import type { Row } from '@/lib/db-types';
import { useApp } from './app-provider';
import { BugIo } from './file-io';
import { Avatar, Empty, Loading, Modal, Pager, StatusBadge, Tabs, choose, confirmDelete, toast } from './ds';
import { FileList, FileTabs } from './file-list';
import { useCan, useLevels, useMaster, useRun } from './hooks';
import { useStatusNote, type AskNote } from './status-note';
import { useLive } from './use-live';

const s = (v: unknown) => (typeof v === 'string' ? v : '');
const when = (v: unknown) => (s(v) ? new Date(s(v)).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '-');
const dueText = (iso: string) => new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });

export default function BugScreen({ ws, rest }: { ws: string; rest: string[] }) {
  const fileId = rest[0] ? decodeURIComponent(rest[0]) : null;
  if (!fileId) return <FileList ws={ws} area="bugs" />;
  if (rest[1] === 'board') return <BugFile key={fileId} ws={ws} fileId={fileId} view="board" />;
  if (rest[1]) return <BugDetail ws={ws} fileId={fileId} bugId={decodeURIComponent(rest[1])} />;
  return <BugFile key={fileId} ws={ws} fileId={fileId} view="table" />;
}

function useBugCan() {
  const c = useCan();
  const update = c.can('bugreport_update'), status = c.can('bugreport_updateStatusPriority'), priority = c.can('bugreport_priority');
  return {
    ...c,
    // Legacy: QA is whoever holds bugreport_statusQA and is not an admin.
    isQA: !c.isAdmin && c.can('bugreport_statusQA'),
    canClose: c.can('bugreport_close'), canStatus: update || status, canPriority: priority, canEdit: update || status || priority,
  };
}

export const Due = ({ b }: { b: Row }) => {
  const f = dueFields(b), due = dueAt(f);
  if (!due) return <>-</>;
  return isOverdue(f) ? <span className="overdue" title="Lewat SLA">⚠ {dueText(due)}</span> : <span style={{ whiteSpace: 'nowrap' }}>{dueText(due)}</span>;
};
const StatusPill = ({ master, code }: { master: StatusDef[]; code: unknown }) => <StatusBadge color={master.find((m) => m.code === code)?.color}>{statusName(master, code) || '-'}</StatusBadge>;
const LevelPill = ({ levels, kind, value }: { levels: Levels; kind: 'severity' | 'priority'; value: unknown }) => (value ? <StatusBadge color={levelColor(levels[kind], value)}>{levelName(levels[kind], value)}</StatusBadge> : <>-</>);

function BugFile({ ws, fileId, view }: { ws: string; fileId: string; view: 'table' | 'board' }) {
  const app = useApp();
  const c = useBugCan();
  const { dialog, ask } = useStatusNote();
  const params = useSearchParams();
  const fromTc = params.get('newFromTc');
  const { n, bump, err, setErr, run } = useRun();
  const [ui, setUi] = useState(defaultBugUi);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [form, setForm] = useState<{ id: string | null; tcId: string | null } | null>(null);
  const opened = useRef(false);
  const file = useLive('SELECT id, name, workspace_id FROM files WHERE id = ? AND deleted_at IS NULL', [fileId], n);
  const all = useLive('SELECT * FROM bugs WHERE file_id = ? AND deleted_at IS NULL ORDER BY rowid', [fileId], n);
  const tcs = useLive('SELECT id, code FROM testcases WHERE id IN (SELECT test_case_id FROM bugs WHERE file_id = ?)', [fileId], n);
  const master = useMaster(n);
  const levels = useLevels(n);
  const tcLabel = useMemo(() => { const m = new Map((tcs ?? []).map((t) => [String(t.id), s(t.code) || 'belum bernomor'])); return (id: unknown) => (id ? m.get(String(id)) ?? '' : ''); }, [tcs]);
  const rows = useMemo(() => filterBugs(all ?? [], ui, tcLabel, levels.priority), [all, ui, tcLabel, levels]);
  const pg = paginate(rows, ui.page, ui.pageSize);
  const set = (p: Partial<typeof ui>) => setUi((u) => ({ ...u, ...p, page: 'page' in p ? p.page! : 1 }));
  const eff = effectiveSelection(selected, rows); // only ids still visible: bulk actions never touch hidden or deleted rows

  // "Buat Bug" from a test case lands here with ?newFromTc=<id>: open the form once, prefilled.
  useEffect(() => { if (fromTc && all && !opened.current) { opened.current = true; setForm({ id: null, tcId: fromTc }); } }, [fromTc, all]);

  if (file && file.length === 0) return <Empty testid="file-gone">File ini sudah tidak ada. <Link href={hrefFor(ws, 'bugs')}>Kembali ke daftar file</Link></Empty>;
  if (!file || !all) return <Loading />;

  // One entry point for every status move: the rules, then the note when they ask for one, then the write.
  async function move(ids: string[], to: string, label: string): Promise<boolean> {
    const bugs = (all ?? []).filter((b) => ids.includes(String(b.id)));
    if (to === 'CLOSED' && !c.canClose) { toast('error', CLOSE_DENIED_MESSAGE); return false; }
    const rule = statusRule(bugs, to, c.isQA);
    if (!rule.ok) { toast('error', QA_BLOCK_MESSAGE); return false; }
    let change: StatusChange | null = { note: '', attachment: '' };
    if (rule.needNote) { change = await ask(label, rule.needEvidence); if (!change) return false; }
    return run(() => changeStatus(app.ctx!, ids, to, change, { isQA: c.isQA, canClose: c.canClose }), 'Status bug diperbarui.');
  }
  const remove = async (ids: string[], what: string) => { if (await confirmDelete(what)) await run(async () => { await deleteBugs(app.ctx!, ids); setSelected(new Set()); }, `${what} dihapus.`); };

  const ids = pg.items.map((r) => String(r.id));
  const sortTh = (key: string, label: string) => (
    <th aria-sort={ui.sortKey === key ? (ui.sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="sort" onClick={() => set({ sortKey: key, sortDir: ui.sortKey === key && ui.sortDir === 'asc' ? 'desc' : 'asc' })}>{label} {ui.sortKey === key ? (ui.sortDir === 'asc' ? '↑' : '↓') : ''}</button>
    </th>
  );
  const targets = master.filter((m) => m.code !== 'CLOSED' || c.canClose);

  return (
    <section>
      <div className="bl-crumb">
        <Link href={hrefFor(ws, 'bugs')}>← Daftar file</Link> <strong>{s(file[0]?.name)}</strong>
        <FileTabs ws={ws} fileId={fileId} current="bugs" />
      </div>
      {err ? <p role="alert">{err}</p> : null}
      {dialog}
      <div className="bl-toolbar">
        {(['table', 'board'] as const).map((v) => <Link key={v} className={`btn${view === v ? ' primary' : ''}`} aria-current={view === v ? 'page' : undefined} href={hrefFor(ws, `bugs/${encodeURIComponent(fileId)}${v === 'board' ? '/board' : ''}`)}>{v === 'table' ? 'Tabel' : 'Board'}</Link>)}
        <span className="push" />
        <BugIo fileId={fileId} fileName={s(file[0]?.name)} workspaceId={s(file[0]?.workspace_id) || null} rows={rows} master={master} levels={levels} onDone={bump} />
        {c.can('bugreport_create') ? <button type="button" className="primary" onClick={() => setForm({ id: null, tcId: null })}>+ Buat Bug</button> : null}
      </div>
      <div role="search">
        <input type="search" aria-label="Cari bug" placeholder="Cari ID, judul, module, test case…" value={ui.search} onChange={(e) => set({ search: e.target.value })} />
        <select aria-label="Filter module" value={ui.module} onChange={(e) => set({ module: e.target.value })}><option value="">Semua module</option>{uniqueValues(all, 'module').map((m) => <option key={m}>{m}</option>)}</select>
        <select aria-label="Filter severity" value={ui.severity} onChange={(e) => set({ severity: e.target.value })}><option value="">Semua severity</option>{levels.severity.map((l) => <option key={l.code}>{l.name}</option>)}</select>
        <select aria-label="Filter priority" value={ui.priority} onChange={(e) => set({ priority: e.target.value })}><option value="">Semua priority</option>{levels.priority.map((l) => <option key={l.code}>{l.name}</option>)}</select>
        <select aria-label="Filter status" value={ui.status} onChange={(e) => set({ status: e.target.value })}><option value="">Semua status</option>{master.map((m) => <option key={m.code} value={m.code}>{m.name}</option>)}</select>
        <select aria-label="Filter tester" value={ui.tester} onChange={(e) => set({ tester: e.target.value })}><option value="">Semua tester</option>{uniqueValues(all, 'tester').map((m) => <option key={m} value={m}>{userName(m)}</option>)}</select>
        <input type="date" aria-label="Dilaporkan dari" value={ui.dateFrom} max={ui.dateTo || undefined} onChange={(e) => set({ dateFrom: e.target.value })} />
        <input type="date" aria-label="Dilaporkan sampai" value={ui.dateTo} min={ui.dateFrom || undefined} onChange={(e) => set({ dateTo: e.target.value })} />
        <button type="button" onClick={() => setUi(defaultBugUi())}>Reset</button>
      </div>

      {view === 'table' && eff.length > 0 ? (
        <div data-testid="bulk-bar">
          {eff.length} bug dipilih
          {c.canStatus ? (
            <select aria-label="Ubah status terpilih" value="" onChange={(e) => { const v = e.target.value; if (v) void move(eff, v, `${eff.length} bug → ${statusName(master, v)}`).then((ok) => { if (ok) setSelected(new Set()); }); }}>
              <option value="">Ubah status…</option>{targets.map((m) => <option key={m.code} value={m.code}>{m.name}</option>)}
            </select>
          ) : null}
          {c.canPriority ? (
            <select aria-label="Ubah priority terpilih" value="" onChange={(e) => { const v = e.target.value; if (v) void run(async () => { const k = await bulkPriority(app.ctx!, eff, v, levels.priority); toast('success', k ? `Priority ${k} bug diubah menjadi ${v}.` : `Semua bug terpilih sudah ber-priority ${v}.`); setSelected(new Set()); }); }}>
              <option value="">Ubah priority…</option>{levels.priority.map((l) => <option key={l.code}>{l.name}</option>)}
            </select>
          ) : null}
          {c.can('bugreport_delete') ? <button type="button" className="danger" onClick={() => void remove(eff, `${eff.length} bug`)}>Hapus terpilih</button> : null}
          <button type="button" onClick={() => setSelected(new Set())}>Batal pilih</button>
        </div>
      ) : null}

      {rows.length === 0 ? <Empty testid="bug-empty">{all.length ? 'Data tidak ditemukan. Coba kata kunci atau filter lain.' : 'Belum ada Bug Report di file ini.'}</Empty> : view === 'table' ? (
        <>
          <div className="bl-scroll"><table data-testid="bug-table">
            <thead><tr>
              <th><input type="checkbox" aria-label="Pilih halaman ini" checked={ids.length > 0 && ids.every((i) => selected.has(i))} onChange={(e) => setSelected((cur) => { const nx = new Set(cur); ids.forEach((i) => (e.target.checked ? nx.add(i) : nx.delete(i))); return nx; })} /></th>
              {sortTh('id', 'ID')}{sortTh('title', 'Bug')}{sortTh('module', 'Module')}{sortTh('status', 'Status')}{sortTh('severity', 'Severity')}{sortTh('priority', 'Priority')}<th>Due date</th><th>Test case</th><th>Tester</th>{sortTh('reportDate', 'Dilaporkan')}<th><span hidden>Aksi</span></th>
            </tr></thead>
            <tbody>
              {pg.items.map((b) => {
                const id = String(b.id), href = hrefFor(ws, `bugs/${encodeURIComponent(fileId)}/${encodeURIComponent(id)}`);
                return (
                  <tr key={id}>
                    <td><input type="checkbox" aria-label={`Pilih ${bugCodeOf(b)}`} checked={selected.has(id)} onChange={(e) => setSelected((cur) => { const nx = new Set(cur); if (e.target.checked) nx.add(id); else nx.delete(id); return nx; })} /></td>
                    <td style={{ whiteSpace: 'nowrap' }}><Link href={href}>{b.code ? s(b.code) : 'menunggu nomor'}</Link></td>
                    <td className="clip">{s(b.title)}</td><td>{s(b.module) || '-'}</td><td><StatusPill master={master} code={b.status_code} /></td>
                    <td><LevelPill levels={levels} kind="severity" value={b.severity} /></td><td><LevelPill levels={levels} kind="priority" value={b.priority} /></td><td><Due b={b} /></td>
                    <td>{tcLabel(b.test_case_id) || '-'}</td><td title={s(b.tester)}>{userName(b.tester) || '-'}</td><td style={{ whiteSpace: 'nowrap' }}>{reportDay(b) || '-'}</td>
                    <td><div className="bl-row-actions">
                      {c.canEdit ? <button type="button" onClick={() => setForm({ id, tcId: null })}>Edit</button> : null}
                      <Link className="btn" href={`${href}?print=1`}>Print</Link>
                      {c.can('bugreport_delete') ? <button type="button" className="danger" onClick={() => void remove([id], `bug ${bugCodeOf(b)}`)}>Hapus</button> : null}
                    </div></td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
          <Pager page={pg.page} pages={pg.pages} info={`Menampilkan ${pg.items.length} dari ${rows.length} bug`} onPage={(page) => set({ page })} />
        </>
      ) : (
        <Board ws={ws} fileId={fileId} rows={rows} master={master} levels={levels} tcLabel={tcLabel} canMove={c.canStatus && c.can('bugreport_board')} targets={targets} onMove={(id, to, label) => void move([id], to, label)} />
      )}

      {form ? (
        <BugFormView key={form.id ?? `new-${form.tcId ?? ''}`} ws={ws} fileId={fileId} bugId={form.id} tcId={form.tcId} master={master} levels={levels} existing={all}
          onCancel={() => setForm(null)} onSaved={() => { setForm(null); setErr(null); bump(); }} ask={ask} />
      ) : null}
    </section>
  );
}

// Without bugreport_board the board is there to look at: no drag, no move menu.
function Board({ ws, fileId, rows, master, levels, tcLabel, canMove, targets, onMove }: { ws: string; fileId: string; rows: Row[]; master: StatusDef[]; levels: Levels; tcLabel: (id: unknown) => string; canMove: boolean; targets: StatusDef[]; onMove: (id: string, to: string, label: string) => void }) {
  const cols = boardColumns(master, rows);
  const [over, setOver] = useState<string | null>(null);
  return (
    <>
      {canMove ? null : <p><small>Board hanya bisa dilihat: role Anda tidak punya izin mengubah status lewat Board.</small></p>}
      <div data-testid="board" style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        {cols.map((col) => (
          <div key={col.code} data-status={col.code} data-testid={`col-${col.code}`} style={{ minWidth: 220, borderTop: `3px solid ${col.color ?? '#999'}`, background: over === col.code ? 'var(--rw-soft)' : undefined }}
            onDragOver={canMove ? (e) => { e.preventDefault(); setOver(col.code); } : undefined} onDragLeave={() => setOver(null)}
            onDrop={canMove ? (e) => {
              e.preventDefault(); setOver(null);
              const id = e.dataTransfer.getData('text/plain');
              const b = rows.find((r) => String(r.id) === id);
              if (b && b.status_code !== col.code) onMove(id, col.code, `${bugCodeOf(b)}: ${statusName(master, b.status_code)} → ${col.name}`);
            } : undefined}>
            <h3>{col.name} <span data-testid={`count-${col.code}`}>{col.items.length}</span></h3>
            {col.items.map((b) => (
              <div key={String(b.id)} className={`bl-board-card${canMove ? ' dragging-card' : ''}`} draggable={canMove} data-id={String(b.id)} onDragStart={(e) => e.dataTransfer.setData('text/plain', String(b.id))}>
                <Link href={hrefFor(ws, `bugs/${encodeURIComponent(fileId)}/${encodeURIComponent(String(b.id))}`)}>{b.code ? s(b.code) : 'menunggu nomor'}</Link>
                <div>{s(b.title)}</div>
                <div className="meta"><LevelPill levels={levels} kind="severity" value={b.severity} />{b.priority ? <LevelPill levels={levels} kind="priority" value={b.priority} /> : null}<span>{userName(b.assignee) || userName(b.tester)}</span>{tcLabel(b.test_case_id) ? <span>{tcLabel(b.test_case_id)}</span> : null}{isOverdue(dueFields(b)) ? <span className="overdue">⚠ Lewat SLA</span> : null}</div>
                {canMove ? (
                  <select aria-label={`Pindahkan ${bugCodeOf(b)}`} value="" onChange={(e) => { if (e.target.value) onMove(String(b.id), e.target.value, `${bugCodeOf(b)}: ${statusName(master, b.status_code)} → ${statusName(master, e.target.value)}`); }}>
                    <option value="">Pindah ke…</option>{targets.filter((m) => m.code !== b.status_code).map((m) => <option key={m.code} value={m.code}>{m.name}</option>)}
                  </select>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

const TC_LIST_MAX = 40;

function BugFormView({ ws, fileId, bugId, tcId, master, levels, existing, onSaved, onCancel, ask }: {
  ws: string; fileId: string; bugId: string | null; tcId: string | null; master: StatusDef[]; levels: Levels; existing: Row[];
  onSaved: () => void; onCancel: () => void; ask: AskNote;
}) {
  const app = useApp();
  const c = useBugCan();
  const me = c.me;
  const editing = bugId ? existing.find((b) => b.id === bugId) ?? null : null;
  const creating = !editing;
  // Without full edit: status, priority and due date only, each by its own permission.
  const limited = !creating && !c.can('bugreport_update');
  const reportDate = s(editing?.report_date) || new Date().toISOString();
  // Test cases of this file's workspace, this file's own first.
  const tcs = useLive(`SELECT * FROM testcases WHERE deleted_at IS NULL AND file_id IN (SELECT id FROM files WHERE deleted_at IS NULL AND workspace_id IS (SELECT workspace_id FROM files WHERE id = ?)) ORDER BY (file_id = ?) DESC, rowid`, [fileId, fileId]);
  const linked = useLive('SELECT * FROM testcases WHERE id = ?', [s(editing?.test_case_id) || tcId || '']);
  const file = useLive('SELECT workspace_id FROM files WHERE id = ?', [fileId]);
  const [f, setF] = useState<BugForm | null>(null);
  const initial = useRef('');
  const formRef = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState<string | null>(null);
  const [tcQuery, setTcQuery] = useState('');
  const linkLocked = !!(editing ? editing.test_case_id : tcId);

  // Initial values once the test cases (for a prefill) have loaded.
  useEffect(() => {
    if (f || !linked) return;
    let next: BugForm;
    if (editing) {
      const x = readExtra(editing);
      next = {
        test_case_id: s(editing.test_case_id) || null, module: s(editing.module), scenario: s(x.scenario), preconditions: s(x.preconditions), test_data: s(x.testData),
        steps: stepsHtmlToText(s(editing.steps)), expected_result: s(editing.expected_result), useTcSteps: !!x.useTcSteps, useTcExpected: !!x.useTcExpected,
        tester: s(editing.tester), title: s(editing.title), description: s(editing.description), actual_result: s(editing.actual_result),
        severity: s(editing.severity), priority: levelName(levels.priority, editing.priority), due_date: s(x.dueDate).length === 10 ? `${x.dueDate}T23:59` : s(x.dueDate), status_code: s(editing.status_code), environment: s(editing.environment),
        build_version: s(editing.build_version), platform: inferPlatform(editing), os: s(x.os), browser: s(editing.browser), device: s(editing.device),
        attachments: s(editing.attachments), assignee: s(editing.assignee),
      };
    } else {
      const base = emptyBugForm(me.email, master[0]?.code ?? 'OPEN');
      const tc = tcId ? linked[0] : undefined;
      next = tc ? { ...base, test_case_id: String(tc.id), ...tcPrefill(tc), useTcSteps: !!tcPrefill(tc).steps, useTcExpected: !!tcPrefill(tc).expected_result } : base;
    }
    initial.current = JSON.stringify(next);
    setF(next);
  }, [linked, f]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!f) return null;
  const set = (p: Partial<BugForm>) => setF({ ...f, ...p });
  const show = BUG_FORM.conditionalFields(f.platform);
  const tc = f.test_case_id ? (tcs ?? []).find((t) => t.id === f.test_case_id) ?? linked?.find((t) => t.id === f.test_case_id) : undefined;
  const wsId = s(file?.[0]?.workspace_id);
  // Assignee list = members of the file's workspace (all users when it has none), keeping a no-longer-listed current assignee selectable.
  const people = app.config!.users.filter((u) => !wsId || u.workspaceIds.includes(wsId) || (me.role === 'admin' && u.role === 'admin')).map((u) => u.email);
  if (f.assignee && !people.includes(f.assignee)) people.push(f.assignee);
  const similar = creating && f.title.trim().length >= 5 ? similarBugs(f.title, existing, bugId, ['CLOSED', 'REJECTED']) : [];
  const modules = [...new Set([...(tcs ?? []).filter((t) => t.file_id === fileId), ...existing].map((r) => s(r.module)).filter(Boolean))].sort();
  const q = tcQuery.trim().toLowerCase();
  const matches = (tcs ?? []).filter((t) => !q || `${s(t.code)} ${s(t.module)} ${s(t.scenario)} ${s(t.test_case)}`.toLowerCase().includes(q)).slice(0, TC_LIST_MAX);
  const priorityLevel = levels.priority.find((l) => l.name === f.priority);

  function pickTc(id: string) {
    const t = (tcs ?? []).find((x) => x.id === id);
    if (!t) { set({ test_case_id: null }); return; }
    const p = tcPrefill(t);
    // A test case fills what the tester has not typed yet; steps and expected result follow their "from test case" boxes.
    set({
      test_case_id: id, module: f!.module || p.module, scenario: f!.scenario || p.scenario, preconditions: f!.preconditions || p.preconditions, test_data: f!.test_data || p.test_data,
      steps: f!.steps.trim() ? f!.steps : p.steps, useTcSteps: !f!.steps.trim() && !!p.steps, expected_result: f!.expected_result.trim() ? f!.expected_result : p.expected_result, useTcExpected: !f!.expected_result.trim() && !!p.expected_result,
      actual_result: f!.actual_result || p.actual_result, attachments: f!.attachments || p.attachments,
    });
  }

  async function requestClose() {
    if (JSON.stringify(f) === initial.current) { onCancel(); return; }
    const a = await choose({ title: 'Simpan perubahan?', message: 'Isian bug report belum disimpan.', confirmLabel: 'Simpan', extraLabel: 'Buang', cancelLabel: 'Lanjut edit' });
    if (a === 'extra') onCancel(); else if (a === 'confirm') formRef.current?.requestSubmit();
  }

  async function analyze() {
    if (!tc || !s(tc.actual_result).trim()) return;
    setAi('AI sedang menganalisa…');
    try {
      const p = tcPrefill(tc);
      const res = await fetch('/api/bug/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ testcase: {
        module: p.module, scenario: p.scenario, testCase: s(tc.test_case), preconditions: p.preconditions, steps: p.steps, testData: p.test_data, expectedResult: p.expected_result, actualResult: p.actual_result } }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Analisa gagal');
      const sev = levels.severity.find((l) => l.name.toLowerCase() === s(data.severity).toLowerCase() || l.code === s(data.severity).toUpperCase())?.name;
      setF((cur) => cur && ({ ...cur, title: cur.title.trim() ? cur.title : s(data.title), severity: cur.severity || sev || '', description: cur.description.trim() ? cur.description : s(data.analysis) }));
      setAi('Draft bug dari AI terisi. Cek dulu, lalu simpan.');
    } catch (e) { setAi(`Analisa AI gagal (${(e as Error).message}). Isi manual.`); }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return; // no double submit
    setErrors({}); setMsg(null); setBusy(true);
    try {
      let change: StatusChange | null = null;
      if (editing && f!.status_code !== s(editing.status_code)) {
        if (f!.status_code === 'CLOSED' && !c.canClose) { setMsg(CLOSE_DENIED_MESSAGE); return; }
        const rule = statusRule([editing], f!.status_code, c.isQA);
        if (!rule.ok) { setMsg(QA_BLOCK_MESSAGE); return; }
        change = rule.needNote ? await ask(`${bugCodeOf(editing)}: ${statusName(master, editing.status_code)} → ${statusName(master, f!.status_code)}`, rule.needEvidence) : { note: '', attachment: '' };
        if (!change) return; // the form stays open so nothing typed is lost
      }
      await saveBug(app.ctx!, { fileId, bugId: bugId ?? undefined, form: f!, limited, isQA: c.isQA, canClose: c.canClose, canPriority: c.canPriority, change, firstStatus: master[0]?.code ?? 'OPEN' });
      toast('success', creating ? 'Bug report dibuat.' : 'Bug report disimpan.');
      onSaved();
    } catch (x) {
      if (x instanceof BugFormError) setErrors(x.errors); else setMsg((x as Error).message);
    } finally { setBusy(false); }
  }

  const fail = (k: string) => (errors[k] ? <span role="alert" data-error={k}>{errors[k]}</span> : null);
  const field = (name: keyof BugForm, label: string, opts: { area?: boolean; req?: boolean; errKey?: string; full?: boolean; list?: string; max?: number } = {}) => (
    <label className={opts.area || opts.full ? 'full' : undefined}>{label}{opts.req ? ' *' : ''}{opts.area || String(f[name] ?? '').includes('\n') /* an <input> would drop the line breaks on save */
      ? <textarea aria-label={label} value={String(f[name] ?? '')} disabled={limited} onChange={(e) => set({ [name]: e.target.value } as Partial<BugForm>)} />
      : <input aria-label={label} list={opts.list} maxLength={opts.max} value={String(f[name] ?? '')} disabled={limited} onChange={(e) => set({ [name]: e.target.value } as Partial<BugForm>)} />}
      {fail(opts.errKey ?? String(name))}</label>
  );
  const select = (name: keyof BugForm, label: string, options: string[], placeholder: string, disabled = limited, onPick?: (v: string) => Partial<BugForm>) => {
    const v = String(f[name] ?? '');
    return (
      <label>{label}<select aria-label={label.replace(' *', '')} value={v} disabled={disabled} onChange={(e) => set({ [name]: e.target.value, ...onPick?.(e.target.value) } as Partial<BugForm>)}>
        <option value="">{placeholder}</option>{(v && !options.includes(v) ? [...options, v] : options).map((o) => <option key={o}>{o}</option>)}</select>{fail(String(name))}</label>
    );
  };

  return (
    <Modal title={editing ? `Edit bug ${bugCodeOf(editing)}` : 'Buat Bug Report'} kind="bug-form" wide onClose={() => void requestClose()}>
      <form ref={formRef} className="bl-form" aria-label="Bug form" onSubmit={(e) => void submit(e)}>
        {msg ? <p role="alert">{msg}</p> : null}
        <h3>Test case</h3>
        {linkLocked || limited ? (
          <label className="full">Test case terkait<input readOnly disabled value={tc ? `${s(tc.code) || 'belum bernomor'} · ${s(tc.scenario)}` : 'Tidak terkait test case'} /></label>
        ) : (
          <>
            <label>Cari test case<input type="search" placeholder="ID, module, atau scenario" value={tcQuery} onChange={(e) => setTcQuery(e.target.value)} /></label>
            <label>Test case terkait<select aria-label="Test case" value={f.test_case_id ?? ''} onChange={(e) => pickTc(e.target.value)}>
              <option value="">Tidak terkait test case</option>
              {tc && !matches.includes(tc) ? <option value={String(tc.id)}>{s(tc.code) || 'belum bernomor'} · {s(tc.scenario).slice(0, 80)}</option> : null}
              {matches.map((t) => <option key={String(t.id)} value={String(t.id)}>{s(t.code) || 'belum bernomor'} · {s(t.scenario).slice(0, 80)}</option>)}
            </select>{matches.length === TC_LIST_MAX ? <small className="hint">{TC_LIST_MAX} teratas. Ketik untuk mempersempit.</small> : null}</label>
          </>
        )}
        {tc && ['Failed', 'Blocked'].includes(s(tc.status)) && s(tc.actual_result).trim() && creating ? <div className="full"><button type="button" onClick={() => void analyze()} disabled={!app.sync.online}>{app.sync.online ? 'Analisa dengan AI' : 'Analisa AI perlu koneksi'}</button> {ai ? <small data-testid="ai-status">{ai}</small> : null}</div> : null}
        {field('module', 'Module', { req: true, list: 'bug-modules' })}<datalist id="bug-modules">{modules.map((m) => <option key={m} value={m} />)}</datalist>
        {field('scenario', 'Scenario')}{field('preconditions', 'Pre-condition', { area: true })}{field('test_data', 'Test Data', { area: true })}
        <h3>Laporan bug</h3>
        {field('title', 'Bug Title', { req: true, full: true, max: BUG_TITLE_MAX })}
        {similar.length ? <div className="full" data-testid="similar">{similar.map((b) => <p key={String(b.id)}>Bug serupa: <Link href={hrefFor(ws, `bugs/${encodeURIComponent(fileId)}/${encodeURIComponent(String(b.id))}`)} target="_blank">{bugCodeOf(b)}</Link> {s(b.title)}</p>)}</div> : null}
        {field('steps', 'Steps to Reproduce', { area: true, req: true })}
        {tc && s(tc.steps) ? <label className="full check"><input type="checkbox" checked={f.useTcSteps} disabled={limited} onChange={(e) => set({ useTcSteps: e.target.checked, ...(e.target.checked ? { steps: tcPrefill(tc).steps } : {}) })} /> Steps dari test case</label> : null}
        {field('expected_result', 'Expected Result', { area: true, req: true, errKey: 'expectedResult' })}
        {tc && s(tc.expected_result) ? <label className="full check"><input type="checkbox" checked={f.useTcExpected} disabled={limited} onChange={(e) => set({ useTcExpected: e.target.checked, ...(e.target.checked ? { expected_result: tcPrefill(tc).expected_result } : {}) })} /> Expected Result dari test case</label> : null}
        {field('actual_result', 'Actual Result', { area: true, req: true, errKey: 'actualResult' })}
        {field('description', 'Impact / Catatan Tambahan', { area: true })}
        {select('severity', 'Severity *', levels.severity.map((l) => l.name), 'Pilih severity')}
        <label>Status<select aria-label="Status" value={f.status_code} disabled={creating || (limited && !c.canStatus)} onChange={(e) => set({ status_code: e.target.value })}>
          {master.map((m) => <option key={m.code} value={m.code} disabled={m.code === 'CLOSED' && !c.canClose && f.status_code !== 'CLOSED'}>{m.name}</option>)}</select>{creating ? <small className="hint">Bug baru selalu mulai dari status ini.</small> : null}</label>
        {select('priority', 'Priority', levels.priority.map((l) => l.name), 'Belum ditentukan', !c.canPriority, (v) => ({ due_date: suggestDue(levels.priority, v, reportDate) }))}
        <label>Due date (WIB)<input type="datetime-local" aria-label="Due date" value={f.due_date} disabled={!c.canPriority || !f.priority} onChange={(e) => set({ due_date: e.target.value })} />
          <small className="hint">{!c.canPriority ? 'Priority dan due date diisi oleh PM.' : priorityLevel?.slaHours ? `SLA ${priorityLevel.name}: ${slaLabel(priorityLevel.slaHours)} sejak dilaporkan.` : 'Terisi otomatis dari SLA saat priority dipilih.'}</small></label>
        <label>Assign ke<select aria-label="Assign ke" value={f.assignee} disabled={limited} onChange={(e) => set({ assignee: e.target.value })}><option value="">Belum di-assign</option>{people.map((p) => <option key={p} value={p}>{userName(p)}</option>)}</select></label>
        <label>Tester<input readOnly disabled title={f.tester} value={userName(f.tester)} /></label>
        {field('attachments', 'Attachment, URL per baris', { area: true, errKey: 'attachments' })}
        <h3>Environment</h3>
        {select('environment', 'Environment', BUG_FORM.ENVIRONMENTS, 'Pilih environment')}
        {field('build_version', 'Build Version')}
        {select('platform', 'Platform', BUG_FORM.PLATFORMS, 'Pilih platform')}
        {field('os', 'OS')}
        {show.browser || (!creating && f.browser) ? field('browser', 'Browser') : null}
        {show.device || (!creating && f.device) ? field('device', 'Device') : null}
        <footer><button type="button" onClick={() => void requestClose()}>Batal</button><button type="submit" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan'}</button></footer>
      </form>
    </Modal>
  );
}

function BugDetail({ ws, fileId, bugId }: { ws: string; fileId: string; bugId: string }) {
  const app = useApp();
  const c = useBugCan();
  const params = useSearchParams();
  const { dialog, ask } = useStatusNote();
  const { n, bump, err, run } = useRun();
  const [tab, setTab] = useState<'comment' | 'activity' | 'all'>('comment');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const bug = useLive('SELECT * FROM bugs WHERE id = ?', [bugId], n);
  const siblings = useLive('SELECT * FROM bugs WHERE file_id = ? AND deleted_at IS NULL ORDER BY rowid', [fileId], n);
  const events = useLive('SELECT * FROM bug_events WHERE bug_id = ? ORDER BY at, id', [bugId], n);
  const tc = useLive('SELECT id, code, file_id FROM testcases WHERE deleted_at IS NULL AND id = (SELECT test_case_id FROM bugs WHERE id = ?)', [bugId], n);
  const master = useMaster(n);
  const levels = useLevels(n);
  const ready = !!(bug?.[0] && events && tc);
  // "Print" in the list opens this page with ?print=1: only this bug goes on paper.
  const printed = useRef(false);
  useEffect(() => { if (ready && params.get('print') && !printed.current) { printed.current = true; setTimeout(() => window.print(), 150); } }, [ready, params]);
  if (!bug || !events) return <Loading />;
  const b = bug[0];
  if (!b || b.deleted_at) return <Empty testid="bug-gone">Bug ini sudah tidak ada. <Link href={hrefFor(ws, `bugs/${encodeURIComponent(fileId)}`)}>Kembali ke daftar bug</Link></Empty>;
  const x = readExtra(b);
  const feed = events.filter((e) => tab === 'all' || (tab === 'comment' ? e.kind === 'comment' : e.kind !== 'comment'));
  const retests = reopenCount(events);
  const canComment = ['bugreport_create', 'bugreport_update', 'bugreport_updateStatusPriority', 'bugreport_statusQA'].some(c.can);
  const links = (v: unknown) => s(v).split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (/^https?:\/\//i.test(l) ? <div key={l}><a href={l} target="_blank" rel="noopener noreferrer">{l}</a></div> : <div key={l}>{l}</div>));
  const block = (title: string, body: React.ReactNode, testid?: string) => <div key={title}><h3>{title}</h3><div className="bl-text" data-testid={testid}>{body || '-'}</div></div>;
  const prop = (l: string, v: React.ReactNode) => <Prop key={l} l={l} v={v} />;

  async function setStatus(to: string) {
    if (to === 'CLOSED' && !c.canClose) { toast('error', CLOSE_DENIED_MESSAGE); return; }
    const rule = statusRule([b], to, c.isQA);
    if (!rule.ok) { toast('error', QA_BLOCK_MESSAGE); return; }
    const change = rule.needNote ? await ask(`${bugCodeOf(b)}: ${statusName(master, b.status_code)} → ${statusName(master, to)}`, rule.needEvidence) : { note: '', attachment: '' };
    if (change) await run(() => changeStatus(app.ctx!, [bugId], to, change, { isQA: c.isQA, canClose: c.canClose }), 'Status bug diperbarui.');
  }

  return (
    <section aria-label="Bug detail">
      <div className="bl-toolbar">
        <Link href={hrefFor(ws, `bugs/${encodeURIComponent(fileId)}`)}>← Daftar bug</Link><span className="push" />
        {c.canStatus ? <select aria-label="Ubah status" value="" onChange={(e) => { if (e.target.value) void setStatus(e.target.value); }}><option value="">Ubah status…</option>{master.filter((m) => m.code !== b.status_code && (m.code !== 'CLOSED' || c.canClose)).map((m) => <option key={m.code} value={m.code}>{m.name}</option>)}</select> : null}
        {c.canEdit ? <button type="button" onClick={() => setEditing(true)}>Edit</button> : null}
        <button type="button" onClick={() => window.print()}>Print</button>
      </div>
      {dialog}{err ? <p role="alert">{err}</p> : null}
      <h2 data-testid="bug-title" style={{ marginTop: 0 }}>{s(b.code) || 'Menunggu nomor'} · {s(b.title)}</h2>
      <div className="bl-detail">
        <div>
          <div className="bl-card">
            {x.scenario ? block('Scenario', s(x.scenario)) : null}{x.preconditions ? block('Pre-condition', s(x.preconditions)) : null}{x.testData ? block('Test Data', s(x.testData)) : null}
            {block('Steps to Reproduce', stepsHtmlToText(s(b.steps)), 'bug-steps')}{block('Expected Result', s(b.expected_result))}{block('Actual Result', s(b.actual_result))}
            {b.description ? block('Impact / Catatan Tambahan', s(b.description)) : null}{b.attachments ? block('Attachment', links(b.attachments)) : null}
          </div>
          <div style={{ marginTop: 20 }}>
            <Tabs label="Riwayat" value={tab} onChange={setTab} tabs={[{ value: 'comment', label: 'Komentar' }, { value: 'activity', label: 'Aktivitas' }, { value: 'all', label: 'Semua' }]} />
            <ul className="bl-feed" data-testid="timeline">
              {feed.length === 0 ? <li>{tab === 'comment' ? 'Belum ada komentar.' : 'Belum ada aktivitas.'}</li> : null}
              {(tab === 'comment' ? feed : [...feed].reverse()).map((e) => (
                <li key={String(e.id)} data-kind={s(e.kind)}>
                  <Avatar name={userName(e.email)} />
                  <div><strong title={s(e.email)}>{userName(e.email) || 'Sistem'}</strong> <small>{when(e.at)}</small>
                    {e.kind === 'status' ? <div>Status <StatusPill master={master} code={e.from_status} /> → <StatusPill master={master} code={e.to_status} />{e.note ? <p className="bl-text">{s(e.note)}</p> : null}{e.attachment ? links(e.attachment) : null}</div>
                      : e.kind === 'assignment' ? <div>{e.assignee ? <>Assign ke <b title={s(e.assignee)}>{userName(e.assignee)}</b></> : 'Assign dilepas'}</div>
                        : <p className="bl-text">{s(e.text)}</p>}
                  </div>
                </li>
              ))}
            </ul>
            {tab !== 'activity' && canComment ? (
              <form className="bl-form" aria-label="Tambah komentar" onSubmit={(e) => { e.preventDefault(); const t = text; if (!t.trim()) return; setText(''); void run(() => addComment(app.ctx!, bugId, t)).then((ok) => { if (!ok) setText(t); }); }}>
                <textarea className="full" aria-label="Komentar" placeholder="Tulis komentar…" id="bugChatInput" value={text} onChange={(e) => setText(e.target.value)} />
                <footer><button type="submit">Kirim</button></footer>
              </form>
            ) : null}
          </div>
        </div>
        <aside className="bl-card">
          <dl className="bl-props">
            {prop('Status', <StatusPill master={master} code={b.status_code} />)}{prop('Severity', <LevelPill levels={levels} kind="severity" value={b.severity} />)}{prop('Priority', <LevelPill levels={levels} kind="priority" value={b.priority} />)}
            {prop('Due date', <><Due b={b} />{x.dueDateBy ? <small> oleh {userName(x.dueDateBy)}</small> : null}</>)}
            {prop('Module', s(b.module))}{prop('Assignee', userName(b.assignee))}{prop('Tester', userName(b.tester))}{prop('Dilaporkan', when(b.report_date))}
            {prop('Test case', tc?.[0] ? <Link href={`${hrefFor(ws === ALL_WS ? ALL_WS : ws, `testcases/${encodeURIComponent(s(tc[0].file_id))}`)}?tc=${encodeURIComponent(s(tc[0].id))}`}>{s(tc[0].code) || 'belum bernomor'}</Link> : '')}
            {prop('Environment', [b.environment, b.build_version].filter(Boolean).join(' · '))}{prop('Platform', [b.platform, x.os, b.browser, b.device].filter(Boolean).join(' · '))}
            {prop('Retest', retests ? `${retests}x` : 'Belum pernah')}
          </dl>
        </aside>
      </div>
      {editing ? <BugFormView ws={ws} fileId={fileId} bugId={bugId} tcId={null} master={master} levels={levels} existing={siblings ?? [b]} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); bump(); }} ask={ask} /> : null}
    </section>
  );
}
const Prop = ({ l, v }: { l: string; v: React.ReactNode }) => <><dt>{l}</dt><dd data-field={l}>{v || '-'}</dd></>;

