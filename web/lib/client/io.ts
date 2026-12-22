// Import and export of test cases and bugs (Excel/CSV through SheetJS), plus the JSON backup of the local database.
// Columns, headers and the import rules follow qa-app/js/{testcase,bugreport,import,export}.js; row mapping is pure so it is unit tested.
import * as XLSX from 'xlsx';
import type { Db, Row } from '../db-types';
import { TC_IMPORT } from '../domain/forms';
import { wibToday } from '../domain/metrics';
import { stepsHtmlToText, textToStepsHtml } from '../domain/steps';
import { TABLES, type SyncedTable } from '../../db/tables';
import { addTcEvent, createTestcase, logActivity, softDelete, upsertRow, type Ctx } from './repo';
import { COURT_LABEL, STATE_LABEL, deriveReview, eventTime, type TcEvent } from '../domain/review';
import { TC_STATUSES, TC_TYPES } from './testcase-model';
import { bugCodeOf, reportDay } from './bug-model';

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

export interface Col { key: string; label: string; width?: number; list?: string[] }

// BugRail Key (the internal id) makes a re-import update the same row even after Module/Scenario text is edited in Excel.
// The review columns are read-only on import: decisions are made in the app, where they are logged.
export const REVIEW_COLUMNS: Col[] = [
  { key: 'review', label: 'Review', width: 18 }, { key: 'court', label: 'Court', width: 12 },
  { key: 'reviewed_by', label: 'Reviewed By', width: 22 }, { key: 'reviewed_at', label: 'Reviewed At', width: 20 }, { key: 'review_reason', label: 'Review Reason', width: 24 },
];
export const TC_COLUMNS: Col[] = [
  { key: 'id', label: 'BugRail Key', width: 24 },
  { key: 'code', label: 'Test Case ID', width: 14 }, { key: 'module', label: 'Module', width: 16 }, { key: 'role_user', label: 'Role User', width: 14 },
  { key: 'scenario', label: 'Scenario', width: 30 }, { key: 'test_case', label: 'Test Case', width: 30 }, { key: 'preconditions', label: 'Pre Kondisi', width: 24 },
  { key: 'steps', label: 'Test Step', width: 30 }, { key: 'test_data', label: 'Test Data', width: 24 }, { key: 'type_test', label: 'Type Test', width: 12, list: TC_TYPES },
  { key: 'expected_result', label: 'Expected Result', width: 26 }, { key: 'actual_result', label: 'Actual Result', width: 26 }, { key: 'status', label: 'Status', width: 12, list: TC_STATUSES },
  { key: 'evidence', label: 'Evidence', width: 26 }, { key: 'execution_date', label: 'Execution Date', width: 14 },
];

export const BUG_COLUMNS: Col[] = [
  { key: 'code', label: 'Bug ID' }, { key: 'test_case', label: 'Test Case ID' }, { key: 'module', label: 'Module' }, { key: 'scenario', label: 'Scenario' },
  { key: 'title', label: 'Bug Title' }, { key: 'preconditions', label: 'Pre-condition' }, { key: 'test_data', label: 'Test Data' },
  { key: 'description', label: 'Impact / Catatan Tambahan' }, { key: 'expected_result', label: 'Expected Result' }, { key: 'actual_result', label: 'Actual Result' },
  { key: 'severity', label: 'Severity' }, { key: 'priority', label: 'Priority' }, { key: 'due', label: 'Due Date' }, { key: 'status', label: 'Status' }, { key: 'tester', label: 'Tester' }, { key: 'assignee', label: 'Assign ke' },
  { key: 'date', label: 'Date' }, { key: 'environment', label: 'Environment' }, { key: 'platform', label: 'Platform' }, { key: 'browser', label: 'Browser' },
  { key: 'os', label: 'OS' }, { key: 'device', label: 'Device' }, { key: 'attachments', label: 'Attachment' }, { key: 'build_version', label: 'Build Version' },
];

// <Workspace>_<File>_<kind>_<date>.<ext>, safe on every file system.
export function exportFileName(workspace: string, file: string, kind: string, ext: string, now = Date.now()): string {
  const clean = (v: string) => v.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
  return [clean(workspace), clean(file || 'Semua File'), kind, wibToday(now)].filter(Boolean).join('_') + `.${ext}`;
}

// Legacy arrayToCSV: every cell quoted, quotes doubled, CRLF between lines.
export function arrayToCSV(rows: Record<string, unknown>[], cols: Col[]): string {
  // A cell that starts like a formula would run in Excel or Sheets: a leading ' makes it text.
  const safe = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
  const line = (cells: string[]) => cells.map((v) => `"${safe(v).replace(/"/g, '""')}"`).join(',');
  return [cols.map((c) => safe(c.label)).join(','), ...rows.map((r) => line(cols.map((c) => text(r[c.key]))))].join('\r\n');
}

const extra = (r: Row): Record<string, unknown> => { try { return r.extra ? JSON.parse(String(r.extra)) : {}; } catch { return {}; } };

// Rows ready for a sheet: steps as plain text, custom fields as extra columns, numbering restarting per call.
export function tcExportRows(tcs: Row[], fieldLabels: string[], events: TcEvent[] = []): Record<string, unknown>[] {
  const by = new Map<string, TcEvent[]>();
  for (const e of events) by.set(e.testcase_id, [...(by.get(e.testcase_id) ?? []), e]);
  return tcs.map((t, i) => {
    let custom: Record<string, unknown> = {};
    try { custom = t.custom_fields ? JSON.parse(String(t.custom_fields)) : {}; } catch { /* a bad blob exports as empty */ }
    const v = deriveReview(by.get(String(t.id)) ?? []);
    const r = v.lastReview;
    return {
      no: i + 1, ...t, ...Object.fromEntries(fieldLabels.map((l) => [l, custom[l] ?? ''])), steps: stepsHtmlToText(text(t.steps)),
      review: STATE_LABEL[v.state], court: COURT_LABEL[v.court], reviewed_by: r?.email ?? '', reviewed_at: r ? eventTime(r) : '', review_reason: r?.reason ?? '',
    };
  });
}
export const tcExportColumns = (fieldLabels: string[]): Col[] => [{ key: 'no', label: 'No' }, ...TC_COLUMNS, ...fieldLabels.map((l) => ({ key: l, label: l })), ...REVIEW_COLUMNS];

export function bugExportRows(bugs: Row[], tcLabel: (id: unknown) => string, statusLabel: (code: unknown) => string): Record<string, unknown>[] {
  return bugs.map((b) => {
    const x = extra(b);
    return { ...b, ...x, test_data: text(x.testData), due: text(x.dueDate).replace('T', ' '), code: bugCodeOf(b), test_case: tcLabel(b.test_case_id), status: statusLabel(b.status_code), date: reportDay(b) };
  });
}

export const safeSheetName = (name: string, used: Set<string>): string => {
  let base = (name.replace(/[\\/?*[\]:]/g, ' ').trim() || 'Sheet').slice(0, 31), n = 2, out = base;
  while (used.has(out.toLowerCase())) { const suffix = `_${n++}`; out = base.slice(0, 31 - suffix.length) + suffix; }
  used.add(out.toLowerCase());
  return out;
};

// One sheet per module, as the legacy export did.
export function tcWorkbook(rows: Record<string, unknown>[], cols: Col[]): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  const byModule = new Map<string, Record<string, unknown>[]>();
  rows.forEach((r) => { const k = text(r.module) || 'Tanpa Module'; byModule.set(k, [...(byModule.get(k) ?? []), r]); });
  byModule.forEach((list, name) => {
    const aoa = [cols.map((c) => c.label), ...list.map((r, i) => cols.map((c) => (c.key === 'no' ? i + 1 : text(r[c.key]))))];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = cols.map((c) => ({ wch: c.width ?? 12 }));
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName(name, used));
  });
  if (!byModule.size) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([cols.map((c) => c.label)]), 'Test Cases');
  return wb;
}

// Plain sheets from ready rows; numbers stay numbers.
export function sheetsWorkbook(sheets: { name: string; cols: Col[]; rows: Record<string, unknown>[] }[]): XLSX.WorkBook {
  const wb = XLSX.utils.book_new(), used = new Set<string>();
  for (const s of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([s.cols.map((c) => c.label), ...s.rows.map((r) => s.cols.map((c) => (typeof r[c.key] === 'number' ? r[c.key] : text(r[c.key]))))]), safeSheetName(s.name, used));
  return wb;
}

export function bugWorkbook(rows: Record<string, unknown>[]): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([BUG_COLUMNS.map((c) => c.label), ...rows.map((r) => BUG_COLUMNS.map((c) => text(r[c.key])))]), 'Bug Reports');
  return wb;
}

// The import template: a header row (Module and Scenario marked *) and one sample row.
export function templateWorkbook(): XLSX.WorkBook {
  const cols = TC_COLUMNS.filter((c) => c.key !== 'code' && c.key !== 'id').map((c) => (['module', 'scenario'].includes(c.key) ? { ...c, label: `${c.label} *` } : c));
  const sample: Record<string, string> = {
    module: 'Login', role_user: 'Customer', scenario: 'Login dengan kredensial valid', test_case: 'Verifikasi login sukses dengan email & password valid', preconditions: 'User terdaftar',
    steps: '1. Buka app\n2. Input email/password\n3. Klik Login', test_data: 'email: user@test.com / password: Test1234', type_test: 'Positive', expected_result: 'User masuk ke Dashboard',
  };
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([cols.map((c) => c.label), cols.map((c) => sample[c.key] ?? '')]);
  ws['!cols'] = cols.map((c) => ({ wch: c.width ?? 12 }));
  XLSX.utils.book_append_sheet(wb, ws, 'Template');
  return wb;
}

export const workbookBytes = (wb: XLSX.WorkBook): Uint8Array<ArrayBuffer> => new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);

export interface ParsedImport { rows: Record<string, string>[]; errors: string[]; sheetsUsed: number; unknown: string[] }

// An evidence cell is often a caption with a hyperlink ("Bukti 1"): keep the address, or the link is lost.
export function linkCells(ws: XLSX.WorkSheet): void {
  for (const [ref, cell] of Object.entries(ws) as [string, XLSX.CellObject][]) {
    const url = ref[0] === '!' ? '' : cell?.l?.Target ?? '';
    if (/^https?:/i.test(url) && !String(cell.v ?? '').includes(url)) { cell.v = /^https?:/i.test(String(cell.v ?? '')) || !cell.v ? url : `${cell.v}\n${url}`; cell.t = 's'; delete cell.w; }
  }
}

// Reads every sheet (the export writes one per module). A row with no Module takes the sheet name, unless it is a generic one.
export function parseImport(data: ArrayBuffer | Uint8Array): ParsedImport {
  const wb = XLSX.read(data, { type: 'array' });
  for (const name of wb.SheetNames) linkCells(wb.Sheets[name]);
  const sheets = wb.SheetNames.map((name) => {
    const sheetModule = /^(sheet\s*\d*|template)$/i.test(name.trim()) ? '' : name.trim();
    return TC_IMPORT.parseSheet(name, XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '', blankrows: false }) as Record<string, unknown>[], sheetModule, TC_TYPES, TC_STATUSES);
  });
  return { rows: sheets.flatMap((s) => s.rows), errors: sheets.flatMap((s) => s.errors), sheetsUsed: sheets.filter((s) => s.rows.length).length, unknown: [...new Set(sheets.flatMap((s) => s.unknown))] };
}

/* What an import would do, without writing: the dry-run the screen shows before anything is saved.
   A row matches an existing test case in this file by BugRail Key, else Test Case ID, else Module+Scenario+Test Case text.
   A row carrying a key that is not in this file is a conflict, never a new row (it came from another file or was deleted).
   Updates never blank a field (empty cells keep the stored value) and a status other than Open needs evidence. */
export interface ImportPlan {
  add: Record<string, string>[]; update: { id: string; patch: Row }[]; same: number;
  conflicts: string[]; warnings: string[];
}
const IMPORT_COLS: [string, string][] = [
  ['roleUser', 'role_user'], ['scenario', 'scenario'], ['testCase', 'test_case'], ['preconditions', 'preconditions'], ['testData', 'test_data'],
  ['expectedResult', 'expected_result'], ['actualResult', 'actual_result'], ['evidence', 'evidence'], ['typeTest', 'type_test'], ['module', 'module'],
];
const norm = (v: unknown) => text(v).replace(/[ \t]*\r?\n[ \t]*/g, '\n').trim();
const tripleKey = (m: unknown, s: unknown, t: unknown) => [m, s, t].map((v) => text(v).trim().replace(/\s+/g, ' ').toLowerCase()).join('|');

export function planImport(rows: Record<string, string>[], existing: Row[]): ImportPlan {
  const byId = new Map(existing.map((t) => [String(t.id), t]));
  const byCode = new Map(existing.filter((t) => t.code).map((t) => [String(t.code).toLowerCase(), t]));
  const byText = new Map(existing.map((t) => [tripleKey(t.module, t.scenario, t.test_case), t]));
  const plan: ImportPlan = { add: [], update: [], same: 0, conflicts: [], warnings: [] };
  const seen = new Set<string>();
  rows.forEach((r) => {
    const label = `${r.code || r.testCase || '-'} (${r.module} / ${r.scenario})`;
    let tc: Row | undefined;
    if (r.key) { tc = byId.get(r.key); if (!tc) { plan.conflicts.push(`${label}: BugRail Key ${r.key} tidak ada di file ini`); return; } }
    tc ??= (r.code ? byCode.get(r.code.toLowerCase()) : undefined) ?? byText.get(tripleKey(r.module, r.scenario, r.testCase));
    const ident = tc ? String(tc.id) : `new:${tripleKey(r.module, r.scenario, r.testCase)}`;
    if (seen.has(ident)) { plan.warnings.push(`${label}: baris dobel di file, hanya baris pertama yang dipakai`); return; }
    seen.add(ident);
    if (!tc) {
      const add = { ...r };
      if (add.status && add.status !== 'Open' && !text(add.evidence).trim()) { plan.warnings.push(`${label}: status ${add.status} tanpa evidence, disimpan sebagai Open`); add.status = 'Open'; }
      plan.add.push(add);
      return;
    }
    const patch: Row = {};
    for (const [from, to] of IMPORT_COLS) if (r[from] && norm(r[from]) !== norm(tc[to])) patch[to] = r[from];
    if (r.steps && norm(r.steps) !== norm(stepsHtmlToText(text(tc.steps)))) patch.steps = textToStepsHtml(r.steps);
    const evidence = text(patch.evidence ?? tc.evidence);
    if (r.status && r.status !== 'Open' && r.status !== tc.status) {
      if (evidence.trim()) patch.status = r.status;
      else plan.warnings.push(`${label}: status ${r.status} diabaikan, evidence kosong`);
    }
    if (Object.keys(patch).length) plan.update.push({ id: String(tc.id), patch }); else plan.same++;
  });
  return plan;
}

export const planSummary = (p: ImportPlan) =>
  `${p.add.length} baru, ${p.update.length} diperbarui, ${p.same} sama${p.conflicts.length ? `, ${p.conflicts.length} konflik` : ''}${p.warnings.length ? `, ${p.warnings.length} peringatan` : ''}`;

// Nothing is written unless the whole file is valid and conflict-free. New rows get no code: the server numbers them on push.
// Returns the number of rows added or updated.
export async function importTestcases(ctx: Ctx, fileId: string, parsed: ParsedImport, plan?: ImportPlan): Promise<number> {
  if (parsed.errors.length) throw new Error(parsed.errors.slice(0, 8).join('\n'));
  if (!parsed.rows.length) throw new Error('Tidak ada test case di file.');
  const p = plan ?? planImport(parsed.rows, (await ctx.db.all('SELECT * FROM testcases WHERE file_id = ? AND deleted_at IS NULL', fileId)) as Row[]);
  if (p.conflicts.length) throw new Error(p.conflicts.slice(0, 8).join('\n'));
  const ws = ((await ctx.db.get('SELECT workspace_id FROM files WHERE id = ?', fileId)) as Row | undefined)?.workspace_id as string | null ?? null;
  const blocked = ctx.writeBlock?.();
  if (blocked) throw new Error(blocked);
  const created: string[] = [];
  try {
    for (const r of p.add) {
      const row = await createTestcase(ctx, fileId, {
      module: r.module, role_user: r.roleUser || '', scenario: r.scenario, test_case: r.testCase || '', preconditions: r.preconditions || '',
      steps: textToStepsHtml(r.steps || ''), test_data: r.testData || '', expected_result: r.expectedResult || '', actual_result: r.actualResult || '',
      evidence: r.evidence || '', status: r.status || 'Open', type_test: r.typeTest || 'Positive', execution_date: r.status && r.status !== 'Open' ? wibToday() : '',
      });
      created.push(String(row.id));
      if (r.status && r.status !== 'Open') await addTcEvent(ctx, String(row.id), 'run', { status: r.status, evidence: r.evidence || '' });
    }
    for (const u of p.update) {
      const ran = !!(u.patch.status || u.patch.evidence);
      await upsertRow(ctx, 'testcases', u.id, ran ? { ...u.patch, execution_date: wibToday() } : u.patch);
      // A changed result from Excel is a run like any other: it re-opens review if the case was already decided.
      if (ran) {
        const cur = (await ctx.db.get('SELECT status, evidence FROM testcases WHERE id = ?', u.id)) as Row;
        if (cur.status !== 'Open') await addTcEvent(ctx, u.id, 'run', { status: cur.status, evidence: cur.evidence ?? '' });
      }
    }
  } catch (e) {
    const stuck: string[] = [];
    for (const id of created) await softDelete({ ...ctx, writeBlock: undefined }, 'testcases', id).catch(() => { stuck.push(id); }); // the block that stopped the import must not stop its undo
    throw stuck.length ? new Error(`${(e as Error).message} (gagal membatalkan ${stuck.length} baris yang sudah tertulis: ${stuck.join(', ')})`) : e;
  }
  await logActivity(ctx, ws, 'testcase_create', `Import dari ${parsed.sheetsUsed} sheet: ${planSummary(p)}`);
  return p.add.length + p.update.length;
}

// JSON backup of this device's copy of the synced tables. Restore upserts by id with fresh clocks, so it merges into what is there.
export const BACKUP_TABLES: SyncedTable[] = ['files', 'file_shares', 'testcases', 'bugs', 'bug_events', 'bug_status_master', 'custom_field_defs', 'bug_levels', 'scope_items', 'tc_events', 'activity_log'];
export interface Backup { app: 'bugrail'; version: 1; exportedAt: string; tables: Record<string, Row[]> }

export async function makeBackup(db: Db): Promise<Backup> {
  const tables: Record<string, Row[]> = {};
  for (const t of BACKUP_TABLES) tables[t] = (await db.all(`SELECT * FROM ${t} WHERE ${TABLES[t].kind === 'insert-only' ? '1' : 'deleted_at IS NULL'}`)) as Row[];
  return { app: 'bugrail', version: 1, exportedAt: new Date().toISOString(), tables };
}

// Local-only columns (sync cursor, clocks) are dropped: restored rows are new local writes and the server numbers and orders them.
const LOCAL_COLS = new Set(['server_seq', 'hlc', 'status_hlc', 'updated_by', 'deleted_at']);
export function parseBackup(raw: string): Backup {
  let data: Backup;
  try { data = JSON.parse(raw); } catch { throw new Error('File bukan JSON yang valid.'); }
  if (!data || data.app !== 'bugrail' || data.version !== 1 || typeof data.tables !== 'object') throw new Error('File bukan backup BugRail.');
  return data;
}
/* History tables are insert-only: a row that is already here cannot change, and the server refuses one written under someone
   else's name. Those are counted as skipped instead of coming back later as refused changes. */
export async function restoreBackup(ctx: Ctx, b: Backup): Promise<{ written: number; skipped: number }> {
  let written = 0, skipped = 0;
  for (const t of BACKUP_TABLES) {
    for (const row of b.tables[t] ?? []) {
      if (typeof row.id !== 'string') continue;
      if (TABLES[t].kind === 'insert-only' && (String(row.email ?? row.actor_email ?? '').toLowerCase() !== ctx.email.toLowerCase() || (await ctx.db.get(`SELECT id FROM ${t} WHERE id = ?`, row.id)))) { skipped++; continue; }
      const patch: Row = {};
      for (const [k, v] of Object.entries(row)) if (!LOCAL_COLS.has(k) && k !== 'id') patch[k] = v;
      // A restored bug or test case keeps its code only through the server; clearing it makes the next push number it.
      if (t === 'bugs' || t === 'testcases') delete patch.code;
      await upsertRow(ctx, t, row.id, patch);
      written++;
    }
  }
  return { written, skipped };
}
