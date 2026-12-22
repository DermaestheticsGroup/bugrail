/* Bug Report import from Excel/CSV and its template (qa-app/js/bugreport.js importFile / downloadImportTemplate).
   Planning is pure and separate from writing, so the counts shown are the rows written. */
import * as XLSX from 'xlsx';
import type { Row } from '../db-types';
import { can, type RolePermissions } from '../domain/auth';
import { BUG_FORM, BUG_TITLE_MAX } from '../domain/forms';
import { resolveLevel, suggestDue } from '../domain/levels';
import type { StatusDef } from '../domain/status';
import { textToStepsHtml } from '../domain/steps';
import { tcPrefill, type Levels } from './bug-model';
import { linkCells, safeSheetName, type Col } from './io';
import { addEvent, logActivity, newId, softDelete, upsertRow, type Ctx } from './repo';

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();
const norm = (v: unknown) => text(v).replace(/\s+/g, ' ').toLowerCase();
const dupKey = (tcId: unknown, module: unknown, title: unknown) => JSON.stringify([tcId ?? '', norm(module), norm(title)]);

// Header (letters and digits only, so "Bug Title *" works) -> field.
const HEADERS: Record<string, string> = {
  testcaseid: 'tcRef', module: 'module', scenario: 'scenario', teststeps: 'steps', teststep: 'steps', stepstoreproduce: 'steps', steps: 'steps',
  precondition: 'preconditions', testdata: 'testData', expectedresult: 'expected', tester: 'tester', actualresult: 'actual', bugtitle: 'title', title: 'title',
  description: 'description', impactcatatantambahan: 'description', severity: 'severity', priority: 'priority', status: 'status', assignke: 'assignee', assignee: 'assignee',
  environment: 'environment', platform: 'platform', browser: 'browser', os: 'os', device: 'device', buildversion: 'build', attachment: 'attachments', attachments: 'attachments',
};
export interface BugSheetRow { sheet: string; row: number; sheetModule: string; f: Record<string, string> }

export function parseBugSheets(data: ArrayBuffer | Uint8Array): BugSheetRow[] {
  const wb = XLSX.read(data, { type: 'array' });
  for (const name of wb.SheetNames) linkCells(wb.Sheets[name]);
  const out: BugSheetRow[] = [];
  let sawTitle = false;
  for (const sheet of wb.SheetNames) {
    const sheetModule = /^(sheet\s*\d*|template|bug reports)$/i.test(sheet.trim()) ? '' : sheet.trim();
    (XLSX.utils.sheet_to_json(wb.Sheets[sheet], { defval: '' }) as Record<string, unknown>[]).forEach((raw, i) => {
      const f: Record<string, string> = {};
      for (const [h, v] of Object.entries(raw)) { const k = HEADERS[h.toLowerCase().replace(/[^a-z0-9]/g, '')]; if (k && !f[k]) f[k] = text(v); }
      if ('title' in f) sawTitle = true;
      if (Object.values(f).some(Boolean)) out.push({ sheet, row: ((raw.__rowNum__ as number | undefined) ?? i + 1) + 1, sheetModule, f });
    });
  }
  if (out.length && !sawTitle) throw new Error('Kolom Bug Title tidak ada. Pakai template import Bug Report.');
  return out;
}

export interface BugImportCtx {
  fileId: string; workspaceId: string | null; email: string; role: string; perms: RolePermissions | null;
  tcs: Row[]; // every test case of the workspace, with `ws` = its file's workspace
  bugs: Row[]; // live bugs, any file
  statuses: StatusDef[]; levels: Levels; users: string[];
}
export interface BugImportPlan { add: Row[]; same: number; failed: number; errors: string[] }

export function planBugImport(rows: BugSheetRow[], c: BugImportCtx): BugImportPlan {
  const allow = (k: string) => can({ role: c.role }, k, c.perms);
  const byCode = new Map(c.tcs.filter((t) => t.ws === c.workspaceId && t.code).map((t) => [norm(t.code), t]));
  const here = c.tcs.filter((t) => t.file_id === c.fileId);
  const linked = new Set(c.bugs.map((b) => text(b.test_case_id)).filter(Boolean));
  const seen = new Set(c.bugs.filter((b) => b.file_id === c.fileId).map((b) => dupKey(b.test_case_id, b.module, b.title)));
  const plan: BugImportPlan = { add: [], same: 0, failed: 0, errors: [] };
  const bad: { sheet: string; row: number; why: string }[] = [], notes = new Set<string>(), unknownTc = new Set<string>();
  const reportDate = new Date().toISOString();
  const midSeverity = c.levels.severity.find((l) => l.code === 'MEDIUM') ?? c.levels.severity[Math.floor(c.levels.severity.length / 2)];

  for (const { sheet, row, sheetModule, f } of rows) {
    const module = f.module || sheetModule;
    let tc = f.tcRef ? byCode.get(norm(f.tcRef)) : undefined;
    // An ID from another workspace: the case here with the same Module + Scenario, unlinked and Failed/Blocked ones first,
    // so repeated scenarios go to one case each.
    if (!tc && f.scenario) {
      const rank = (t: Row) => (linked.has(text(t.id)) ? 2 : 0) + (t.status === 'Failed' || t.status === 'Blocked' ? 0 : 1);
      tc = here.filter((t) => norm(t.module) === norm(module) && norm(t.scenario) === norm(f.scenario)).sort((a, b) => rank(a) - rank(b))[0];
    }
    const actual = f.actual || text(tc?.actual_result);
    const title = f.title ?? '';
    const why = [!title && 'Bug Title belum diisi', !actual && 'Actual Result belum diisi', title.length > BUG_TITLE_MAX && `Bug Title lebih dari ${BUG_TITLE_MAX} karakter`].filter(Boolean).join(', ');
    if (why) { bad.push({ sheet, row, why }); continue; }

    const p = tc ? tcPrefill(tc) : null;
    // Text equal to the test case's (a pre-filled template) counts as taken from it.
    const ownSteps = p && norm(f.steps) === norm(p.steps) ? '' : f.steps ?? '';
    const ownExpected = p && norm(f.expected) === norm(p.expected_result) ? '' : f.expected ?? '';
    const bugModule = module || text(tc?.module);
    const key = dupKey(tc?.id, bugModule, title);
    if (seen.has(key)) { plan.same++; continue; }
    seen.add(key);
    if (f.tcRef && !tc) unknownTc.add(f.tcRef);
    if (tc) linked.add(text(tc.id));

    // The server lets only an admin create a bug in another status than the first.
    const wanted = f.status ? c.statuses.find((s) => norm(s.name) === norm(f.status) || norm(s.code) === norm(f.status)) : undefined;
    const first = c.statuses[0]?.code ?? 'OPEN';
    const status = wanted && c.role === 'admin' ? wanted.code : first;
    if (wanted && wanted.code !== status) notes.add(`Status selain ${c.statuses[0]?.name ?? 'Open'} diabaikan: bug baru selalu mulai dari status pertama.`);
    const priority = allow('bugreport_priority') ? resolveLevel(c.levels.priority, f.priority)?.name ?? '' : '';
    if (f.priority && !priority) notes.add(allow('bugreport_priority') ? 'Priority yang tidak ada di master dikosongkan.' : 'Priority dikosongkan: diisi oleh PM.');
    const due = suggestDue(c.levels.priority, priority, reportDate);
    const severity = (f.severity && resolveLevel(c.levels.severity, f.severity)?.name) || midSeverity?.name || '';
    const assignee = f.assignee ? c.users.find((u) => norm(u) === norm(f.assignee)) ?? '' : '';
    if (f.assignee && !assignee) notes.add(`Assign ke "${f.assignee}" tidak dikenal, dikosongkan.`);

    plan.add.push({
      file_id: c.fileId, test_case_id: tc ? tc.id : null, module: bugModule, title, actual_result: actual, description: f.description ?? '',
      steps: ownSteps ? textToStepsHtml(ownSteps) : text(tc?.steps), expected_result: ownExpected || p?.expected_result || '',
      severity, priority, status_code: status, report_date: reportDate, tester: f.tester || c.email, assignee,
      environment: f.environment ?? '', platform: BUG_FORM.PLATFORMS.find((x) => norm(x) === norm(f.platform)) ?? '', browser: f.browser ?? '', device: f.device ?? '', build_version: f.build ?? '',
      attachments: f.attachments || p?.attachments || '',
      extra: JSON.stringify({ os: f.os ?? '', scenario: f.scenario || p?.scenario || '', preconditions: f.preconditions || p?.preconditions || '', testData: f.testData || p?.test_data || '',
        useTcSteps: !!(tc && !ownSteps && text(tc.steps)), useTcExpected: !!(tc && !ownExpected && p?.expected_result), ...(due ? { dueDate: due, dueDateBy: c.email } : {}) }),
    });
  }

  plan.failed = bad.length;
  // Row by row while that is readable, else one line per sheet.
  if (bad.length <= 5) plan.errors.push(...bad.map((b) => `${b.sheet} baris ${b.row}: ${b.why}`));
  else for (const s of new Set(bad.map((b) => b.sheet))) { const list = bad.filter((b) => b.sheet === s); plan.errors.push(`${s}: ${list.length} baris, ${[...new Set(list.map((b) => b.why))].join('; ')}`); }
  if (unknownTc.size) plan.errors.push(`Test Case ID tidak ditemukan (bug di-import tanpa link): ${[...unknownTc].slice(0, 5).join(', ')}${unknownTc.size > 5 ? ` +${unknownTc.size - 5}` : ''}`);
  plan.errors.push(...notes);
  return plan;
}

// All or nothing: rows already written are taken back when a later one fails.
export async function importBugs(ctx: Ctx, workspaceId: string | null, plan: BugImportPlan): Promise<number> {
  const done: string[] = [];
  try {
    for (const b of plan.add) {
      const row = await upsertRow(ctx, 'bugs', newId('bug'), b);
      done.push(String(row.id));
      if (b.assignee) await addEvent(ctx, String(row.id), 'assignment', { assignee: b.assignee, email: ctx.email });
    }
  } catch (e) {
    for (const id of done) await softDelete({ ...ctx, writeBlock: undefined }, 'bugs', id);
    throw e;
  }
  if (done.length) await logActivity(ctx, workspaceId, 'bugreport_create', `${done.length} bug report di-import${plan.same ? `, ${plan.same} data sama di-skip` : ''}${plan.failed ? `, ${plan.failed} gagal` : ''}`);
  return done.length;
}

const COLS: Col[] = [
  { key: 'tcRef', label: 'Test Case ID', width: 14 }, { key: 'module', label: 'Module', width: 16 }, { key: 'scenario', label: 'Scenario', width: 28 },
  { key: 'steps', label: 'Test Steps', width: 30 }, { key: 'expected', label: 'Expected Result', width: 26 }, { key: 'tester', label: 'Tester', width: 24 },
  { key: 'actual', label: 'Actual Result *', width: 28 }, { key: 'title', label: 'Bug Title *', width: 30 }, { key: 'description', label: 'Description', width: 28 },
  { key: 'severity', label: 'Severity', width: 12 }, { key: 'priority', label: 'Priority', width: 12 }, { key: 'assignee', label: 'Assign ke', width: 26 },
  { key: 'environment', label: 'Environment', width: 14 }, { key: 'platform', label: 'Platform', width: 14 }, { key: 'browser', label: 'Browser', width: 14 }, { key: 'os', label: 'OS', width: 14 },
  { key: 'device', label: 'Device', width: 16 }, { key: 'build', label: 'Build Version', width: 14 }, { key: 'attachments', label: 'Attachment', width: 30 },
];
const FROM_TC = ['tcRef', 'module', 'scenario', 'actual', 'title', 'severity', 'priority', 'assignee', 'attachments'];

/* With Failed/Blocked test cases that have no bug yet: one row each, filled in, so the tester only types the Bug Title
   (rows left without a title are not imported). Otherwise one sample row. */
export function bugTemplate(tcs: Row[], bugs: Row[], levels: Levels, canPriority: boolean): { wb: XLSX.WorkBook; fromTestcases: number } {
  const linked = new Set(bugs.map((b) => text(b.test_case_id)));
  const failed = tcs.filter((t) => (t.status === 'Failed' || t.status === 'Blocked') && !linked.has(text(t.id)));
  const cols = COLS.filter((c) => (!failed.length || FROM_TC.includes(c.key)) && (canPriority || c.key !== 'priority'));
  const mid = levels.severity.find((l) => l.code === 'MEDIUM')?.name ?? '';
  const rows: Record<string, string>[] = failed.length
    ? failed.map((t) => { const p = tcPrefill(t); return { tcRef: text(t.code), module: p.module, scenario: p.scenario, actual: p.actual_result, title: '', severity: mid, priority: '', assignee: '', attachments: p.attachments }; })
    : [{ module: 'Login', scenario: 'Login dengan kredensial valid', steps: '1. Buka halaman login\n2. Isi email & password\n3. Klik Login', expected: 'User masuk ke Dashboard', actual: 'Muncul error "Invalid credentials"',
      title: 'Login gagal dengan password valid', description: 'User tidak bisa login walau kredensial benar', severity: levels.severity[1]?.name ?? '', priority: levels.priority[1]?.name ?? '', platform: 'Web', browser: 'Chrome 126', os: 'Android 14', build: 'v1.2.3' }];
  const wb = XLSX.utils.book_new(), used = new Set<string>(), byModule = new Map<string, Record<string, string>[]>();
  for (const r of rows) { const k = failed.length ? r.module || 'Tanpa Module' : 'Template'; byModule.set(k, [...(byModule.get(k) ?? []), r]); }
  byModule.forEach((list, name) => {
    const ws = XLSX.utils.aoa_to_sheet([cols.map((c) => c.label), ...list.map((r) => cols.map((c) => r[c.key] ?? ''))]);
    ws['!cols'] = cols.map((c) => ({ wch: c.width ?? 12 }));
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName(name, used));
  });
  return { wb, fromTestcases: failed.length };
}
