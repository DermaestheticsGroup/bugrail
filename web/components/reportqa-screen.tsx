'use client';
// Report QA: what one person (or everyone) did in a date range, read from the activity log. Opens on "me, today".
import { useMemo, useState } from 'react';
import { ALL_WS } from '@/lib/client/nav';
import { wibToday } from '@/lib/domain/metrics';
import { userName } from '@/lib/domain/notifications';
import { KIND_LABEL, buildQa, plainText, summaryLines, tableData, work, type QaTable } from '@/lib/domain/reportqa';
import { filesSql, scope } from './analytics-screens';
import { useApp } from './app-provider';
import { DateField, FilterBar, Select, TableScroll, tip } from './controls';
import { Empty, Loading, StatCard, toast } from './ds';
import { useWsName } from './file-io';
import { useCan } from './hooks';
import { useLive } from './use-live';

const s = (v: unknown) => (typeof v === 'string' ? v : '');

function Table({ t, testid }: { t: QaTable; testid: string }) {
  return (
    <TableScroll><table data-testid={testid}>
      <thead><tr>{t.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{t.body.map((r) => <tr key={String(r[0])}>{r.map((c, i) => <td key={i} className={i ? 'num' : ''}>{c}</td>)}</tr>)}</tbody>
      <tfoot><tr>{t.foot.map((c, i) => <th key={i} className={i ? 'num' : ''}>{c}</th>)}</tr></tfoot>
    </table></TableScroll>
  );
}

export default function ReportQa({ ws }: { ws: string }) {
  const app = useApp();
  const c = useCan();
  const wsName = useWsName();
  const today = wibToday();
  const [f, setF] = useState({ fileId: '', user: c.me.email, dateFrom: today, dateTo: today });
  const sc = scope(ws);
  const files = useLive(filesSql(ws), sc.params);
  const log = useLive(`SELECT ts, actor_email, label, workspace_id FROM activity_log WHERE ${ws === ALL_WS ? '1' : 'workspace_id = ?'} ORDER BY ts`, ws === ALL_WS ? [] : [ws]);
  const wsId = '(SELECT f.workspace_id FROM files f WHERE f.id = file_id) AS workspaceId';
  const tcs = useLive(`SELECT id, ${wsId}, code, scenario AS title, module, file_id AS fileId, status FROM testcases WHERE deleted_at IS NULL AND (${sc.sql})`, sc.params);
  const bugs = useLive(`SELECT id, ${wsId}, code, title, module, file_id AS fileId FROM bugs WHERE deleted_at IS NULL AND (${sc.sql})`, sc.params);
  const r = useMemo(() => (log && tcs && bugs ? buildQa(log, tcs as never, bugs as never, f) : null), [log, tcs, bugs, f]);
  if (!c.can('reportqa')) return <Empty testid="no-access">Anda tidak punya akses ke halaman ini.</Empty>;
  if (!r || !files || !log) return <Loading />;

  const { total: t } = r;
  const users = [...new Set([c.me.email, ...log.map((e) => s(e.actor_email)).filter(Boolean)])].sort();
  const who = f.user ? userName(f.user) : 'Semua QA';
  const fileName = s(files.find((x) => x.id === f.fileId)?.name);
  const range = f.dateFrom === f.dateTo && f.dateFrom ? f.dateFrom : `${f.dateFrom || 'awal'} s/d ${f.dateTo || 'hari ini'}`;
  const label = `${range}${fileName ? `, file ${fileName}` : ''}`;
  const rows = r.rows.slice().reverse();
  const at = (v: string) => new Date(v).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  const users2 = tableData('QA', r.users.map(([e, m]) => [userName(e), m])), modules = tableData('Module', r.modules);

  const copy = async () => { try { await navigator.clipboard.writeText(plainText(r, who, label, !f.user)); toast('success', 'Rangkuman disalin.'); } catch { toast('error', 'Gagal menyalin teks.'); } };
  const excel = async () => {
    try {
      const [io, { XLSX_TYPE, download }] = await Promise.all([import('@/lib/client/io'), import('./file-io')]);
      const sheet = (name: string, tb: QaTable) => ({ name, cols: tb.head.map((h, i) => ({ key: String(i), label: h })), rows: [...tb.body, tb.foot].map((x) => Object.fromEntries(x.map((v, i) => [String(i), v]))) });
      const wb = io.sheetsWorkbook([
        { name: 'Rangkuman', cols: [{ key: 'v', label: `Report QA ${who}, ${label}` }], rows: summaryLines(r).map((v) => ({ v })) },
        sheet('Per Module', modules), sheet('Per QA', users2),
        { name: 'Rincian', cols: [{ key: 'at', label: 'Waktu' }, { key: 'user', label: 'User' }, { key: 'kind', label: 'Jenis' }, { key: 'module', label: 'Module' }, { key: 'label', label: 'Detail' }], rows: rows.map((x) => ({ ...x, at: at(x.at), kind: KIND_LABEL[x.kind] })) },
      ]);
      download(io.workbookBytes(wb), io.exportFileName(ws === ALL_WS ? 'Semua Workspace' : wsName(ws), fileName, `ReportQA-${who.replace(/\s+/g, '')}`, 'xlsx'), XLSX_TYPE);
    } catch (e) { toast('error', (e as Error).message); }
  };
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  return (
    <section>
      <div className="bl-toolbar"><span className="push" /><button type="button" onClick={() => void copy()}>Salin rangkuman</button><button type="button" onClick={() => void excel()}>Export Excel</button><button type="button" onClick={() => window.print()}>Print / simpan PDF</button></div>
      <FilterBar>
        <Select aria-label="Filter file" value={f.fileId} onChange={(e) => set({ fileId: e.target.value })}><option value="">Semua file</option>{files.map((x) => <option key={String(x.id)} value={String(x.id)}>{s(x.name)}</option>)}</Select>
        <Select aria-label="Filter user" value={f.user} onChange={(e) => set({ user: e.target.value })}><option value="">Semua user</option>{users.map((u) => <option key={u} value={u}>{userName(u)}</option>)}</Select>
        <DateField aria-label="Dari tanggal" value={f.dateFrom} max={f.dateTo || undefined} onChange={(e) => set({ dateFrom: e.target.value })} />
        <DateField aria-label="Sampai tanggal" value={f.dateTo} min={f.dateFrom || undefined} onChange={(e) => set({ dateTo: e.target.value })} />
      </FilterBar>
      <div className="bl-card"><h2>Rangkuman {who}</h2><p><small>{label}</small></p><ul data-testid="qa-lines">{summaryLines(r).map((l) => <li key={l}>{l}</li>)}</ul></div>
      <div className="bl-grid">
        <StatCard testid="q-total" label="Total aktivitas" value={work(t)} />
        <StatCard label="Test case dibuat" value={t.create} /><StatCard label="Test case diedit" value={t.edit} sub="sekali per test case" />
        <StatCard testid="q-run" label="Test case dijalankan" value={t.run} sub={t.run ? `${Math.round((t.passed / t.run) * 100)}% Passed` : undefined} />
        <StatCard label="Approved" value={t.approve} /><StatCard label="Rejected / dikembalikan" value={t.reject} />
        <StatCard label="Bug dibuat" value={t.bug} /><StatCard label="Update status bug" value={t.bugStatus} />
      </div>
      {!f.user && r.users.length > 1 ? <><h2>Per QA</h2><Table t={users2} testid="qa-users" /></> : null}
      {r.modules.length ? <><h2>Per module</h2><Table t={modules} testid="qa-modules" /></> : null}
      {rows.length ? <details><summary>Rincian aktivitas ({rows.length})</summary>
        <TableScroll><table data-testid="qa-rows"><thead><tr><th>Waktu</th><th>User</th><th>Jenis</th><th>Module</th><th>Detail</th></tr></thead>
          <tbody>{rows.map((x, i) => <tr key={i}><td style={{ whiteSpace: 'nowrap' }}>{at(x.at)}</td><td>{userName(x.user)}</td><td>{KIND_LABEL[x.kind]}</td><td>{x.module}</td><td className="clip" {...tip(x.label)}>{x.label}</td></tr>)}</tbody></table></TableScroll>
      </details> : null}
      <p><small>Sumber: Activity Log{app.sync.online ? '' : ' (data terakhir di perangkat ini)'}. Test case yang di-run atau diedit berkali-kali dihitung sekali.{f.fileId ? ' Dengan filter file, aksi bulk dan import tidak ikut terhitung.' : ''}</small></p>
    </section>
  );
}
