'use client';
// Go-live report for PM/BA and a working view for QA. Everything is computed from local rows by ReportCalc.
import Link from 'next/link';
import { useState } from 'react';
import { ALL_WS, hrefFor } from '@/lib/client/nav';
import { formatDuration, type Rec } from '@/lib/client/analytics';
import { newId, upsertRow } from '@/lib/client/repo';
import { slaLabel } from '@/lib/domain/levels';
import { userName } from '@/lib/domain/notifications';
import { ReportCalc } from '@/lib/domain/report';
import { coverageGaps, key as scopeKey, parseAreas, type ScopeItem } from '@/lib/domain/scope';
import { TC_COLORS, scope, useDomain } from './analytics-screens';
import { useApp } from './app-provider';
import { FilterBar, Select, TableScroll, tip } from './controls';
import { Empty, Info, Loading, StatCard, StatusBadge, Tabs, TcStatus, confirmDelete, toast, type Tone } from './ds';
import { useCan, useRun } from './hooks';
import { useLive } from './use-live';

const VERDICT: Record<string, { label: string; color: string; tone: Tone }> = {
  GO: { label: 'GO', color: '#1E9E6B', tone: 'green' }, CONDITIONAL: { label: 'CONDITIONAL GO', color: '#D98A2B', tone: 'amber' }, NO_GO: { label: 'NO GO', color: '#D64550', tone: 'danger' },
  EMPTY: { label: 'BELUM BISA DINILAI', color: '#8A93A6', tone: 'neutral' }, INCOMPLETE: { label: 'BELUM LENGKAP', color: '#8A93A6', tone: 'neutral' }, UNRATED: { label: 'BELUM DINILAI', color: '#8A93A6', tone: 'neutral' },
};
const TC_ORDER = ['Failed', 'Blocked', 'Retest', 'Open', 'Passed'];

export default function Report({ ws }: { ws: string }) {
  const dom = useDomain(ws);
  const [fileId, setFileId] = useState('');
  const [module, setModule] = useState('');
  const [tab, setTab] = useState<'golive' | 'qa'>('golive');
  const sc = scope(ws);
  const scopeRows = useLive(`SELECT * FROM scope_items WHERE deleted_at IS NULL AND (${sc.sql}) ORDER BY rowid`, sc.params);
  if (!dom || !scopeRows) return <Loading message="Membuat report…" />;
  const opts = ReportCalc.scopeOptions(dom.tcs, dom.bugs, dom.files, { fileId, module });
  const inScope = (x: Rec) => (!fileId || x.fileId === fileId) && (!module || ReportCalc.moduleOf(x) === module);
  const tcs = dom.tcs.filter(inScope), bugs = dom.bugs.filter(inScope);
  const expected: ScopeItem[] = scopeRows.filter((r) => (!fileId || r.file_id === fileId) && (!module || scopeKey(r.module) === scopeKey(module)))
    .map((r) => ({ module: String(r.module ?? ''), areas: parseAreas(r.areas) }));
  const label = `${dom.files.find((x) => x.id === fileId)?.name ?? 'Semua putaran testing'}, ${module || 'semua module'}`;
  return (
    <section>
      <FilterBar>
        <Select aria-label="Filter putaran" value={fileId} onChange={(e) => setFileId(e.target.value)}>
          <option value="">Semua putaran ({opts.allRoundsCount})</option>
          {opts.rounds.map((x) => <option key={x.id} value={x.id} disabled={x.disabled}>{x.name} ({x.count}){x.why ? `, ${x.why}` : ''}</option>)}
        </Select>
        <Select aria-label="Filter module" value={module} onChange={(e) => setModule(e.target.value)}>
          <option value="">Semua module ({opts.allModulesCount})</option>
          {opts.modules.map((x) => <option key={x.name} value={x.name} disabled={x.disabled}>{x.name} ({x.count}){x.why ? `, ${x.why}` : ''}</option>)}
        </Select>
        {fileId || module ? <button type="button" onClick={() => { setFileId(''); setModule(''); }}>Reset</button> : null}
      </FilterBar>
      <Tabs label="Jenis report" value={tab} onChange={setTab} tabs={[{ value: 'golive', label: 'Go-Live (PM/BA)' }, { value: 'qa', label: 'QA' }]} />
      {tab === 'qa' ? <QaView ws={ws} tcs={tcs} bugs={bugs} /> : (
        <GoLive ws={ws} label={label} tcs={tcs} bugs={bugs} expected={expected} priorities={dom.levels.priority}
          scopeEditor={fileId ? <ScopeEditor fileId={fileId} rows={scopeRows.filter((r) => r.file_id === fileId)} /> : null} />
      )}
    </section>
  );
}

const bugHref = (ws: string, b: Rec) => hrefFor(ws || ALL_WS, `bugs/${encodeURIComponent(b.fileId)}/${encodeURIComponent(b.id)}`);
const BugLink = ({ ws, b }: { ws: string; b: Rec }) => <Link href={bugHref(ws, b)}>{b.code || 'menunggu nomor'}</Link>;

function GoLive({ ws, label, tcs, bugs, expected, priorities, scopeEditor }: { ws: string; label: string; tcs: Rec[]; bugs: Rec[]; expected: ScopeItem[]; priorities: Parameters<typeof ReportCalc.speedStats>[2]; scopeEditor: React.ReactNode }) {
  const [openModule, setOpenModule] = useState('');
  const gaps = coverageGaps(expected, tcs);
  const g = ReportCalc.goLive(tcs, bugs, expected.map((x) => x.module));
  const r = ReportCalc.reopenStats(bugs), s = ReportCalc.speedStats(bugs, Date.now(), priorities);
  const biz = ReportCalc.businessSummary(g, r, s), fix = ReportCalc.mustFix(g);
  const v = VERDICT[g.verdict ?? 'EMPTY'] ?? VERDICT.EMPTY;
  const copy = async () => {
    const text = [`Kesiapan go-live untuk: ${label}`, '', biz.verdictText, '', ...biz.points.map((p: string) => `• ${p}`), '', 'Langkah selanjutnya:', ...biz.nextSteps.map((p: string, i: number) => `${i + 1}. ${p}`)].join('\n');
    try { await navigator.clipboard.writeText(text); toast('success', 'Ringkasan disalin.'); } catch { toast('error', 'Gagal menyalin ke clipboard.'); }
  };
  const exportReopen = async () => {
    try {
      const [io, { XLSX_TYPE, download }] = await Promise.all([import('@/lib/client/io'), import('./file-io')]);
      const cols = [{ key: 'code', label: 'Bug ID' }, { key: 'title', label: 'Judul' }, { key: 'module', label: 'Module' }, { key: 'severity', label: 'Severity' }, { key: 'status', label: 'Status' }, { key: 'count', label: 'Jumlah Reopen' }, { key: 'lastNote', label: 'Keterangan terakhir' }];
      download(io.workbookBytes(io.sheetsWorkbook([{ name: 'Reopen', cols, rows: r.rows.map((x: Rec) => ({ ...x.bug, count: x.count, lastNote: x.lastNote })) }])), io.exportFileName('', '', 'Reopen', 'xlsx'), XLSX_TYPE);
    } catch (e) { toast('error', (e as Error).message); }
  };
  return (
    <>
      <div className="bl-toolbar"><small>{label}</small><span className="push" /><button type="button" onClick={() => void copy()}>Salin ringkasan</button><button type="button" onClick={() => window.print()}>Print / simpan PDF</button></div>
      <div className="bl-verdict" style={{ '--v': v.color } as React.CSSProperties}>
        <div><h2 data-testid="verdict" data-verdict={g.verdict}>{v.label}</h2><p data-testid="verdict-text">{biz.verdictText}</p>{g.reason ? <p data-testid="reason"><small>{g.reason}</small></p> : null}</div>
      </div>
      <div className="bl-grid">
        <StatCard testid="pass-rate" label="Pass rate" value={g.passRate === null ? 'Belum ada' : `${g.passRate}%`} sub={`${g.passed} dari ${g.executed} yang dijalankan`} pct={g.passRate ?? 0} color={TC_COLORS.Passed} />
        <StatCard label="Test case" value={g.total} sub={`${g.notRun} belum dijalankan`} />
        <StatCard label="Bug Critical terbuka" value={g.openCritical.length} color={g.openCritical.length ? TC_COLORS.Failed : undefined} />
        <StatCard label="Bug High terbuka" value={g.openHigh.length} color={g.openHigh.length ? TC_COLORS.Blocked : undefined} />
      </div>
      {gaps.length ? <div className="bl-card" data-testid="scope-gaps"><h3>Cakupan belum lengkap</h3><ul>{gaps.map((x) => <li key={x.module}><strong>{x.module}</strong>: {x.noTests ? 'belum ada test case' : `belum ada test untuk ${x.missingAreas.join(', ')}`}</li>)}</ul></div> : null}
      {scopeEditor}
      <div className="bl-grid-2">
        <div className="bl-card"><h3>Ringkasan untuk PM dan BA</h3><ul data-testid="business-points">{biz.points.map((x: string) => <li key={x}>{x}</li>)}</ul></div>
        <div className="bl-card"><h3>Langkah berikutnya</h3><ol>{biz.nextSteps.map((x: string) => <li key={x}>{x}</li>)}</ol></div>
      </div>
      {fix.items.length ? (
        <div className="bl-card" data-testid="must-fix"><h3>Harus selesai sebelum go-live</h3><ul>{fix.items.map((x: string) => <li key={x}>{x}</li>)}</ul>
          {fix.rest.length ? <details><summary>+ {fix.rest.length} lainnya</summary><ul>{fix.rest.map((x: string) => <li key={x}>{x}</li>)}</ul></details> : null}</div>
      ) : null}
      <div className="bl-section-head"><h2>Per module</h2><Info>Klik nama module untuk melihat test case di dalamnya.</Info></div>
      <TableScroll><table data-testid="module-table">
        <thead><tr><th>Module</th><th>Vonis</th><th>Pass rate</th><th>Passed</th><th>Blocked</th><th>Belum jalan</th><th>Critical</th><th>High</th></tr></thead>
        <tbody>{g.modules.flatMap((m: Rec) => {
          const open = openModule === m.module;
          return [
            <tr key={m.module} data-verdict={m.verdict}>
              <td><button type="button" className="sort" aria-expanded={open} onClick={() => setOpenModule(open ? '' : m.module)}>{open ? '▾' : '▸'} {m.module}</button></td>
              <td><StatusBadge tone={VERDICT[m.verdict]?.tone}>{VERDICT[m.verdict]?.label ?? m.verdict}</StatusBadge></td><td className="num">{m.passRate === null ? '-' : `${m.passRate}%`}</td><td className="num">{m.passed}/{m.total}</td><td className="num">{m.blocked}</td><td className="num">{m.notRun}</td><td className="num">{m.openCritical.length}</td><td className="num">{m.openHigh.length}</td>
            </tr>,
            open ? <tr key={`${m.module}-tcs`}><td colSpan={8}><ModuleTcs ws={ws} tcs={tcs.filter((t) => ReportCalc.moduleOf(t) === m.module)} /></td></tr> : null,
          ];
        })}</tbody>
      </table></TableScroll>
      <div className="bl-section-head"><h2>Kecepatan perbaikan</h2><Info>Bug tepat waktu bila Closed sebelum due date. SLA per priority diatur di Severity &amp; Priority.</Info></div>
      <p data-testid="speed">{s.verdict === 'NA' ? 'Belum ada bug Closed yang terukur.' : `${s.onTimePct}% tepat waktu (${s.onTime} dari ${s.measured} bug)`}{s.unmeasured ? `, ${s.unmeasured} tidak terukur` : ''}</p>
      <TableScroll><table data-testid="speed-table">
        <thead><tr><th>Priority</th><th>SLA</th><th>Closed</th><th>Tepat waktu</th><th>Rata-rata</th></tr></thead>
        <tbody>{Object.entries(s.byPriority).map(([name, x]) => <tr key={name}><td>{name}</td><td>{x.slaHours ? slaLabel(x.slaHours) : '-'}</td><td className="num">{x.count}</td><td className="num">{x.count ? `${Math.round((x.onTime / x.count) * 100)}%` : '-'}</td><td className="num">{x.count ? formatDuration(x.avgHours) : '-'}</td></tr>)}</tbody>
      </table></TableScroll>
      {s.overdueOpen.length ? <details open={s.overdueOpen.length <= 5}><summary>{s.overdueOpen.length} bug terbuka lewat SLA</summary><ul>{s.overdueOpen.map((o) => <li key={o.bug.id}><BugLink ws={ws} b={o.bug} /> {o.bug.title}, {o.bug.priority || 'tanpa priority'}, terbuka {formatDuration(o.ageHours)}</li>)}</ul></details> : null}
      <div className="bl-section-head"><h2>Bug yang dibuka kembali</h2></div>
      <p data-testid="reopen-total">{r.rows.length} bug, total {r.totalReopens} kali {r.rows.length ? <button type="button" onClick={() => void exportReopen()}>Export Excel</button> : null}</p>
      {r.rows.length ? <ul>{r.rows.slice(0, 10).map((x: Rec) => <li key={x.bug.id}><BugLink ws={ws} b={x.bug} /> {x.bug.title} ({x.count}x){x.lastNote ? `: ${x.lastNote}` : ''}</li>)}</ul> : null}
      {r.rows.length > 10 ? <details><summary>+ {r.rows.length - 10} lainnya</summary><ul>{r.rows.slice(10).map((x: Rec) => <li key={x.bug.id}><BugLink ws={ws} b={x.bug} /> {x.bug.title} ({x.count}x)</li>)}</ul></details> : null}
    </>
  );
}

function ModuleTcs({ ws, tcs }: { ws: string; tcs: Rec[] }) {
  const [all, setAll] = useState(false);
  if (!tcs.length) return <p>Belum ada test case.</p>;
  const list = tcs.slice().sort((a, b) => TC_ORDER.indexOf(a.status) - TC_ORDER.indexOf(b.status));
  const ran = (t: Rec) => (t.status === 'Open' ? 'Belum dijalankan' : t.executionDate ? `${String(t.executionDate).slice(0, 10)}${t.executedBy ? ` oleh ${userName(t.executedBy)}` : ''}` : 'Tidak tercatat');
  return (
    <>
      <TableScroll><table><thead><tr><th>ID</th><th>Scenario</th><th>Status</th><th>Terakhir dijalankan</th></tr></thead>
        <tbody>{(all ? list : list.slice(0, 25)).map((t) => <tr key={t.id}><td style={{ whiteSpace: 'nowrap' }}><Link href={`${hrefFor(ws, `testcases/${encodeURIComponent(t.fileId)}`)}?tc=${encodeURIComponent(t.id)}`}>{t.code || 'menunggu nomor'}</Link></td><td>{t.scenario}</td><td><TcStatus status={t.status} /></td><td>{ran(t)}</td></tr>)}</tbody></table></TableScroll>
      {!all && list.length > 25 ? <button type="button" onClick={() => setAll(true)}>Tampilkan {list.length - 25} lainnya</button> : null}
    </>
  );
}

function QaView({ ws, tcs, bugs }: { ws: string; tcs: Rec[]; bugs: Rec[] }) {
  const q = ReportCalc.qaStats(tcs, bugs);
  const max = Math.max(1, ...q.trend.map((d) => d.passed + d.failed + d.other));
  const diff = q.runWeek - q.runPrevWeek;
  const age = (d: number) => (d < 1 ? 'hari ini' : `${Math.floor(d)} hari`);
  return (
    <>
      <div className="bl-grid" style={{ marginTop: 16 }}>
        <StatCard testid="qa-retest" label="Menunggu retest" value={q.retest.length} sub={q.retestLate ? `${q.retestLate} lebih dari ${ReportCalc.RETEST_LATE_DAYS} hari` : 'tidak ada yang terlambat'} color={q.retestLate ? TC_COLORS.Failed : undefined} />
        <StatCard testid="qa-run" label="Dieksekusi 7 hari terakhir" value={q.runWeek} sub={`${diff >= 0 ? '+' : ''}${diff} dari 7 hari sebelumnya`} />
        <StatCard testid="qa-bugs" label="Bug baru 7 hari terakhir" value={q.bugsWeek} />
        <StatCard testid="qa-notrun" label="Belum pernah dijalankan" value={q.notRun} sub={`${q.staleRun} lainnya lebih dari ${ReportCalc.STALE_DAYS} hari lalu`} />
      </div>
      <div className="bl-section-head"><h2>Antrian retest</h2><Info>Bug yang sudah diperbaiki developer dan menunggu dicek QA, yang paling lama di atas.</Info></div>
      {q.retest.length ? <TableScroll><table data-testid="qa-queue"><thead><tr><th>Bug</th><th>Judul</th><th>Module</th><th>Tester</th><th>Menunggu</th></tr></thead>
        <tbody>{q.retest.map((x) => <tr key={x.bug.id}><td style={{ whiteSpace: 'nowrap' }}><BugLink ws={ws} b={x.bug} /></td><td>{x.bug.title}</td><td>{x.bug.module || '-'}</td><td>{userName(x.bug.tester) || '-'}</td><td className={x.ageDays > ReportCalc.RETEST_LATE_DAYS ? 'overdue' : ''}>{age(x.ageDays)}</td></tr>)}</tbody></table></TableScroll> : <Empty>Tidak ada bug yang menunggu retest.</Empty>}
      <div className="bl-section-head"><h2>Tren eksekusi 14 hari</h2></div>
      <div className="bl-card">
        <p className="bl-legend">{([['Passed', TC_COLORS.Passed], ['Failed', TC_COLORS.Failed], ['Lainnya', TC_COLORS.Open]] as const).map(([l, c]) => <span key={l}><i style={{ background: c }} />{l}</span>)}</p>
        <div className="bl-days" data-testid="qa-trend">{q.trend.map((d) => {
          const n = d.passed + d.failed + d.other, h = (x: number) => ({ height: `${(x / max) * 100}px` });
          return <div key={d.day} {...tip(`${d.day}: ${d.passed} Passed, ${d.failed} Failed, ${d.other} lainnya, ${d.newBugs} bug baru`)}>{n || ''}<span style={{ ...h(d.other), background: TC_COLORS.Open }} /><span style={{ ...h(d.failed), background: TC_COLORS.Failed }} /><span style={{ ...h(d.passed), background: TC_COLORS.Passed }} />{d.day.slice(8)}/{d.day.slice(5, 7)}</div>;
        })}</div>
      </div>
      <div className="bl-section-head"><h2>Perlu dijalankan per module</h2><Info>Test case yang belum pernah dijalankan atau terakhir dijalankan lebih dari {ReportCalc.STALE_DAYS} hari lalu.</Info></div>
      {q.stale.length ? <TableScroll><table data-testid="qa-stale"><thead><tr><th>Module</th><th>Total</th><th>Belum dijalankan</th><th>Sudah lama</th><th>Terakhir dijalankan</th></tr></thead>
        <tbody>{q.stale.map((m) => <tr key={m.module}><td>{m.module}</td><td className="num">{m.total}</td><td className="num">{m.notRun}</td><td className="num">{m.stale}</td><td>{m.lastRun.slice(0, 10) || '-'}</td></tr>)}</tbody></table></TableScroll> : <Empty>Semua test case sudah dijalankan dalam {ReportCalc.STALE_DAYS} hari terakhir.</Empty>}
    </>
  );
}

// Expected modules and coverage areas for one test file. Kept by PM/BA or internal QA; the vendor is measured against it.
function ScopeEditor({ fileId, rows }: { fileId: string; rows: Rec[] }) {
  const app = useApp();
  const c = useCan();
  const { err, run } = useRun();
  const [m, setM] = useState('');
  const [areas, setAreas] = useState('');
  if (!c.can('report') && !c.can('testcase_approve')) return null;
  const save = (id: string | null, patch: Rec) => run(() => upsertRow(app.ctx!, 'scope_items', id ?? newId('scope'), { file_id: fileId, ...patch }));
  return (
    <details className="bl-card" data-testid="scope-editor">
      <summary>Scope yang diharapkan ({rows.length} module)</summary>
      {err ? <p role="alert">{err}</p> : null}
      <ul>{rows.map((r) => <li key={String(r.id)}>{String(r.module)}{r.areas ? `: ${String(r.areas)}` : ''} <button type="button" onClick={() => void confirmDelete(`scope "${r.module}"`).then((ok) => { if (ok) void save(String(r.id), { deleted_at: new Date().toISOString() }); })}>Hapus</button></li>)}</ul>
      <form onSubmit={(e) => { e.preventDefault(); if (m.trim()) void save(null, { module: m.trim(), areas: areas.trim() }).then((ok) => { if (ok) { setM(''); setAreas(''); } }); }}>
        <input aria-label="Scope module" placeholder="Module, mis. Campaign" value={m} onChange={(e) => setM(e.target.value)} />
        <input aria-label="Scope area" placeholder="Area wajib, pisah koma" value={areas} onChange={(e) => setAreas(e.target.value)} />
        <button type="submit">Tambah</button>
      </form>
    </details>
  );
}
