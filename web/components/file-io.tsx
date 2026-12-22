'use client';
/* Import, template and export for one file, opened from the Test Case and Bug Report pages. Every import shows what it will do
   before it writes, and what it did afterwards. SheetJS is loaded on first use, so opening a list does not pay for it. */
import { useRef, useState } from 'react';
import type { BugImportPlan } from '@/lib/client/bug-import';
import { statusName, type Levels } from '@/lib/client/bug-model';
import type { ImportPlan, ParsedImport } from '@/lib/client/io';
import { logActivity } from '@/lib/client/repo';
import type { StatusDef } from '@/lib/domain/status';
import type { TcEvent } from '@/lib/domain/review';
import type { Row } from '@/lib/db-types';
import { useApp } from './app-provider';
import { Modal, StatCard, toast } from './ds';
import { useCan } from './hooks';

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export function download(data: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const io = () => import('@/lib/client/io');
const bugIo = () => import('@/lib/client/bug-import');

export function useWsName() {
  const { workspaces } = useApp().config!;
  return (id: unknown) => workspaces.find((w) => w.id === id)?.name ?? '';
}

function useBusy() {
  const [busy, setBusy] = useState(false);
  const guard = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { toast('error', (e as Error).message); } finally { setBusy(false); } };
  return { busy, guard };
}

interface Review { title: string; counts: { label: string; value: number }[]; notes: string[]; save?: () => Promise<Review> }
// One dialog for both steps: the preview (with Simpan) and the result (without).
function ImportDialog({ review, onClose, onNext }: { review: Review; onClose: () => void; onNext: (r: Review) => void }) {
  const { busy, guard } = useBusy();
  return (
    <Modal title={review.title} kind="import" onClose={onClose}>
      <div className="bl-grid" data-testid="import-review">{review.counts.map((c) => <StatCard key={c.label} label={c.label} value={c.value} />)}</div>
      {review.notes.length ? <ul>{review.notes.slice(0, 12).map((n) => <li key={n}>{n}</li>)}{review.notes.length > 12 ? <li>dan {review.notes.length - 12} catatan lainnya</li> : null}</ul> : null}
      <div className="bl-form"><footer>
        <button type="button" onClick={onClose}>{review.save ? 'Batal' : 'Tutup'}</button>
        {review.save ? <button type="button" className="primary" disabled={busy} onClick={() => void guard(async () => onNext(await review.save!()))}>{busy ? 'Menyimpan…' : 'Simpan'}</button> : null}
      </footer></div>
    </Modal>
  );
}

function FilePicker({ label, busy, onFile }: { label: string; busy: boolean; onFile: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" hidden accept=".xlsx,.xls,.csv" aria-label={label} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
      <button type="button" disabled={busy} onClick={() => ref.current?.click()}>Import</button>
    </>
  );
}

const tcReview = (title: string, p: ImportPlan): Review => ({
  title, notes: [...p.conflicts, ...p.warnings],
  counts: [{ label: 'Baru', value: p.add.length }, { label: 'Diperbarui', value: p.update.length }, { label: 'Sama', value: p.same }, ...(p.conflicts.length ? [{ label: 'Konflik', value: p.conflicts.length }] : [])],
});

export function TcIo({ fileId, fileName, workspaceId, rows, events, fields, onDone }: { fileId: string; fileName: string; workspaceId: string | null; rows: Row[]; events: TcEvent[]; fields: string[]; onDone: () => void }) {
  const app = useApp();
  const c = useCan();
  const wsName = useWsName();
  const { busy, guard } = useBusy();
  const [review, setReview] = useState<Review | null>(null);

  const pick = (file: File) => guard(async () => {
    const m = await io();
    const parsed: ParsedImport = m.parseImport(await file.arrayBuffer());
    if (parsed.errors.length) { setReview({ title: 'Import dibatalkan', counts: [{ label: 'Baris bermasalah', value: parsed.errors.length }], notes: parsed.errors }); return; }
    if (!parsed.rows.length) throw new Error('Tidak ada test case di file.');
    const plan = m.planImport(parsed.rows, (await app.db!.all('SELECT * FROM testcases WHERE file_id = ? AND deleted_at IS NULL', fileId)) as Row[]);
    if (plan.conflicts.length) { setReview(tcReview('Import dibatalkan: ada konflik', plan)); return; }
    setReview({ ...tcReview('Pratinjau import Test Case', plan), save: plan.add.length + plan.update.length ? async () => { await m.importTestcases(app.ctx!, fileId, parsed, plan); onDone(); return tcReview('Import selesai', plan); } : undefined });
  });
  const exportAs = (kind: 'xlsx' | 'csv') => guard(async () => {
    const m = await io();
    const out = m.tcExportRows(rows, fields, events), cols = m.tcExportColumns(fields), name = m.exportFileName(wsName(workspaceId), fileName, 'TestCase', kind);
    if (kind === 'xlsx') download(m.workbookBytes(m.tcWorkbook(out, cols)), name, XLSX_TYPE); else download(m.arrayToCSV(out, cols), name, 'text/csv');
    await logActivity(app.ctx!, workspaceId, 'testcase_export', `${out.length} test case di-export ke ${kind === 'xlsx' ? 'Excel' : 'CSV'}`);
    toast('success', `${out.length} test case di-export.`);
  });
  const canImport = !!fileId && c.can('testcase_create') && c.can('testcase_import'); // no file chosen: export only
  return (
    <>
      {canImport ? <><button type="button" disabled={busy} onClick={() => void guard(async () => { const m = await io(); download(m.workbookBytes(m.templateWorkbook()), 'Template_Import_TestCase.xlsx', XLSX_TYPE); })}>Template</button><FilePicker label="File import test case" busy={busy} onFile={(f) => void pick(f)} /></> : null}
      {c.can('testcase_export') ? <><button type="button" disabled={busy || !rows.length} onClick={() => void exportAs('xlsx')}>Excel</button><button type="button" disabled={busy || !rows.length} onClick={() => void exportAs('csv')}>CSV</button></> : null}
      {review ? <ImportDialog key={review.title} review={review} onClose={() => setReview(null)} onNext={setReview} /> : null}
    </>
  );
}

const bugReview = (title: string, p: BugImportPlan): Review => ({ title, notes: p.errors, counts: [{ label: 'Ditambahkan', value: p.add.length }, { label: 'Data sama (di-skip)', value: p.same }, { label: 'Gagal', value: p.failed }] });

export function BugIo({ fileId, fileName, workspaceId, rows, master, levels, onDone }: { fileId: string; fileName: string; workspaceId: string | null; rows: Row[]; master: StatusDef[]; levels: Levels; onDone: () => void }) {
  const app = useApp();
  const c = useCan();
  const wsName = useWsName();
  const { busy, guard } = useBusy();
  const [review, setReview] = useState<Review | null>(null);
  const { me, rolePermissions, users } = app.config!;

  const pick = (file: File) => guard(async () => {
    const m = await bugIo();
    const parsed = m.parseBugSheets(await file.arrayBuffer());
    if (!parsed.length) throw new Error('Tidak ada baris bug di file.');
    const db = app.db!;
    const [tcs, bugs] = await Promise.all([
      db.all('SELECT t.*, f.workspace_id AS ws FROM testcases t JOIN files f ON f.id = t.file_id WHERE t.deleted_at IS NULL AND f.workspace_id IS ? ORDER BY t.rowid', workspaceId),
      db.all('SELECT id, file_id, test_case_id, module, title FROM bugs WHERE deleted_at IS NULL'),
    ]);
    const plan = m.planBugImport(parsed, { fileId, workspaceId, email: me.email, role: me.role, perms: rolePermissions, tcs: tcs as Row[], bugs: bugs as Row[], statuses: master, levels, users: users.map((u) => u.email) });
    setReview({ ...bugReview('Pratinjau import Bug Report', plan), save: plan.add.length ? async () => { await m.importBugs(app.ctx!, workspaceId, plan); onDone(); return bugReview('Import selesai', plan); } : undefined });
  });
  const template = () => guard(async () => {
    const [m, x] = await Promise.all([bugIo(), io()]);
    const [tcs, bugs] = await Promise.all([app.db!.all('SELECT * FROM testcases WHERE file_id = ? AND deleted_at IS NULL ORDER BY rowid', fileId), app.db!.all('SELECT test_case_id FROM bugs WHERE deleted_at IS NULL')]);
    const t = m.bugTemplate(tcs as Row[], bugs as Row[], levels, c.can('bugreport_priority'));
    download(x.workbookBytes(t.wb), 'Template_Import_BugReport.xlsx', XLSX_TYPE);
    toast('success', t.fromTestcases ? `Template berisi ${t.fromTestcases} test case Failed/Blocked. Cukup isi Bug Title.` : 'Template import Bug Report diunduh.');
  });
  const exportAs = (kind: 'xlsx' | 'csv') => guard(async () => {
    const m = await io();
    const tcs = await app.db!.all('SELECT id, code FROM testcases WHERE id IN (SELECT test_case_id FROM bugs)');
    const code = new Map(tcs.map((t) => [t.id, String(t.code ?? '')]));
    const out = m.bugExportRows(rows, (id) => code.get(id) ?? '', (s) => statusName(master, s)), name = m.exportFileName(wsName(workspaceId), fileName, 'BugReport', kind);
    if (kind === 'xlsx') download(m.workbookBytes(m.bugWorkbook(out)), name, XLSX_TYPE); else download(m.arrayToCSV(out, m.BUG_COLUMNS), name, 'text/csv');
    await logActivity(app.ctx!, workspaceId, 'bugreport_export', `${out.length} bug di-export ke ${kind === 'xlsx' ? 'Excel' : 'CSV'}`);
    toast('success', `${out.length} bug di-export.`);
  });
  const canImport = !!fileId && c.can('bugreport_create') && c.can('bugreport_import');
  return (
    <>
      {canImport ? <><button type="button" disabled={busy} onClick={() => void template()}>Template</button><FilePicker label="File import bug report" busy={busy} onFile={(f) => void pick(f)} /></> : null}
      {c.can('bugreport_export') ? <><button type="button" disabled={busy || !rows.length} onClick={() => void exportAs('xlsx')}>Excel</button><button type="button" disabled={busy || !rows.length} onClick={() => void exportAs('csv')}>CSV</button></> : null}
      {review ? <ImportDialog key={review.title} review={review} onClose={() => setReview(null)} onNext={setReview} /> : null}
    </>
  );
}
