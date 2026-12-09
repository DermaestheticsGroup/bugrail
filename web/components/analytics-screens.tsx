'use client';
// Dashboard, Summary, Report and Activity Log. Charts are plain SVG/CSS bars: no chart dependency, nothing to load offline.
import { useMemo, useState } from 'react';
import { ALL_WS } from '@/lib/client/nav';
import {
  FILE_SCOPE_SQL, actionGroupOf, bugCountsByFile, buildAnalysis, dashStats, defaultActivityUi, emptyRange, filterActivity, filterBugRange, filterTcs,
  formatDuration, moduleBars, toDomain, type Dom, type RangeFilter, type Rec,
} from '@/lib/client/analytics';
import { can } from '@/lib/domain/auth';
import { computeBugResolutionStats } from '@/lib/domain/status';
import { ReportCalc } from '@/lib/domain/report';
import { dailyStats, queueStats, sumDays, wibDay } from '@/lib/domain/metrics';
import { RETURN_REASONS, type TcEvent } from '@/lib/domain/review';
import { SLA_DAYS, slaStats } from '@/lib/domain/sla';
import { coverageGaps, key as scopeKey, parseAreas, type ScopeItem } from '@/lib/domain/scope';
import { newId, upsertRow } from '@/lib/client/repo';
import { useApp } from './app-provider';
import { useLive } from './use-live';

const scope = (ws: string) => (ws === ALL_WS ? { sql: 'file_id IN (SELECT id FROM files WHERE deleted_at IS NULL)', params: [] as string[] } : { sql: FILE_SCOPE_SQL, params: [ws, ws] });

function useDomain(ws: string): Dom | null {
  const s = scope(ws);
  const files = useLive(`SELECT id, name, created_at FROM files WHERE deleted_at IS NULL AND ${ws === ALL_WS ? '1' : '(workspace_id = ? OR id IN (SELECT file_id FROM file_shares WHERE workspace_id = ? AND deleted_at IS NULL))'} ORDER BY rowid`, s.params);
  const tcs = useLive(`SELECT * FROM testcases WHERE deleted_at IS NULL AND (${s.sql})`, s.params);
  const bugs = useLive(`SELECT * FROM bugs WHERE deleted_at IS NULL AND (${s.sql})`, s.params);
  const events = useLive(`SELECT * FROM bug_events WHERE kind IN ('status','assignment') AND bug_id IN (SELECT id FROM bugs WHERE deleted_at IS NULL AND (${s.sql}))`, s.params);
  return useMemo(() => (files && tcs && bugs && events ? toDomain(files, tcs, bugs, events) : null), [files, tcs, bugs, events]);
}

const COLORS = { passed: '#1E9E6B', failed: '#D64550', other: '#8A93A6', crit: '#B0203A', high: '#D64550', med: '#D98A2B', low: '#4E88C7' };

function Card({ label, value, sub, pct, testid }: { label: string; value: React.ReactNode; sub: string; pct: number; testid: string }) {
  return (
    <div data-testid={testid}>
      <strong>{label}</strong> <span data-testid={`${testid}-value`}>{value}</span> <small>{sub}</small>
      <div style={{ background: 'var(--rw-surface2)', borderRadius: 2, height: 4 }}><div style={{ width: `${Math.min(pct, 100)}%`, background: 'var(--rw-accent)', height: 4, borderRadius: 2 }} /></div>
    </div>
  );
}

function Bars({ rows, color }: { rows: { label: string; value: number }[]; color: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return <div>{rows.map((r) => <div key={r.label}><span>{r.label}</span> <span style={{ display: 'inline-block', width: `${Math.round(r.value / max * 100)}%`, minWidth: 2, height: 8, borderRadius: 4, background: color }} /> {r.value}</div>)}</div>;
}

function Donut({ title, labels, counts, colors, testid }: { title: string; labels: string[]; counts: number[]; colors: string[]; testid: string }) {
  const total = counts.reduce((a, b) => a + b, 0);
  const R = 40, C = 2 * Math.PI * R;
  let off = 0;
  return (
    <div data-testid={testid}>
      <h4>{title}</h4>
      <svg width="110" height="110" viewBox="0 0 110 110" role="img" aria-label={title}>
        <circle cx="55" cy="55" r={R} fill="none" stroke="var(--rw-surface2)" strokeWidth="14" />
        {total ? counts.map((n, i) => { const len = n / total * C; const el = <circle key={labels[i]} cx="55" cy="55" r={R} fill="none" stroke={colors[i]} strokeWidth="14" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-off} transform="rotate(-90 55 55)" />; off += len; return el; }) : null}
        <text x="55" y="60" textAnchor="middle" fill="currentColor" fontWeight="600" fontSize="16">{total}</text>
      </svg>
      <ul>{labels.map((l, i) => <li key={l}><span style={{ color: colors[i] }}>●</span> {l}: {counts[i]} ({total ? Math.round(counts[i] / total * 1000) / 10 : 0}%)</li>)}</ul>
    </div>
  );
}

function Filters({ f, setF, dom, withFile }: { f: RangeFilter; setF: (x: RangeFilter) => void; dom: Dom; withFile: boolean }) {
  const mods = [...new Set([...dom.tcs, ...dom.bugs].map((x) => x.module).filter(Boolean))].sort();
  const testers = [...new Set(dom.bugs.map((b) => b.tester).filter(Boolean))].sort();
  const set = (p: Partial<RangeFilter>) => setF({ ...f, ...p });
  return (
    <div role="search">
      {withFile ? <select aria-label="File filter" value={f.fileId} onChange={(e) => set({ fileId: e.target.value })}><option value="">Semua file</option>{dom.files.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select> : null}
      <select aria-label="Module filter" value={f.module} onChange={(e) => set({ module: e.target.value })}><option value="">Semua module</option>{mods.map((m) => <option key={m}>{m}</option>)}</select>
      <select aria-label="Tester filter" value={f.tester} onChange={(e) => set({ tester: e.target.value })}><option value="">Semua tester</option>{testers.map((m) => <option key={m}>{m}</option>)}</select>
      <input type="date" aria-label="Date from" value={f.dateFrom} onChange={(e) => set({ dateFrom: e.target.value })} />
      <input type="date" aria-label="Date to" value={f.dateTo} onChange={(e) => set({ dateTo: e.target.value })} />
      <button type="button" onClick={() => setF(emptyRange())}>Reset filters</button>
    </div>
  );
}

function Rollup({ tcs, bugs }: { tcs: Rec[]; bugs: Rec[] }) {
  const s = dashStats(tcs, bugs);
  const res = computeBugResolutionStats(bugs as never);
  const pct = (n: number) => (s.totalTC ? Math.round(n / s.totalTC * 1000) / 10 : 0);
  const passRate = s.totalTC ? Math.round(s.passed / s.totalTC * 100) : 0;
  const sub = (n: number) => `${pct(n)}% dari total test case`;
  const bars = moduleBars(tcs);
  return (
    <div>
      <h2>DASHBOARD</h2>
      <Card testid="c-module" label="Total Module" value={s.totalModule} sub="100% dari keseluruhan" pct={100} />
      <Card testid="c-tc" label="Total Test Case" value={s.totalTC} sub="100% dari keseluruhan" pct={100} />
      <Card testid="c-open" label="Total Open" value={s.notrun} sub={sub(s.notrun)} pct={pct(s.notrun)} />
      <Card testid="c-passed" label="Total Passed" value={s.passed} sub={sub(s.passed)} pct={pct(s.passed)} />
      <Card testid="c-blocked" label="Total Blocked" value={s.blocked} sub={sub(s.blocked)} pct={pct(s.blocked)} />
      <Card testid="c-failed" label="Total Failed" value={s.failed} sub={sub(s.failed)} pct={pct(s.failed)} />
      <Card testid="c-retest" label="Total Retest" value={s.retest} sub={sub(s.retest)} pct={pct(s.retest)} />
      <p data-testid="overall">Overall Test Case Progress: <b>{passRate}%</b> ({s.passed} / {s.totalTC} Passed)</p>
      <h2>BUG REPORT SUMMARY</h2>
      <Card testid="c-bug" label="Total Bug" value={s.totalBug} sub="100% dari keseluruhan bug" pct={100} />
      <p data-testid="dev-time">Pengerjaan Developer: {formatDuration(res.avgHours)} (Open → Closed, dari {res.resolvedCount} bug terukur)</p>
      <Donut testid="d-severity" title="Distribusi Severity" labels={['Critical', 'High', 'Medium', 'Low']} counts={[s.critical, s.high, s.medium, s.low]} colors={[COLORS.crit, COLORS.high, COLORS.med, COLORS.low]} />
      <Donut testid="d-priority" title="Distribusi Priority" labels={['Urgent', 'High', 'Medium', 'Low']} counts={[s.urgent, s.prioHigh, s.prioMedium, s.prioLow]} colors={[COLORS.crit, COLORS.high, COLORS.med, COLORS.low]} />
      <h3>Progress Testing per Module</h3>
      <div data-testid="module-bars">
        {bars.length ? bars.map((b) => (
          <div key={b.module}>{b.module}: <span style={{ color: COLORS.passed }}>Passed {b.passed}</span>, <span style={{ color: COLORS.failed }}>Failed {b.failed}</span>, Lainnya (Open/Blocked/Retest) {b.other}</div>
        )) : <p>Belum ada data</p>}
      </div>
    </div>
  );
}

export function Dashboard({ ws }: { ws: string }) {
  const dom = useDomain(ws);
  const [f, setF] = useState(emptyRange);
  if (!dom) return <p>Loading…</p>;
  // Dashboard has no file or date filters in the legacy page: module and tester only.
  const tcs = filterTcs(dom.tcs, { ...f, fileId: '', dateFrom: '', dateTo: '' });
  const bugs = filterBugRange(dom.bugs, { ...f, fileId: '', dateFrom: '', dateTo: '' });
  return (
    <section>
      <Filters f={f} setF={(x) => setF({ ...x, fileId: '', dateFrom: '', dateTo: '' })} dom={dom} withFile={false} />
      <Rollup tcs={tcs} bugs={bugs} />
    </section>
  );
}

export function Summary({ ws }: { ws: string }) {
  const dom = useDomain(ws);
  const [f, setF] = useState(emptyRange);
  if (!dom) return <p>Loading…</p>;
  const tcs = filterTcs(dom.tcs, f);
  const bugs = filterBugRange(dom.bugs, f);
  const a = buildAnalysis(tcs, bugs, computeBugResolutionStats(bugs as never));
  const perFile = bugCountsByFile(dom.bugs, dom.files, f);
  return (
    <section>
      <Filters f={f} setF={setF} dom={dom} withFile />
      <Rollup tcs={tcs} bugs={bugs} />
      <ReviewThroughput ws={ws} tcIds={filterTcs(dom.tcs, { ...f, dateFrom: '', dateTo: '' }).map((t) => String(t.id))} from={f.dateFrom} to={f.dateTo} />
      {perFile.length ? <div data-testid="bug-per-file"><h3>Bug per File</h3><Bars rows={perFile.map((r) => ({ label: r.name, value: r.count }))} color={COLORS.failed} /></div> : null}
      <h3>Analisa</h3>
      <ul data-testid="findings">{a.findings.map((x, i) => <li key={i}>{x}</li>)}</ul>
      <h3>Rekomendasi</h3>
      <ul data-testid="recommendations">{a.recommendations.map((x, i) => <li key={i}>{x}</li>)}</ul>
      <button type="button" onClick={() => window.print()}>Print / Save as PDF</button>
    </section>
  );
}

/* Validation throughput from tc_events only (lib/domain/metrics.ts): per WIB day, distinct test cases submitted by the
   vendor and decided by internal QA, plus whose court every case is in now. Without a date range it shows the last 14 days. */
function ReviewThroughput({ ws, tcIds, from, to }: { ws: string; tcIds: string[]; from: string; to: string }) {
  const s = scope(ws);
  const rows = useLive(`SELECT * FROM tc_events WHERE testcase_id IN (SELECT id FROM testcases WHERE deleted_at IS NULL AND (${s.sql}))`, s.params);
  const today = wibDay(new Date().toISOString());
  const end = to || today;
  const start = from || new Date(Date.parse(`${end}T00:00:00Z`) - 13 * 864e5).toISOString().slice(0, 10);
  const { days, q, sla } = useMemo(() => {
    const ids = new Set(tcIds);
    const ev = ((rows ?? []) as unknown as TcEvent[]).filter((e) => ids.has(e.testcase_id));
    const by = new Map<string, TcEvent[]>();
    for (const e of ev) by.set(e.testcase_id, [...(by.get(e.testcase_id) ?? []), e]);
    return { days: dailyStats(ev, start, end), q: queueStats(tcIds, ev), sla: slaStats([...by.values()], new Date().toISOString()) };
  }, [rows, tcIds, start, end]);
  if (!rows) return null;
  const t = sumDays(days);
  const n = days.length || 1;
  return (
    <div data-testid="review-throughput">
      <h3>Validasi QA ({start} s/d {end}, WIB)</h3>
      <p data-testid="review-avg">Rata-rata per hari: {(t.approved / n).toFixed(1)} approved, {(t.returned / n).toFixed(1)} dikembalikan, {(t.submitted / n).toFixed(1)} dikirim vendor</p>
      <p data-testid="review-queue">Bola di vendor: {q.vendor} · di Internal QA: {q.internal} · selesai: {q.done} (dari {q.total})</p>
      <p data-testid="review-sla">SLA (hari kerja): Internal QA {SLA_DAYS.internal} hari — {sla.internal.overdue} dari {sla.internal.open} terlambat, rata-rata {sla.internal.avgDays} hari ·
        Vendor {SLA_DAYS.vendor} hari — {sla.vendor.overdue} dari {sla.vendor.open} terlambat, rata-rata {sla.vendor.avgDays} hari</p>
      {Object.keys(q.reasons).length ? <p>Alasan dikembalikan (masih terbuka): {Object.entries(q.reasons).map(([k, v]) => `${RETURN_REASONS.find((r) => r.code === k)?.label ?? k} (${v})`).join(', ')}</p> : null}
      <table data-testid="review-days">
        <thead><tr><th>Tanggal</th><th>Dikirim vendor</th><th>Approved</th><th>Dikembalikan</th><th>Rejected</th></tr></thead>
        <tbody>{days.map((d) => <tr key={d.day}><td>{d.day}{d.migrated ? ' *' : ''}</td><td>{d.submitted}</td><td>{d.approved}</td><td>{d.returned}</td><td>{d.rejected}</td></tr>)}</tbody>
      </table>
      {days.some((d) => d.migrated) ? <small>* sebagian data hari ini hasil migrasi dari sistem lama (perkiraan).</small> : null}
    </div>
  );
}

// Expected modules and coverage areas for one test file. Kept by PM/BA or internal QA; the vendor is measured against it.
function ScopeEditor({ fileId, rows }: { fileId: string; rows: Rec[] }) {
  const app = useApp();
  const role = app.config!.me.role;
  const perms = app.config!.rolePermissions;
  const [m, setM] = useState('');
  const [areas, setAreas] = useState('');
  const [err, setErr] = useState<string | null>(null);
  if (!can({ role }, 'report', perms) && !can({ role }, 'testcase_approve', perms)) return null;
  const save = async (id: string | null, patch: Rec) => {
    setErr(null);
    try { await upsertRow(app.ctx!, 'scope_items', id ?? newId('scope'), { file_id: fileId, ...patch }); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <details data-testid="scope-editor">
      <summary>Scope yang diharapkan ({rows.length} module)</summary>
      {err ? <p role="alert">{err}</p> : null}
      <ul>{rows.map((r) => <li key={String(r.id)}>{String(r.module)}{r.areas ? ` — ${String(r.areas)}` : ''} <button type="button" onClick={() => void save(String(r.id), { deleted_at: new Date().toISOString() })}>Hapus</button></li>)}</ul>
      <form onSubmit={(e) => { e.preventDefault(); if (m.trim()) void save(null, { module: m.trim(), areas: areas.trim() }).then(() => { setM(''); setAreas(''); }); }}>
        <input aria-label="Scope module" placeholder="Module, mis. Campaign" value={m} onChange={(e) => setM(e.target.value)} />
        <input aria-label="Scope areas" placeholder="Area wajib, pisah koma: validasi, kalkulasi harga, jurnal" value={areas} onChange={(e) => setAreas(e.target.value)} />
        <button type="submit">Tambah</button>
      </form>
    </details>
  );
}

const VERDICT: Record<string, string> = { GO: 'GO', CONDITIONAL: 'CONDITIONAL GO', NO_GO: 'NO GO', EMPTY: 'BELUM BISA DINILAI', INCOMPLETE: 'BELUM LENGKAP', UNRATED: 'BELUM DINILAI' };

export function Report({ ws }: { ws: string }) {
  const dom = useDomain(ws);
  const [fileId, setFileId] = useState('');
  const [module, setModule] = useState('');
  const sc = scope(ws);
  const scopeRows = useLive(`SELECT * FROM scope_items WHERE deleted_at IS NULL AND (${sc.sql}) ORDER BY rowid`, sc.params);
  if (!dom) return <p>Loading…</p>;
  const opts = ReportCalc.scopeOptions(dom.tcs, dom.bugs, dom.files, { fileId, module });
  const inScope = (x: Rec) => (!fileId || x.fileId === fileId) && (!module || ReportCalc.moduleOf(x) === module);
  const tcs = dom.tcs.filter(inScope);
  const bugs = dom.bugs.filter(inScope);
  const expected: ScopeItem[] = (scopeRows ?? []).filter((r) => (!fileId || r.file_id === fileId) && (!module || scopeKey(r.module) === scopeKey(module)))
    .map((r) => ({ module: String(r.module ?? ''), areas: parseAreas(r.areas) }));
  const gaps = coverageGaps(expected, tcs);
  const g = ReportCalc.goLive(tcs, bugs, expected.map((x) => x.module));
  const r = ReportCalc.reopenStats(bugs);
  const s = ReportCalc.speedStats(bugs);
  const biz = ReportCalc.businessSummary(g, r, s);
  const fix = ReportCalc.mustFix(g);
  const codeOf = (b: Rec) => b.code || b.id;
  return (
    <section>
      <div role="search">
        <select aria-label="Round filter" value={fileId} onChange={(e) => setFileId(e.target.value)}>
          <option value="">Semua round ({opts.allRoundsCount})</option>
          {opts.rounds.map((x) => <option key={x.id} value={x.id} disabled={x.disabled}>{x.name} ({x.count}){x.why ? ` — ${x.why}` : ''}</option>)}
        </select>
        <select aria-label="Module filter" value={module} onChange={(e) => setModule(e.target.value)}>
          <option value="">Semua module ({opts.allModulesCount})</option>
          {opts.modules.map((x) => <option key={x.name} value={x.name} disabled={x.disabled}>{x.name} ({x.count}){x.why ? ` — ${x.why}` : ''}</option>)}
        </select>
      </div>
      <h2 data-testid="verdict" data-verdict={g.verdict}>{VERDICT[g.verdict ?? ''] ?? g.verdict}</h2>
      <p data-testid="verdict-text">{biz.verdictText}</p>
      {g.reason ? <p data-testid="reason">{g.reason}</p> : null}
      <p data-testid="pass-rate">Pass rate: {g.passRate === null ? '—' : `${g.passRate}%`} ({g.passed} / {g.executed} dieksekusi, {g.total} total)</p>
      {gaps.length ? <div data-testid="scope-gaps"><h3>Cakupan belum lengkap</h3><ul>{gaps.map((x) => <li key={x.module}>
        <strong>{x.module}</strong>: {x.noTests ? 'belum ada test case' : `belum ada test untuk ${x.missingAreas.join(', ')}`}
      </li>)}</ul></div> : null}
      {fileId ? <ScopeEditor fileId={fileId} rows={(scopeRows ?? []).filter((r) => r.file_id === fileId)} /> : null}
      {fix.items.length ? <div data-testid="must-fix"><h3>Harus selesai sebelum go-live</h3><ul>{fix.items.map((x, i) => <li key={i}>{x}</li>)}</ul>{fix.more ? <p>… dan {fix.more} lainnya</p> : null}</div> : null}
      <h3>Per module</h3>
      <table data-testid="module-table">
        <thead><tr><th>Module</th><th>Vonis</th><th>Pass rate</th><th>Passed</th><th>Blocked</th><th>Belum jalan</th><th>Critical terbuka</th><th>High terbuka</th></tr></thead>
        <tbody>{g.modules.map((m: Rec) => (
          <tr key={m.module} data-verdict={m.verdict}><td>{m.module}</td><td>{VERDICT[m.verdict]}</td><td>{m.passRate === null ? '—' : `${m.passRate}%`}</td><td>{m.passed}/{m.total}</td><td>{m.blocked}</td><td>{m.notRun}</td><td>{m.openCritical.length}</td><td>{m.openHigh.length}</td></tr>
        ))}</tbody>
      </table>
      <h3>Ringkasan untuk PM &amp; BA</h3>
      <ul data-testid="business-points">{biz.points.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
      <h3>Langkah berikutnya</h3>
      <ul>{biz.nextSteps.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
      <h3>Bug yang dibuka kembali</h3>
      <p data-testid="reopen-total">{r.rows.length} bug, total {r.totalReopens} kali</p>
      <ul>{r.rows.map((x: Rec) => <li key={x.bug.id}>{codeOf(x.bug)} — {x.bug.title} ({x.count}x){x.lastNote ? `: ${x.lastNote}` : ''}</li>)}</ul>
      <h3>Kecepatan perbaikan</h3>
      <p data-testid="speed">{s.verdict === 'NA' ? 'Belum ada bug Closed yang terukur.' : `${s.onTimePct}% sesuai target (${s.onTime}/${s.measured})`}{s.unmeasured ? `, ${s.unmeasured} tidak terukur` : ''}</p>
      <ul>{s.overdueOpen.map((o: Rec) => <li key={o.bug.id}>{codeOf(o.bug)} {o.bug.severity} terbuka {formatDuration(o.ageHours)} (target {formatDuration(o.slaHours)})</li>)}</ul>
      <button type="button" onClick={() => window.print()}>Print / Save as PDF</button>
    </section>
  );
}

export function Activity({ ws }: { ws: string }) {
  const app = useApp();
  const [ui, setUi] = useState(defaultActivityUi);
  const [open, setOpen] = useState<string | null>(null);
  const rows = useLive('SELECT * FROM activity_log ORDER BY ts DESC');
  const wsRows = useLive('SELECT id, name FROM workspaces');
  if (!app.config) return null;
  if (!can({ role: app.config.me.role }, 'activitylog', app.config.rolePermissions)) return <p data-testid="no-access">Anda tidak punya akses ke halaman ini.</p>;
  const wsName = (id: unknown) => (!id ? '(Semua / Shared)' : String((wsRows ?? []).find((w) => w.id === id)?.name ?? app.config!.workspaces.find((w) => w.id === id)?.name ?? '(workspace dihapus)'));
  const all = rows ?? [];
  const list = filterActivity(all, ui, wsName);
  const pages = Math.max(1, Math.ceil(list.length / ui.pageSize));
  const page = Math.min(ui.page, pages);
  const shown = list.slice((page - 1) * ui.pageSize, page * ui.pageSize);
  const users = [...new Set(all.map((e) => String(e.actor_email ?? '')).filter(Boolean))].sort();
  const set = (p: Partial<typeof ui>) => setUi((u) => ({ ...u, ...p, page: 'page' in p ? p.page! : 1 }));
  const detail = open ? all.find((e) => e.id === open) : null;
  void ws;
  return (
    <section>
      <div role="search">
        <input aria-label="Search" value={ui.search} onChange={(e) => set({ search: e.target.value })} />
        <select aria-label="User filter" value={ui.user} onChange={(e) => set({ user: e.target.value })}><option value="">Semua user</option>{users.map((u) => <option key={u}>{u}</option>)}</select>
        <select aria-label="Action filter" value={ui.group} onChange={(e) => set({ group: e.target.value })}>
          <option value="">Semua aksi</option>
          {[['auth', 'Login/Logout'], ['testcase', 'Test Case'], ['bugreport', 'Bug Report'], ['file', 'File'], ['usermanagement', 'User Management'], ['other', 'Lainnya']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      {list.length === 0 ? <p data-testid="activity-empty">Belum ada aktivitas.</p> : (
        <table data-testid="activity-table">
          <thead><tr><th>Waktu</th><th>User</th><th>Role</th><th>Workspace</th><th>Aksi</th><th>Keterangan</th></tr></thead>
          <tbody>{shown.map((e) => (
            <tr key={String(e.id)} tabIndex={0} onClick={() => setOpen(String(e.id))} onKeyDown={(k) => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); setOpen(String(e.id)); } }} style={{ cursor: 'pointer' }}>
              <td>{new Date(String(e.ts)).toLocaleString()}</td><td>{String(e.actor_email ?? '-')}</td><td>{String(e.actor_role ?? '-')}</td><td>{wsName(e.workspace_id)}</td><td>{String(e.action)}</td><td>{String(e.label)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <p data-testid="activity-info">Menampilkan {shown.length} dari {list.length} aktivitas</p>
      <button type="button" disabled={page <= 1} onClick={() => set({ page: page - 1 })}>Prev</button> {page} / {pages}{' '}
      <button type="button" disabled={page >= pages} onClick={() => set({ page: page + 1 })}>Next</button>
      {detail ? (
        <dialog open aria-label="Activity detail">
          <p><b>{String(detail.action)}</b> ({actionGroupOf(String(detail.action))})</p>
          <p>{String(detail.label)}</p><p>{String(detail.actor_email)} · {String(detail.actor_role)} · {wsName(detail.workspace_id)}</p><p>{new Date(String(detail.ts)).toLocaleString()}</p>
          <button type="button" onClick={() => setOpen(null)}>Close</button>
        </dialog>
      ) : null}
    </section>
  );
}

