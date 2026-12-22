'use client';
// Dashboard, Summary and Activity Log. Charts are plain SVG/CSS: no chart dependency, nothing to load offline.
import { useMemo, useState } from 'react';
import { ALL_WS } from '@/lib/client/nav';
import {
  FILE_SCOPE_SQL, approvalBars, approvalCounts, bugCountsByFile, buildAnalysis, dashStats, defaultActivityUi, emptyRange, filterActivity, filterBugRange, filterTcs,
  formatDuration, moduleBars, toDomain, type Dom, type RangeFilter, type Rec,
} from '@/lib/client/analytics';
import { DEFAULT_ROLES } from '@/lib/domain/auth';
import type { Levels } from '@/lib/client/bug-model';
import { userName } from '@/lib/domain/notifications';
import { computeBugResolutionStats } from '@/lib/domain/status';
import { dailyStats, queueStats, sumDays, wibDay } from '@/lib/domain/metrics';
import { RETURN_REASONS, type TcEvent } from '@/lib/domain/review';
import { SLA_DAYS, slaStats } from '@/lib/domain/sla';
import { useApp } from './app-provider';
import { DateField, FilterBar, SearchField, Select, TableScroll, tip } from './controls';
import { Donut, Empty, Info, Loading, Modal, Pager, StackBars, StatCard } from './ds';
import { useApprovalOn, useCan, useLevels } from './hooks';
import { useLive } from './use-live';

export const scope = (ws: string) => (ws === ALL_WS ? { sql: 'file_id IN (SELECT id FROM files WHERE deleted_at IS NULL)', params: [] as string[] } : { sql: FILE_SCOPE_SQL, params: [ws, ws] });
export const filesSql = (ws: string) => `SELECT id, name, workspace_id, created_at FROM files WHERE deleted_at IS NULL AND ${ws === ALL_WS ? '1' : '(workspace_id = ? OR id IN (SELECT file_id FROM file_shares WHERE workspace_id = ? AND deleted_at IS NULL))'} ORDER BY rowid`;

export function useDomain(ws: string): (Dom & { levels: Levels; tcEvents: TcEvent[] }) | null {
  const s = scope(ws);
  const levels = useLevels();
  const files = useLive(filesSql(ws), s.params);
  const tcs = useLive(`SELECT * FROM testcases WHERE deleted_at IS NULL AND (${s.sql})`, s.params);
  const bugs = useLive(`SELECT * FROM bugs WHERE deleted_at IS NULL AND (${s.sql})`, s.params);
  const events = useLive(`SELECT * FROM bug_events WHERE kind IN ('status','assignment') AND bug_id IN (SELECT id FROM bugs WHERE deleted_at IS NULL AND (${s.sql}))`, s.params);
  const tcEvents = useLive(`SELECT * FROM tc_events WHERE testcase_id IN (SELECT id FROM testcases WHERE deleted_at IS NULL AND (${s.sql}))`, s.params);
  return useMemo(() => (files && tcs && bugs && events && tcEvents ? { ...toDomain(files, tcs, bugs, events, levels, tcEvents), levels, tcEvents: tcEvents as unknown as TcEvent[] } : null), [files, tcs, bugs, events, tcEvents, levels]);
}

export const TC_COLORS = { Open: '#8A93A6', Passed: '#1E9E6B', Blocked: '#D98A2B', Failed: '#D64550', Retest: '#7B5FCB' };
const APPROVAL = { approved: '#1E9E6B', rejected: '#D64550', pending: '#E0A526' };
const PROGRESS_INFO = 'Progress = jumlah test case Passed ÷ total test case. Status Open, Blocked, Failed dan Retest belum dihitung selesai.';

function Head({ title, info, sub }: { title: string; info?: string; sub?: string }) {
  return <div className="bl-section-head"><h2>{title}</h2>{sub ? <small>{sub}</small> : null}{info ? <Info>{info}</Info> : null}</div>;
}

function Filters({ f, setF, dom, withFile }: { f: RangeFilter; setF: (x: RangeFilter) => void; dom: Dom; withFile: boolean }) {
  const mods = [...new Set([...dom.tcs, ...dom.bugs].map((x) => x.module).filter(Boolean))].sort();
  const testers = [...new Set(dom.bugs.map((b) => b.tester).filter(Boolean))].sort();
  const set = (p: Partial<RangeFilter>) => setF({ ...f, ...p });
  return (
    <FilterBar>
      {withFile ? <Select aria-label="Filter file" value={f.fileId} onChange={(e) => set({ fileId: e.target.value })}><option value="">Semua file</option>{dom.files.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select> : null}
      <Select aria-label="Filter module" value={f.module} onChange={(e) => set({ module: e.target.value })}><option value="">Semua module</option>{mods.map((m) => <option key={m}>{m}</option>)}</Select>
      <Select aria-label="Filter tester" value={f.tester} onChange={(e) => set({ tester: e.target.value })}><option value="">Semua tester bug</option>{testers.map((m) => <option key={m} value={m}>{userName(m)}</option>)}</Select>
      {withFile ? <>
        <DateField aria-label="Dari tanggal" value={f.dateFrom} max={f.dateTo || undefined} onChange={(e) => set({ dateFrom: e.target.value })} />
        <DateField aria-label="Sampai tanggal" value={f.dateTo} min={f.dateFrom || undefined} onChange={(e) => set({ dateTo: e.target.value })} />
      </> : null}
      <button type="button" onClick={() => setF(emptyRange())}>Reset</button>
    </FilterBar>
  );
}

const rangeText = (f: RangeFilter) => (f.dateFrom || f.dateTo ? `${f.dateFrom || 'awal'} s/d ${f.dateTo || 'hari ini'}` : 'semua tanggal');

function Rollup({ tcs, allTcs, bugs, levels, approval, range }: { tcs: Rec[]; allTcs: Rec[]; bugs: Rec[]; levels: Levels; approval: boolean; range: RangeFilter }) {
  const s = dashStats(tcs, bugs, levels);
  const res = computeBugResolutionStats(bugs as never);
  const pct = (n: number) => (s.totalTC ? Math.round(n / s.totalTC * 1000) / 10 : 0);
  const passRate = s.totalTC ? Math.round(s.passed / s.totalTC * 100) : 0;
  const card = (testid: string, label: string, n: number, color: string) => <StatCard testid={testid} label={label} value={n} sub={`${pct(n)}% dari total test case`} pct={pct(n)} color={color} />;
  const bars = moduleBars(tcs);
  // Decisions have their own date, so the execution-date filter must not hide them first.
  const a = approvalCounts(allTcs, range.dateFrom, range.dateTo);
  const aBars = approvalBars(allTcs);
  const share = (n: number) => (a.ready ? Math.round(n / a.ready * 1000) / 10 : 0);
  return (
    <>
      <Head title="Test case" />
      <div className="bl-grid">
        <StatCard testid="c-module" label="Total Module" value={s.totalModule} />
        <StatCard testid="c-tc" label="Total Test Case" value={s.totalTC} />
        {card('c-open', 'Open', s.notrun, TC_COLORS.Open)}{card('c-passed', 'Passed', s.passed, TC_COLORS.Passed)}{card('c-blocked', 'Blocked', s.blocked, TC_COLORS.Blocked)}{card('c-failed', 'Failed', s.failed, TC_COLORS.Failed)}{card('c-retest', 'Retest', s.retest, TC_COLORS.Retest)}
      </div>
      <div className="bl-card" data-testid="overall">
        <div className="bl-section-head"><h3>Progress keseluruhan</h3><Info>{PROGRESS_INFO}</Info></div>
        <p><b>{passRate}%</b> ({s.passed} dari {s.totalTC} Passed)</p>
        <StackBars legend={[]} rows={[{ label: 'Semua status', parts: [{ label: 'Passed', value: s.passed, color: TC_COLORS.Passed }, { label: 'Failed', value: s.failed, color: TC_COLORS.Failed }, { label: 'Blocked', value: s.blocked, color: TC_COLORS.Blocked }, { label: 'Retest', value: s.retest, color: TC_COLORS.Retest }, { label: 'Open', value: s.notrun, color: TC_COLORS.Open }] }]} />
      </div>
      <div className="bl-card bl-block" data-testid="module-bars">
        <h3>Progress testing per module</h3>
        {bars.length ? <StackBars legend={[{ label: 'Passed', color: TC_COLORS.Passed }, { label: 'Failed', color: TC_COLORS.Failed }, { label: 'Open / Blocked / Retest', color: TC_COLORS.Open }]}
          rows={bars.map((b) => ({ label: b.module, parts: [{ label: 'Passed', value: b.passed, color: TC_COLORS.Passed }, { label: 'Failed', value: b.failed, color: TC_COLORS.Failed }, { label: 'Lainnya', value: b.other, color: TC_COLORS.Open }] }))} /> : <Empty>Belum ada data.</Empty>}
      </div>
      {approval ? (
        <div data-testid="approval-summary">
          <Head title="Approval" sub={rangeText(range)} info={`Dari ${a.ready} test case. Belum di-approval = Passed yang belum di-approve atau di-reject. Rentang tanggal memakai tanggal keputusan.`} />
          <div className="bl-grid">
            <StatCard testid="c-approved" label="Approved" value={a.approved} sub={`${share(a.approved)}%`} pct={share(a.approved)} color={APPROVAL.approved} />
            <StatCard testid="c-rejected" label="Rejected / dikembalikan" value={a.rejected} sub={`${share(a.rejected)}%`} pct={share(a.rejected)} color={APPROVAL.rejected} />
            <StatCard testid="c-pending" label="Belum di-approval" value={a.pending} sub={`${share(a.pending)}%`} pct={share(a.pending)} color={APPROVAL.pending} />
          </div>
          {aBars.length ? <div className="bl-card"><h3>Approval per module</h3><StackBars legend={[{ label: 'Approved', color: APPROVAL.approved }, { label: 'Rejected', color: APPROVAL.rejected }, { label: 'Belum', color: APPROVAL.pending }]}
            rows={aBars.map((m) => ({ label: m.module, parts: [{ label: 'Approved', value: m.approved, color: APPROVAL.approved }, { label: 'Rejected', value: m.rejected, color: APPROVAL.rejected }, { label: 'Belum', value: m.pending, color: APPROVAL.pending }] }))} /></div> : null}
        </div>
      ) : null}
      <Head title="Bug report" />
      <div className="bl-grid">
        <StatCard testid="c-bug" label="Total Bug" value={s.totalBug} />
        <StatCard testid="dev-time" label="Rata-rata pengerjaan developer" value={formatDuration(res.avgHours)} sub={`Open sampai Closed, dari ${res.resolvedCount} bug terukur`} />
      </div>
      <div className="bl-grid-2">
        <Donut testid="d-severity" title="Severity" unit="bug" {...s.severity} />
        <Donut testid="d-priority" title="Priority" unit="bug" {...s.priority} />
      </div>
    </>
  );
}

export function Dashboard({ ws }: { ws: string }) {
  const dom = useDomain(ws);
  const approval = useApprovalOn(ws);
  const [f, setF] = useState(emptyRange);
  if (!dom) return <Loading />;
  // Dashboard has no file or date filters in the legacy page: module and tester only.
  const tcs = filterTcs(dom.tcs, f);
  return (
    <section>
      <Filters f={f} setF={setF} dom={dom} withFile={false} />
      <Rollup tcs={tcs} allTcs={tcs} bugs={filterBugRange(dom.bugs, f)} levels={dom.levels} approval={approval} range={f} />
    </section>
  );
}

export function Summary({ ws }: { ws: string }) {
  const dom = useDomain(ws);
  const approval = useApprovalOn(ws);
  const [f, setF] = useState(emptyRange);
  const inScope = useMemo(() => (dom ? filterTcs(dom.tcs, { ...f, dateFrom: '', dateTo: '' }) : []), [dom, f]);
  if (!dom) return <Loading />;
  const tcs = filterTcs(dom.tcs, f), bugs = filterBugRange(dom.bugs, f);
  const a = buildAnalysis(tcs, bugs, computeBugResolutionStats(bugs as never));
  const perFile = bugCountsByFile(dom.bugs, dom.files, f), max = Math.max(1, ...perFile.map((r) => r.count));
  return (
    <section>
      <div className="bl-toolbar"><span className="push" /><button type="button" onClick={() => window.print()}>Print / simpan PDF</button></div>
      <Filters f={f} setF={setF} dom={dom} withFile />
      <Rollup tcs={tcs} allTcs={inScope} bugs={bugs} levels={dom.levels} approval={approval} range={f} />
      {perFile.length ? <div className="bl-card" data-testid="bug-per-file"><h3>Bug per file</h3>{perFile.map((r) => (
        <div className="bl-bar-row" key={r.name}><span className="bl-bar-label">{r.name}</span><span className="bl-bar"><span style={{ width: `${(r.count / max) * 100}%`, background: TC_COLORS.Failed }} /></span><span className="bl-bar-n">{r.count}</span></div>
      ))}</div> : null}
      {approval ? <ReviewThroughput events={dom.tcEvents} tcs={inScope} from={f.dateFrom} to={f.dateTo} /> : null}
      <div className="bl-grid-2">
        <div className="bl-card"><h3>Analisa</h3><ul data-testid="findings">{a.findings.map((x) => <li key={x}>{x}</li>)}</ul></div>
        <div className="bl-card"><h3>Rekomendasi</h3><ul data-testid="recommendations">{a.recommendations.map((x) => <li key={x}>{x}</li>)}</ul></div>
      </div>
    </section>
  );
}

/* Validation throughput from tc_events only (lib/domain/metrics.ts): per WIB day, distinct test cases submitted by the
   vendor and decided by internal QA, plus whose court every case is in now. Without a date range it shows the last 14 days. */
function ReviewThroughput({ events, tcs, from, to }: { events: TcEvent[]; tcs: Rec[]; from: string; to: string }) {
  const end = to || wibDay(new Date().toISOString());
  const start = from || new Date(Date.parse(`${end}T00:00:00Z`) - 13 * 864e5).toISOString().slice(0, 10);
  const { days, q, sla } = useMemo(() => {
    const tcIds = tcs.map((t) => String(t.id)), ids = new Set(tcIds);
    const ev = events.filter((e) => ids.has(e.testcase_id));
    const by = new Map<string, TcEvent[]>();
    for (const e of ev) { const l = by.get(e.testcase_id); if (l) l.push(e); else by.set(e.testcase_id, [e]); }
    return { days: dailyStats(ev, start, end), q: queueStats(tcIds, ev), sla: slaStats([...by.values()], new Date().toISOString()) };
  }, [events, tcs, start, end]);
  const t = sumDays(days), n = days.length || 1;
  return (
    <div data-testid="review-throughput">
      <Head title="Validasi QA" sub={`${start} s/d ${end}, WIB`} />
      <div className="bl-grid">
        <StatCard label="Bola di vendor" value={q.vendor} sub={`${sla.vendor.overdue} dari ${sla.vendor.open} lewat SLA ${SLA_DAYS.vendor} hari kerja`} />
        <StatCard label="Bola di Internal QA" value={q.internal} sub={`${sla.internal.overdue} dari ${sla.internal.open} lewat SLA ${SLA_DAYS.internal} hari kerja`} />
        <StatCard label="Selesai" value={q.done} sub={`dari ${q.total} test case`} />
        <StatCard testid="review-avg" label="Approved per hari" value={(t.approved / n).toFixed(1)} sub={`${(t.returned / n).toFixed(1)} dikembalikan, ${(t.submitted / n).toFixed(1)} dikirim`} />
      </div>
      {Object.keys(q.reasons).length ? <p>Alasan dikembalikan yang masih terbuka: {Object.entries(q.reasons).map(([k, v]) => `${RETURN_REASONS.find((r) => r.code === k)?.label ?? k} (${v})`).join(', ')}</p> : null}
      <details><summary>Rincian per hari</summary>
        <TableScroll><table data-testid="review-days">
          <thead><tr><th>Tanggal</th><th>Dikirim vendor</th><th>Approved</th><th>Dikembalikan</th><th>Rejected</th></tr></thead>
          <tbody>{days.map((d) => <tr key={d.day}><td>{d.day}{d.migrated ? ' *' : ''}</td><td className="num">{d.submitted}</td><td className="num">{d.approved}</td><td className="num">{d.returned}</td><td className="num">{d.rejected}</td></tr>)}</tbody>
        </table></TableScroll>
        {days.some((d) => d.migrated) ? <small>* sebagian data hari ini hasil migrasi dari sistem lama (perkiraan).</small> : null}
      </details>
    </div>
  );
}

const GROUPS = [['auth', 'Login/Logout'], ['testcase', 'Test Case'], ['bugreport', 'Bug Report'], ['file', 'File'], ['master', 'Master Data'], ['usermanagement', 'User Management'], ['other', 'Lainnya']];
const readEvidence = (v: unknown): { from?: string; to?: string } | null => { try { return v ? JSON.parse(String(v)) : null; } catch { return null; } };
const Links = ({ text }: { text?: string }) => <>{text ? text.split('\n').map((l) => <div key={l}>{/^https?:\/\//i.test(l) ? <a href={l} target="_blank" rel="noopener noreferrer">{l}</a> : l}</div>) : '-'}</>;

export function Activity() {
  const app = useApp();
  const c = useCan();
  const [ui, setUi] = useState(defaultActivityUi);
  const [open, setOpen] = useState<string | null>(null);
  const rows = useLive('SELECT * FROM activity_log ORDER BY ts DESC');
  if (!c.can('activitylog')) return <Empty testid="no-access">Anda tidak punya akses ke halaman ini.</Empty>;
  if (!rows) return <Loading />;
  const { workspaces, roles } = app.config!;
  const wsName = (id: unknown) => (!id ? 'Semua / Shared' : workspaces.find((w) => w.id === id)?.name ?? 'workspace dihapus');
  const roleName = (v: unknown) => (v === 'admin' ? 'Admin' : [...roles, ...DEFAULT_ROLES].find((r) => r.value === v)?.label ?? String(v || '-'));
  const list = filterActivity(rows, ui, wsName);
  const pages = Math.max(1, Math.ceil(list.length / ui.pageSize)), page = Math.min(ui.page, pages);
  const shown = list.slice((page - 1) * ui.pageSize, page * ui.pageSize);
  const users = [...new Set(rows.map((e) => String(e.actor_email ?? '')).filter(Boolean))].sort();
  const set = (p: Partial<typeof ui>) => setUi((u) => ({ ...u, ...p, page: 'page' in p ? p.page! : 1 }));
  const at = (v: unknown) => new Date(String(v)).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  const detail = open ? rows.find((e) => e.id === open) : null, evidence = readEvidence(detail?.evidence);
  return (
    <section>
      <FilterBar>
        <SearchField aria-label="Cari aktivitas" placeholder="Cari aktivitas…" value={ui.search} onChange={(e) => set({ search: e.target.value })} />
        <Select aria-label="Filter user" value={ui.user} onChange={(e) => set({ user: e.target.value })}><option value="">Semua user</option>{users.map((u) => <option key={u} value={u}>{userName(u)}</option>)}</Select>
        <Select aria-label="Filter aksi" value={ui.group} onChange={(e) => set({ group: e.target.value })}><option value="">Semua aksi</option>{GROUPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
      </FilterBar>
      {list.length === 0 ? <Empty testid="activity-empty">Belum ada aktivitas.</Empty> : (
        <>
          <TableScroll><table data-testid="activity-table">
            <thead><tr><th>Waktu</th><th>User</th><th>Role</th><th>Workspace</th><th>Keterangan</th></tr></thead>
            <tbody>{shown.map((e) => (
              <tr key={String(e.id)} tabIndex={0} onClick={() => setOpen(String(e.id))} onKeyDown={(k) => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); setOpen(String(e.id)); } }} style={{ cursor: 'pointer' }}>
                <td style={{ whiteSpace: 'nowrap' }}>{at(e.ts)}</td><td {...tip(String(e.actor_email ?? ''))}>{userName(e.actor_email) || '-'}</td><td>{roleName(e.actor_role)}</td><td>{wsName(e.workspace_id)}</td><td className="clip">{String(e.label)}</td>
              </tr>
            ))}</tbody>
          </table></TableScroll>
          <Pager page={page} pages={pages} info={`Menampilkan ${shown.length} dari ${list.length} aktivitas`} onPage={(p) => set({ page: p })} />
        </>
      )}
      {detail ? (
        <Modal title="Detail aktivitas" kind="detail" onClose={() => setOpen(null)}>
          <dl className="bl-props">
            <dt>Keterangan</dt><dd className="bl-text">{String(detail.label)}</dd><dt>User</dt><dd>{String(detail.actor_email || '-')}</dd><dt>Role</dt><dd>{roleName(detail.actor_role)}</dd>
            <dt>Workspace</dt><dd>{wsName(detail.workspace_id)}</dd><dt>Waktu</dt><dd>{at(detail.ts)}</dd>
            {evidence ? <><dt>Evidence lama</dt><dd><Links text={evidence.from} /></dd><dt>Evidence baru</dt><dd><Links text={evidence.to} /></dd></> : null}
          </dl>
        </Modal>
      ) : null}
    </section>
  );
}
