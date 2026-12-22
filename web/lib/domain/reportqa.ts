/* Report QA: what each QA did in a date range, read back from the Activity Log labels. Both generations of labels are
   understood: the ones this app writes and the ones migrated from the legacy app. The module comes from the current test
   case or bug with that code (or, for a row logged before it had a number, that id or title). Days are WIB. */
import { wibDay } from './metrics';
import { userName } from './notifications';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

export type QaKind = 'create' | 'edit' | 'run' | 'approve' | 'reject' | 'bug' | 'bugStatus';
export const KIND_LABEL: Record<QaKind, string> = {
  create: 'Buat Test Case', edit: 'Edit Test Case', run: 'Run Test Case', approve: 'Approve', reject: 'Reject / Dikembalikan', bug: 'Bug Dibuat', bugStatus: 'Update Status Bug',
};
export const NO_MODULE = '(tanpa module)';

export interface Parsed { kind: QaKind; code?: string; title?: string; count?: number; status?: string }

const RULES: [RegExp, (m: RegExpExecArray) => Parsed][] = [
  [/^Test Case "(.*)" dibuat$/, (m) => ({ kind: 'create', title: m[1] })],
  [/^Test Case (\S+) dibuat$/, (m) => ({ kind: 'create', code: m[1] })],
  [/^(\d+) (?:test case di-import|Test Case digenerate via AI)/i, (m) => ({ kind: 'create', count: +m[1] })],
  [/^Import dari \d+ sheet: (\d+) baru/, (m) => ({ kind: 'create', count: +m[1] })],
  [/^Test Case (\S+) (?:diperbarui|diubah)$/, (m) => ({ kind: 'edit', code: m[1] })],
  [/^(\d+) test case diperbarui dari import/, (m) => ({ kind: 'edit', count: +m[1] })],
  [/^Test Case (\S+) di-approve$/, (m) => ({ kind: 'approve', code: m[1] })],
  [/^(\d+) test case di-approve/, (m) => ({ kind: 'approve', count: +m[1] })],
  [/^Test Case (\S+) (?:di-reject|dikembalikan ke vendor)/, (m) => ({ kind: 'reject', code: m[1] })],
  [/^(\d+) test case (?:di-reject|dikembalikan ke vendor)/, (m) => ({ kind: 'reject', count: +m[1] })],
  [/^Test Case (\S+) status diubah dari \S+ ke (\S+) \(Run\)$/, (m) => ({ kind: 'run', code: m[1], status: m[2] })],
  [/^Test Case (\S+) evidence diubah \(Run\)$/, (m) => ({ kind: 'run', code: m[1] })], // same result again, new evidence
  [/^(\d+) test case status diubah menjadi (\S+) \(bulk\)/, (m) => ({ kind: 'run', count: +m[1], status: m[2] })],
  [/^Bug "(.*)" dibuat$/, (m) => ({ kind: 'bug', title: m[1] })],
  [/^Bug (\S+) dibuat( dari draft)?$/, (m) => ({ kind: 'bug', code: m[1] })],
  [/^(\d+) bug report di-import/, (m) => ({ kind: 'bug', count: +m[1] })],
  [/^Bug (\S+) (?:status diubah dari|diperbarui \(status)/, (m) => ({ kind: 'bugStatus', code: m[1] })],
  [/^(\d+) bug status diubah menjadi .+? \(bulk\)/, (m) => ({ kind: 'bugStatus', count: +m[1] })],
];
// One label -> what was done, or null when it is not QA work (a login, a rename, an automatic pass).
export function parseLabel(label: string): Parsed | null {
  for (const [re, make] of RULES) { const m = re.exec(label); if (m) return make(m); }
  return null;
}
// An import can add and update rows in one line; both halves count.
function parseAll(label: string): Parsed[] {
  const p = parseLabel(label);
  const m = /^Import dari \d+ sheet: (\d+) baru, (\d+) diperbarui/.exec(label);
  if (!m) return p ? [p] : [];
  return [{ kind: 'create' as const, count: +m[1] }, { kind: 'edit' as const, count: +m[2] }].filter((x) => x.count);
}

export type Counts = Record<QaKind | 'passed' | 'failed' | 'blocked' | 'retest', number>;
const blank = (): Counts => ({ create: 0, edit: 0, run: 0, passed: 0, failed: 0, blocked: 0, retest: 0, approve: 0, reject: 0, bug: 0, bugStatus: 0 });
// Every action once. Passed/Failed/... break `run` down, so they are not added again.
export const work = (m: Counts): number => m.create + m.edit + m.run + m.approve + m.reject + m.bug + m.bugStatus;
const STATUS_KEY: Record<string, 'passed' | 'failed' | 'blocked' | 'retest'> = { Passed: 'passed', Failed: 'failed', Blocked: 'blocked', Retest: 'retest' };

export interface QaFilter { fileId: string; user: string; dateFrom: string; dateTo: string }
export interface QaItem { id: string; workspaceId: string | null; code: string | null; title: string; module: string; fileId: string; status?: string }
export interface QaRow { at: string; user: string; kind: QaKind; module: string; label: string }
export interface QaReport { total: Counts; modules: [string, Counts][]; users: [string, Counts][]; rows: QaRow[] }

// `log` rows are activity_log rows already limited to the workspace.
export function buildQa(log: Rec[], tcs: QaItem[], bugs: QaItem[], f: QaFilter): QaReport {
  // Codes and titles are unique per workspace at most, so the line's own workspace is asked first. Then the internal id (a
  // row logged before it had a number), then any workspace (work on a shared file is logged under the user's own one).
  // With a file filter, a line about anything outside that file (or with no code) is skipped.
  const index = (list: QaItem[]) => {
    const by = new Map<string, QaItem[]>();
    const put = (key: string, x: QaItem) => { const l = by.get(key); if (l) l.push(x); else by.set(key, [x]); };
    const key = (...parts: unknown[]) => JSON.stringify(parts);
    for (const x of list) {
      put(key('id', x.id), x);
      for (const [k, v] of [['code', x.code], ['title', x.title]]) if (v) { put(key(k, v), x); put(key(k, v, x.workspaceId ?? null), x); }
    }
    return (p: Parsed, ws: unknown): QaItem | undefined => {
      const [k, v] = p.code ? ['code', p.code] : ['title', p.title];
      const hits = by.get(key(k, v, ws ?? null)) ?? (p.code ? by.get(key('id', v)) : undefined) ?? by.get(key(k, v));
      return f.fileId ? hits?.find((x) => x.fileId === f.fileId) : hits?.[0];
    };
  };
  const findTc = index(tcs), findBug = index(bugs);
  const total = blank(), modules = new Map<string, Counts>(), users = new Map<string, Counts>();
  const bucket = (m: Map<string, Counts>, k: string) => { let c = m.get(k); if (!c) m.set(k, (c = blank())); return c; };
  const add = (module: string, user: string, kind: QaKind, n: number, status?: string) => {
    for (const c of [total, bucket(modules, module), bucket(users, user)]) {
      c[kind] += n;
      const k = kind === 'run' && status ? STATUS_KEY[status] : undefined;
      if (k) c[k] += n;
    }
  };

  const latest = new Map<string, { kind: QaKind; module: string; user: string; status?: string }>(); // run or edited three times counts once, with the last result
  const rows: QaRow[] = [];
  const seen = log.filter((e) => {
    const day = wibDay(String(e.ts ?? ''));
    return (!f.user || e.actor_email === f.user) && (!f.dateFrom || day >= f.dateFrom) && (!f.dateTo || day <= f.dateTo);
  }).sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  for (const e of seen) for (const p of parseAll(String(e.label ?? ''))) {
    const item = (p.kind === 'bug' || p.kind === 'bugStatus' ? findBug : findTc)(p, e.workspace_id);
    if (f.fileId && !item) continue;
    const module = item?.module || NO_MODULE, user = String(e.actor_email || '-');
    rows.push({ at: String(e.ts), user, kind: p.kind, module, label: String(e.label) });
    if ((p.kind === 'run' || p.kind === 'edit') && p.code) latest.set(`${p.kind}|${user}|${item?.id ?? `${e.workspace_id ?? ''}|${p.code}`}`, { kind: p.kind, module, user, status: p.status ?? item?.status });
    else add(module, user, p.kind, p.count ?? 1, p.status);
  }
  latest.forEach((r) => add(r.module, r.user, r.kind, 1, r.status));

  const sorted = (m: Map<string, Counts>) => [...m].sort((a, b) => work(b[1]) - work(a[1]) || a[0].localeCompare(b[0]));
  return { total, modules: sorted(modules), users: sorted(users), rows };
}

// "Login (10), Checkout (5), +3 lainnya"
function topList(list: [string, Counts][], key: keyof Counts, max = 5): string {
  const hit = list.filter(([, m]) => m[key]);
  return [...hit.slice(0, max).map(([name, m]) => `${name} (${m[key]})`), ...(hit.length > max ? [`+${hit.length - max} lainnya`] : [])].join(', ');
}

// Plain sentences for a manager; the page, the copied text and both exports use the same ones.
export function summaryLines({ total: t, modules }: Pick<QaReport, 'total' | 'modules'>): string[] {
  const out: string[] = [];
  if (work(t)) out.push(`Total ${work(t)} aktivitas: ${t.create} test case dibuat, ${t.edit} test case diedit, ${t.run} run test case, ${t.approve} approve, ${t.reject} reject, ${t.bug} bug dibuat, ${t.bugStatus} update bug.`);
  if (t.create) out.push(`Membuat ${t.create} test case baru: ${topList(modules, 'create')}.`);
  if (t.edit) out.push(`Mengedit ${t.edit} test case: ${topList(modules, 'edit')}.`);
  if (t.run) {
    const res = ([['Passed', t.passed], ['Failed', t.failed], ['Blocked', t.blocked], ['Retest', t.retest]] as const).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(', ');
    out.push(`Menjalankan ${t.run} test case di ${modules.filter(([, m]) => m.run).length} module${res ? `: ${res}` : ''} (pass rate ${Math.round((t.passed / t.run) * 100)}%).`);
    out.push(`Module: ${topList(modules, 'run')}.`);
  }
  if (t.approve || t.reject) out.push(`Validasi hasil testing: ${t.approve} approved, ${t.reject} rejected / dikembalikan.`);
  if (t.bug) out.push(`Membuat ${t.bug} bug baru: ${topList(modules, 'bug')}.`);
  if (t.bugStatus) out.push(`Memperbarui status ${t.bugStatus} bug.`);
  return out.length ? out : ['Tidak ada aktivitas QA tercatat pada rentang ini.'];
}

const COLS: [keyof Counts, string][] = [['create', 'TC Dibuat'], ['edit', 'TC Diedit'], ['run', 'Run'], ['passed', 'Passed'], ['failed', 'Failed'], ['blocked', 'Blocked'], ['retest', 'Retest'],
  ['approve', 'Approved'], ['reject', 'Rejected'], ['bug', 'Bug Dibuat'], ['bugStatus', 'Update Bug']];
export interface QaTable { head: string[]; body: (string | number)[][]; foot: (string | number)[] }
// Columns that are 0 everywhere are dropped.
export function tableData(first: string, list: [string, Counts][]): QaTable {
  const cols = COLS.filter(([k]) => list.some(([, m]) => m[k]));
  const sum = (fn: (m: Counts) => number) => list.reduce((s, [, m]) => s + fn(m), 0);
  return { head: [first, ...cols.map(([, l]) => l), 'Total Aktivitas'], body: list.map(([name, m]) => [name, ...cols.map(([k]) => m[k]), work(m)]), foot: ['Total', ...cols.map(([k]) => sum((m) => m[k])), sum(work)] };
}

// For a chat message.
export function plainText(r: QaReport, who: string, scope: string, everyone: boolean): string {
  const out = [`*Report QA: ${who}*`, scope, '', ...summaryLines(r).map((l) => `• ${l}`)];
  if (everyone && r.users.length > 1) {
    out.push('', 'Per QA:', ...r.users.map(([e, m]) => `• ${userName(e)}: total ${work(m)} (buat TC ${m.create}, edit TC ${m.edit}, run ${m.run}, Passed ${m.passed}, Failed ${m.failed}, approve ${m.approve}, reject ${m.reject}, bug ${m.bug}, update bug ${m.bugStatus})`));
  }
  return out.join('\n');
}
