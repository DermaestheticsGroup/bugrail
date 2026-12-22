'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { hrefFor } from '@/lib/client/nav';
import {
  bulkTestcaseDelete, bulkTestcaseStatus, duplicateTestcase, executeTestcase, saveTestcase, type TcForm,
} from '@/lib/client/files-testcase';
import { TC_STATUSES, TC_TYPES, defaultTcUi, effectiveSelection, filterTestcases, paginate, tcCodeOf, uniqueValues } from '@/lib/client/testcase-model';
import type { Row } from '@/lib/db-types';
import { myMemory, translateFile } from '@/lib/client/ai-tools';
import { reviewTestcase } from '@/lib/client/review';
import { userName } from '@/lib/domain/notifications';
import { COURT_LABEL, RETURN_REASONS, STATE_LABEL, deriveReview, eventTime, type Decision, type ReviewState, type ReviewView, type TcEvent } from '@/lib/domain/review';
import { stepsHtmlToText, textToStepsHtml } from '@/lib/domain/steps';
import { useApp } from './app-provider';
import { Combo, FilterBar, SearchField, Select, TableScroll, tip } from './controls';
import { Empty, Loading, Modal, Pager, StatusBadge, TcStatus, choose, confirmDelete, confirmSheet, toast, type Tone } from './ds';
import { TcIo } from './file-io';
import { FileList, FileTabs } from './file-list';
import { useCan, useRun } from './hooks';
import TestforgePanel from './testforge-panel';
import { useLive } from './use-live';

const s = (v: unknown) => (typeof v === 'string' ? v : '');
const when = (iso: string) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '-');
const STATE_TONE: Record<ReviewState, Tone> = { not_run: 'neutral', awaiting_review: 'amber', returned: 'peach', resubmitted: 'indigo', approved: 'green', rejected: 'danger' };
const NONE = deriveReview([]);
const reasonLabel = (code: unknown) => RETURN_REASONS.find((x) => x.code === code)?.label ?? '';

export default function TestcaseScreen({ ws, fileId }: { ws: string; fileId: string | null }) {
  return fileId ? <FileView key={fileId} ws={ws} fileId={fileId} /> : <FileList ws={ws} area="testcases" />;
}

// Text with its URLs clickable.
const Linked = ({ children }: { children: string }) => <>{children.split(/(https?:\/\/[^\s<>"']+)/g).map((p, i) => (i % 2 ? <a key={i} href={p} target="_blank" rel="noopener noreferrer">{p}</a> : p))}</>;
const ReviewPill = ({ v }: { v: ReviewView }) => <StatusBadge tone={STATE_TONE[v.state]} title={v.lastReview ? `${userName(v.lastReview.email)} · ${when(eventTime(v.lastReview))}${v.lastReview.note ? ` · ${v.lastReview.note}` : ''}` : ''}>{STATE_LABEL[v.state]}</StatusBadge>;

type Mode = { kind: 'none' } | { kind: 'form' | 'run' | 'detail'; id: string | null } | { kind: 'review'; ids: string[] };

function FileView({ ws, fileId }: { ws: string; fileId: string }) {
  const app = useApp();
  const c = useCan();
  const wanted = useSearchParams().get('tc');
  const { n, bump, err, run } = useRun();
  const [ui, setUi] = useState(defaultTcUi);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<Mode>({ kind: 'none' });
  const [forge, setForge] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = useLive('SELECT id, name, workspace_id FROM files WHERE id = ? AND deleted_at IS NULL', [fileId], n);
  const all = useLive('SELECT * FROM testcases WHERE file_id = ? AND deleted_at IS NULL ORDER BY rowid', [fileId], n);
  const events = useLive('SELECT e.* FROM tc_events e JOIN testcases t ON t.id = e.testcase_id WHERE t.file_id = ?', [fileId], n) as unknown as TcEvent[] | null;
  const defs = useLive('SELECT label FROM custom_field_defs WHERE deleted_at IS NULL ORDER BY server_seq, rowid', [], n);
  const linkedBugs = useLive('SELECT test_case_id FROM bugs WHERE deleted_at IS NULL AND test_case_id IN (SELECT id FROM testcases WHERE file_id = ?)', [fileId], n);
  const byTc = useMemo(() => { const m = new Map<string, TcEvent[]>(); for (const e of events ?? []) { const l = m.get(e.testcase_id); if (l) l.push(e); else m.set(e.testcase_id, [e]); } return m; }, [events]);
  const reviews = useMemo(() => new Map([...byTc].map(([id, ev]) => [id, deriveReview(ev)])), [byTc]);
  const hasBug = useMemo(() => new Set((linkedBugs ?? []).map((b) => s(b.test_case_id))), [linkedBugs]);
  // Review can be switched off per workspace; its column, filter and actions go with it.
  const approval = app.config!.workspaces.find((w) => w.id === file?.[0]?.workspace_id)?.approval !== false;
  const rows = useMemo(() => filterTestcases(all ?? [], approval ? ui : { ...ui, review: '' }, reviews), [all, ui, reviews, approval]);
  const fields = (defs ?? []).map((d) => s(d.label));
  const pg = paginate(rows, ui.page, ui.pageSize);
  const sel = effectiveSelection(selected, rows);
  const set = (p: Partial<typeof ui>) => setUi((u) => ({ ...u, ...p, page: 'page' in p ? p.page! : 1 }));
  const close = () => setMode({ kind: 'none' });

  // A link with ?tc=<id> (from a bug or a notification) opens that test case once.
  const opened = useRef(false);
  useEffect(() => { if (wanted && all && !opened.current) { opened.current = true; if (all.some((r) => r.id === wanted)) setMode({ kind: 'detail', id: wanted }); } }, [wanted, all]);

  if (file && file.length === 0) return <Empty testid="file-gone">File ini sudah tidak ada. <Link href={hrefFor(ws, 'testcases')}>Kembali ke daftar file</Link></Empty>;
  if (!file || !all) return <Loading />;
  const ids = pg.items.map((r) => String(r.id));
  const canReview = approval && c.can('testcase_approve');
  const byId = (id: string | null) => all.find((r) => r.id === id);
  const remove = async (list: string[], what: string) => { if (await confirmDelete(what)) await run(async () => { await bulkTestcaseDelete(app.ctx!, list); setSelected(new Set()); }, `${what} dihapus.`); };
  const bugHref = (id: string) => `${hrefFor(ws, `bugs/${encodeURIComponent(fileId)}`)}?newFromTc=${encodeURIComponent(id)}`;
  const canBug = (r: Row) => (r.status === 'Failed' || r.status === 'Blocked') && c.can('bugreport_create');
  const sortTh = (key: string, label: string) => (
    <th aria-sort={ui.sortKey === key ? (ui.sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="sort" onClick={() => set({ sortKey: key, sortDir: ui.sortKey === key && ui.sortDir === 'asc' ? 'desc' : 'asc' })}>{label} {ui.sortKey === key ? (ui.sortDir === 'asc' ? '↑' : '↓') : ''}</button>
    </th>
  );
  const bulkStatus = (v: string) => run(async () => {
    const k = await bulkTestcaseStatus(app.ctx!, sel, v);
    setSelected(new Set());
    const noEvidence = v === 'Open' ? 0 : all.filter((r) => sel.includes(String(r.id)) && !s(r.evidence).trim()).length;
    toast(k || !noEvidence ? 'success' : 'error', `${k} test case diubah menjadi ${v}.${noEvidence ? ` ${noEvidence} dilewati karena belum punya evidence.` : ''}`);
  });
  const translate = () => run(async () => {
    if (!(await confirmSheet({ title: 'Terjemahkan file ini?', message: `Teks ${all.length} test case dikirim ke layanan MyMemory, diterjemahkan (ID/EN otomatis), lalu langsung disimpan.`, confirmLabel: 'Terjemahkan' }))) return;
    setBusy(true);
    try { await translateFile(app.ctx!, fileId, myMemory); } finally { setBusy(false); }
  });

  return (
    <section>
      <div className="bl-crumb">
        <Link href={hrefFor(ws, 'testcases')}>← Daftar file</Link> <strong>{s(file[0]?.name)}</strong>
        <FileTabs ws={ws} fileId={fileId} current="testcases" />
      </div>
      {err ? <p role="alert">{err}</p> : null}
      <div className="bl-toolbar">
        <TcIo fileId={fileId} fileName={s(file[0]?.name)} workspaceId={s(file[0]?.workspace_id) || null} rows={rows} events={events ?? []} fields={fields} onDone={bump} />
        <span className="push" />
        {c.can('testcase_update') ? <button type="button" disabled={busy || !app.sync.online || !all.length} {...tip(app.sync.online ? '' : 'Perlu koneksi')} onClick={() => void translate()}>{busy ? 'Menerjemahkan…' : 'Terjemahkan'}</button> : null}
        {c.can('testcase_create') ? <button type="button" disabled={!app.sync.online} {...tip(app.sync.online ? '' : 'Perlu koneksi')} onClick={() => setForge(true)}>Generate AI</button> : null}
        {c.can('testcase_create') ? <button type="button" className="primary" onClick={() => setMode({ kind: 'form', id: null })}>+ Test Case</button> : null}
      </div>
      <FilterBar>
        <SearchField aria-label="Cari test case" placeholder="Cari ID, scenario, hasil…" value={ui.search} onChange={(e) => set({ search: e.target.value })} />
        <Select aria-label="Filter module" value={ui.module} onChange={(e) => set({ module: e.target.value })}><option value="">Semua module</option>{uniqueValues(all, 'module').map((m) => <option key={m}>{m}</option>)}</Select>
        <Select aria-label="Filter type" value={ui.typeTest} onChange={(e) => set({ typeTest: e.target.value })}><option value="">Semua type</option>{TC_TYPES.map((m) => <option key={m}>{m}</option>)}</Select>
        <Select aria-label="Filter status" value={ui.status} onChange={(e) => set({ status: e.target.value })}><option value="">Semua status</option>{TC_STATUSES.map((m) => <option key={m}>{m}</option>)}</Select>
        {approval ? <Select aria-label="Filter approval" value={ui.review} onChange={(e) => set({ review: e.target.value })}><option value="">Semua approval</option>{(Object.keys(STATE_LABEL) as ReviewState[]).map((k) => <option key={k} value={k}>{STATE_LABEL[k]}</option>)}</Select> : null}
        <button type="button" onClick={() => setUi(defaultTcUi())}>Reset</button>
      </FilterBar>
      {sel.length > 0 ? (
        <div data-testid="bulk-bar">
          {sel.length} test case dipilih
          {c.can('testcase_update') ? <Select menu aria-label="Ubah status terpilih" value="" onChange={(e) => { if (e.target.value) void bulkStatus(e.target.value); }}><option value="">Ubah status…</option>{TC_STATUSES.map((m) => <option key={m}>{m}</option>)}</Select> : null}
          {canReview ? <button type="button" onClick={() => setMode({ kind: 'review', ids: sel })}>Approval</button> : null}
          {c.can('testcase_delete') ? <button type="button" className="danger" onClick={() => void remove(sel, `${sel.length} test case`)}>Hapus terpilih</button> : null}
          <button type="button" onClick={() => setSelected(new Set())}>Batal pilih</button>
        </div>
      ) : null}
      {rows.length === 0 ? <Empty testid="tc-empty">{all.length ? 'Data tidak ditemukan. Coba kata kunci atau filter lain.' : 'Belum ada test case di file ini.'}</Empty> : (
        <>
          <TableScroll><table data-testid="tc-table">
            <thead><tr>
              <th><input type="checkbox" aria-label="Pilih halaman ini" checked={ids.length > 0 && ids.every((i) => selected.has(i))} onChange={(e) => setSelected((cur) => { const nx = new Set(cur); ids.forEach((i) => (e.target.checked ? nx.add(i) : nx.delete(i))); return nx; })} /></th>
              {sortTh('id', 'ID')}{sortTh('module', 'Module')}{sortTh('scenario', 'Scenario')}{sortTh('typeTest', 'Type')}{sortTh('status', 'Status')}{approval ? <><th>Approval</th><th>Bola di</th></> : null}{sortTh('executionDate', 'Dijalankan')}<th><span hidden>Aksi</span></th>
            </tr></thead>
            <tbody>
              {pg.items.map((r) => {
                const id = String(r.id), v = reviews.get(id) ?? NONE;
                return (
                  <tr key={id}>
                    <td><input type="checkbox" aria-label={`Pilih ${tcCodeOf(r)}`} checked={selected.has(id)} onChange={(e) => setSelected((cur) => { const nx = new Set(cur); if (e.target.checked) nx.add(id); else nx.delete(id); return nx; })} /></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{r.code ? s(r.code) : 'menunggu nomor'}</td><td>{s(r.module)}</td><td className="clip">{s(r.scenario)}</td><td>{s(r.type_test) || '-'}</td><td><TcStatus status={s(r.status)} /></td>
                    {approval ? <><td data-testid="review-state"><ReviewPill v={v} /></td><td data-testid="court">{COURT_LABEL[v.court]}</td></> : null}
                    <td style={{ whiteSpace: 'nowrap' }}>{s(r.execution_date).slice(0, 10) || '-'}</td>
                    <td><div className="bl-row-actions">
                      <button type="button" onClick={() => setMode({ kind: 'detail', id })}>Lihat</button>
                      {c.can('testcase_update') ? <button type="button" onClick={() => setMode({ kind: 'run', id })}>Run</button> : null}
                      {canReview ? <button type="button" onClick={() => setMode({ kind: 'review', ids: [id] })}>Approval</button> : null}
                      {canBug(r) ? <Link className="btn" href={bugHref(id)}>{hasBug.has(id) ? 'Bug lagi' : 'Buat Bug'}</Link> : null}
                      {c.can('testcase_update') ? <button type="button" onClick={() => setMode({ kind: 'form', id })}>Edit</button> : null}
                      {c.can('testcase_create') ? <button type="button" onClick={() => void run(() => duplicateTestcase(app.ctx!, id), 'Test case diduplikat.')}>Duplikat</button> : null}
                      {c.can('testcase_delete') ? <button type="button" className="danger" onClick={() => void remove([id], `test case ${tcCodeOf(r)}`)}>Hapus</button> : null}
                    </div></td>
                  </tr>
                );
              })}
            </tbody>
          </table></TableScroll>
          <Pager page={pg.page} pages={pg.pages} info={`Menampilkan ${pg.items.length} dari ${rows.length} test case`} onPage={(page) => set({ page })} />
        </>
      )}

      {forge ? <TestforgePanel fileId={fileId} onClose={() => setForge(false)} onSaved={() => { setForge(false); bump(); }} /> : null}
      {mode.kind === 'form' ? <TcFormView key={mode.id ?? 'new'} row={byId(mode.id) ?? null} modules={uniqueValues(all, 'module')} customFields={fields} onCancel={close}
        onSave={async (f) => { await saveTestcase(app.ctx!, fileId, f, mode.id ?? undefined); toast('success', 'Test case disimpan.'); close(); bump(); }} /> : null}
      {mode.kind === 'run' && byId(mode.id) ? <RunView row={byId(mode.id)!} onCancel={close}
        onSave={async (r) => { await executeTestcase(app.ctx!, mode.id!, r); toast('success', `Hasil disimpan: ${r.status}.`); close(); bump(); }} /> : null}
      {mode.kind === 'review' ? <ReviewForm rows={all.filter((r) => mode.ids.includes(String(r.id)))} reviews={reviews} byTc={byTc} onCancel={close}
        onSave={async (d) => { const k = await reviewTestcase(app.ctx!, mode.ids, d); toast('success', `${k} test case diperbarui.`); close(); setSelected(new Set()); bump(); }} /> : null}
      {mode.kind === 'detail' && byId(mode.id) ? <DetailView row={byId(mode.id)!} approval={approval} view={reviews.get(mode.id!) ?? NONE} events={byTc.get(mode.id!) ?? []} fields={fields} bugHref={canBug(byId(mode.id)!) ? bugHref(mode.id!) : ''} onClose={close} /> : null}
    </section>
  );
}

// Saving inside a dialog: the error shows in the dialog and what was typed stays.
function useSubmit<T>(save: (v: T) => Promise<void>) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (v: T) => { if (busy) return; setErr(null); setBusy(true); try { await save(v); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return { busy, submit, alert: err ? <p role="alert">{err}</p> : null };
}

const readFields = (row: Row | null): Record<string, string> => { try { return JSON.parse(s(row?.custom_fields) || '{}'); } catch { return {}; } };

function TcFormView({ row, modules, customFields, onSave, onCancel }: { row: Row | null; modules: string[]; customFields: string[]; onSave: (f: TcForm) => Promise<void>; onCancel: () => void }) {
  // Steps are stored as list HTML; the form edits plain lines.
  const [f, setF] = useState<TcForm>(() => ({
    module: s(row?.module), role_user: s(row?.role_user), scenario: s(row?.scenario), test_case: s(row?.test_case), preconditions: s(row?.preconditions),
    steps: stepsHtmlToText(s(row?.steps)), test_data: s(row?.test_data), expected_result: s(row?.expected_result), type_test: s(row?.type_test) || 'Positive',
    custom_fields: readFields(row),
  }));
  const [initial] = useState(() => JSON.stringify(f));
  const ref = useRef<HTMLFormElement>(null);
  const { busy, submit, alert } = useSubmit(onSave);
  const requestClose = async () => {
    if (JSON.stringify(f) === initial) { onCancel(); return; }
    const a = await choose({ title: 'Simpan perubahan?', message: 'Isian test case belum disimpan.', confirmLabel: 'Simpan', extraLabel: 'Buang', cancelLabel: 'Lanjut edit' });
    if (a === 'extra') onCancel(); else if (a === 'confirm') ref.current?.requestSubmit();
  };
  const text = (k: keyof TcForm, label: string, area = false, required = false) => (
    <label className={area ? 'full' : undefined}>{label}{required ? ' *' : ''}{area || String(f[k] ?? '').includes('\n') /* an <input> would drop the line breaks on save */
      ? <textarea value={(f[k] as string) ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
      : <input value={(f[k] as string) ?? ''} required={required} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</label>
  );
  return (
    <Modal title={row ? `Edit test case ${tcCodeOf(row)}` : 'Test case baru'} wide kind="tc-form" onClose={() => void requestClose()}>
      <form ref={ref} className="bl-form" aria-label="Test case form" onSubmit={(e) => { e.preventDefault(); void submit({ ...f, steps: textToStepsHtml(f.steps ?? '') }); }}>
        {alert}
        <label>Module *<Combo aria-label="Module" options={modules} value={f.module} onChange={(e) => setF({ ...f, module: e.target.value })} required /></label>
        {text('role_user', 'Role User')}{text('scenario', 'Scenario', false, true)}
        <label>Type Test<Select value={f.type_test ?? ''} onChange={(e) => setF({ ...f, type_test: e.target.value })}>{TC_TYPES.map((t) => <option key={t}>{t}</option>)}</Select></label>
        {text('test_case', 'Test Case', true)}{text('preconditions', 'Pre Kondisi', true)}{text('steps', 'Test Step, satu langkah per baris', true)}{text('test_data', 'Test Data', true)}{text('expected_result', 'Expected Result', true)}
        {customFields.map((l) => <label key={l}>{l}<input value={f.custom_fields?.[l] ?? ''} onChange={(e) => setF({ ...f, custom_fields: { ...f.custom_fields, [l]: e.target.value } })} /></label>)}
        <footer><button type="button" onClick={() => void requestClose()}>Batal</button><button type="submit" disabled={busy}>Simpan</button></footer>
      </form>
    </Modal>
  );
}

function RunView({ row, onSave, onCancel }: { row: Row; onSave: (r: { status: string; actual_result: string; evidence: string }) => Promise<void>; onCancel: () => void }) {
  const [r, setR] = useState({ status: s(row.status) || 'Open', actual_result: s(row.actual_result), evidence: s(row.evidence) });
  const { busy, submit, alert } = useSubmit(onSave);
  const need = r.status !== 'Open';
  return (
    <Modal title={`Run ${tcCodeOf(row)}`} kind="run" wide onClose={onCancel}>
      <form className="bl-form" aria-label="Run test case" onSubmit={(e) => { e.preventDefault(); void submit(r); }}>
        {alert}
        <Facts row={row} />
        <label className="full">Actual Result<textarea value={r.actual_result} onChange={(e) => setR({ ...r, actual_result: e.target.value })} /></label>
        <label className="full">Evidence{need ? ' *' : ''}<textarea aria-label="Evidence" required={need} placeholder="Link bukti, satu per baris" value={r.evidence} onChange={(e) => setR({ ...r, evidence: e.target.value })} /></label>
        <label>Status<Select value={r.status} onChange={(e) => setR({ ...r, status: e.target.value })}>{TC_STATUSES.map((t) => <option key={t}>{t}</option>)}</Select></label>
        <footer><button type="button" onClick={onCancel}>Batal</button><button type="submit" disabled={busy}>Simpan hasil</button></footer>
      </form>
    </Modal>
  );
}

const Facts = ({ row }: { row: Row }) => (
  <dl className="bl-props full">
    <dt>Module</dt><dd>{s(row.module)}</dd><dt>Scenario</dt><dd>{s(row.scenario)}</dd>
    {row.test_case ? <><dt>Test Case</dt><dd className="bl-text">{s(row.test_case)}</dd></> : null}
    {row.preconditions ? <><dt>Pre Kondisi</dt><dd className="bl-text">{s(row.preconditions)}</dd></> : null}
    <dt>Test Step</dt><dd className="bl-text">{stepsHtmlToText(s(row.steps)) || '-'}</dd>
    {row.test_data ? <><dt>Test Data</dt><dd className="bl-text">{s(row.test_data)}</dd></> : null}
    <dt>Expected Result</dt><dd className="bl-text">{s(row.expected_result) || '-'}</dd>
  </dl>
);

const DECISION: Record<string, string> = { approved: 'Approved', returned: 'Dikembalikan ke vendor', rejected: 'Rejected' };
function History({ events }: { events: TcEvent[] }) {
  const list = events.slice().sort((a, b) => eventTime(b).localeCompare(eventTime(a)));
  if (!list.length) return <p><small>Belum ada riwayat.</small></p>;
  return (
    <ul className="bl-feed" data-testid="tc-history">{list.map((e) => (
      <li key={e.id}><div>
        {e.kind === 'run' ? <>Run <TcStatus status={s(e.status)} /></> : <b>{DECISION[s(e.decision)] ?? s(e.decision)}</b>} <small>{userName(e.email) || '-'} · {when(eventTime(e))}</small>
        {e.reason ? <div>{reasonLabel(e.reason)}</div> : null}{e.note ? <p className="bl-text"><Linked>{s(e.note)}</Linked></p> : null}{e.kind === 'run' && e.evidence ? <p className="bl-text"><Linked>{s(e.evidence)}</Linked></p> : null}
      </div></li>
    ))}</ul>
  );
}

// One form for approve, return to vendor and reject; a reason is required for the last two. One test case shows what is being judged.
function ReviewForm({ rows, reviews, byTc, onSave, onCancel }: { rows: Row[]; reviews: Map<string, ReviewView>; byTc: Map<string, TcEvent[]>; onSave: (d: { decision: Decision; reason?: string; note?: string }) => Promise<void>; onCancel: () => void }) {
  const [d, setD] = useState<{ decision: Decision; reason: string; note: string }>({ decision: 'approved', reason: '', note: '' });
  const { busy, submit, alert } = useSubmit(onSave);
  const one = rows.length === 1 ? rows[0] : null;
  const notRun = rows.filter((r) => { const run = reviews.get(String(r.id))?.lastRun; return !run || run.status === 'Open'; }).length;
  return (
    <Modal title={one ? `Approval ${tcCodeOf(one)}` : `Approval ${rows.length} test case`} kind="review" wide={!!one} onClose={onCancel}>
      <form className="bl-form" aria-label="Approval" onSubmit={(e) => { e.preventDefault(); void submit(d); }}>
        {alert}
        {one ? <>
          <Facts row={one} />
          <dl className="bl-props full"><dt>Status</dt><dd><TcStatus status={s(one.status)} /></dd><dt>Actual Result</dt><dd className="bl-text">{s(one.actual_result) || '-'}</dd><dt>Evidence</dt><dd className="bl-text">{one.evidence ? <Linked>{s(one.evidence)}</Linked> : '-'}</dd></dl>
          <details><summary>Riwayat</summary><History events={byTc.get(String(one.id)) ?? []} /></details>
        </> : null}
        {notRun ? <p className="full"><small>{one ? 'Test case ini belum dijalankan, jadi belum bisa di-approve.' : `${notRun} test case belum dijalankan, jadi belum bisa di-approve.`}</small></p> : null}
        <label>Keputusan<Select value={d.decision} onChange={(e) => setD({ ...d, decision: e.target.value as Decision })}>
          <option value="approved">Approve</option><option value="returned">Kembalikan ke vendor</option><option value="rejected">Reject</option>
        </Select></label>
        {d.decision !== 'approved' ? <label>Alasan *<Select required value={d.reason} onChange={(e) => setD({ ...d, reason: e.target.value })}>
          <option value="">Pilih alasan</option>{RETURN_REASONS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
        </Select></label> : null}
        <label className="full">Catatan{d.decision === 'rejected' ? ' *' : ''}<textarea required={d.decision === 'rejected'} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} /></label>
        <footer><button type="button" onClick={onCancel}>Batal</button><button type="submit" disabled={busy || (d.decision === 'approved' && notRun > 0)}>Simpan</button></footer>
      </form>
    </Modal>
  );
}

function DetailView({ row, approval, view, events, fields, bugHref, onClose }: { row: Row; approval: boolean; view: ReviewView; events: TcEvent[]; fields: string[]; bugHref: string; onClose: () => void }) {
  const custom = readFields(row);
  return (
    <Modal title={`${s(row.code) || 'Menunggu nomor'} · ${s(row.scenario)}`} kind="detail" wide onClose={onClose}>
      <div className="bl-detail">
        <div><Facts row={row} />
          <h3>Hasil</h3>
          <dl className="bl-props"><dt>Actual Result</dt><dd className="bl-text">{s(row.actual_result) || '-'}</dd><dt>Evidence</dt><dd className="bl-text">{row.evidence ? <Linked>{s(row.evidence)}</Linked> : '-'}</dd></dl>
        </div>
        <aside className="bl-card">
          <dl className="bl-props">
            <dt>Status</dt><dd><TcStatus status={s(row.status)} /></dd>
            {approval ? <><dt>Approval</dt><dd><ReviewPill v={view} /></dd><dt>Bola di</dt><dd>{COURT_LABEL[view.court]}</dd></> : null}
            <dt>Dijalankan</dt><dd>{s(row.execution_date).slice(0, 10) || '-'}{view.lastRun?.email ? <small> oleh {userName(view.lastRun.email)}</small> : null}</dd>
            <dt>Type</dt><dd>{s(row.type_test) || '-'}</dd><dt>Role User</dt><dd>{s(row.role_user) || '-'}</dd><dt>Dibuat</dt><dd>{userName(row.created_by) || '-'}</dd>
            {fields.map((l) => <FieldRow key={l} l={l} v={custom[l]} />)}
          </dl>
          {bugHref ? <p><Link className="btn primary" href={bugHref}>Buat Bug</Link></p> : null}
          <h3>{approval ? 'Riwayat run & approval' : 'Riwayat run'}</h3><History events={approval ? events : events.filter((e) => e.kind === 'run')} />
        </aside>
      </div>
    </Modal>
  );
}
const FieldRow = ({ l, v }: { l: string; v?: string }) => <><dt>{l}</dt><dd>{v || '-'}</dd></>;
