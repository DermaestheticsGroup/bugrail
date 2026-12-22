// What a correct migration exports for a legacy dump: the source with every intentional change applied, so the result can be
// compared exactly. Kept apart from transformKv on purpose: a mistake there must show up as a difference here.
import { DEFAULT_ROLES, DEFAULT_ROLE_PERMISSIONS } from '../domain/auth';
import { dedupeCodes } from '../domain/ids';
import { DEFAULT_LEVELS, LEVEL_KINDS, levelName, type Level, type LevelKind } from '../domain/levels';
import { DEFAULT_FILE_ID, DEFAULT_STATUS_MASTER, INTERNAL_WS_ID, LEVEL_SETTING, statusCodeFromName, type KvBlobs, type Rec } from './kv';

// Stands for the temporary password the export makes up for a user who had none.
export const NO_PASSWORD = '(none)';

const byOrder = (a: { order: number }, b: { order: number }) => a.order - b.order;
const filled = (v: unknown): v is Rec[] => Array.isArray(v) && v.length > 0;

export function expectedKv(source: KvBlobs): KvBlobs {
  const kv = structuredClone(source);
  const files = kv.qa_files ?? [], testcases = kv.qa_testcases ?? [], bugs = kv.qa_bugs ?? [], settings: Rec = kv.qa_settings ?? {};

  // Rows without a file go to the Default file.
  const orphans = [...testcases, ...bugs].filter((r) => !r.fileId);
  if (orphans.length && !files.some((f) => f.id === DEFAULT_FILE_ID)) files.unshift({ id: DEFAULT_FILE_ID, name: 'Default' });
  for (const r of orphans) r.fileId = DEFAULT_FILE_ID;

  for (const t of testcases) if (t.status === 'Not Run') t.status = 'Open';

  const levels = Object.fromEntries(LEVEL_KINDS.map((kind) => {
    const saved = settings[LEVEL_SETTING[kind]];
    return [kind, filled(saved)
      ? saved.map((l, i) => ({ code: String(l.code), name: String(l.name ?? l.code), order: Number(l.order ?? i + 1), slaHours: Number(l.slaHours || Number(l.slaDays || 0) * 24) }))
      : DEFAULT_LEVELS[kind]];
  })) as Record<LevelKind, Level[]>;
  for (const kind of LEVEL_KINDS) settings[LEVEL_SETTING[kind]] = [...levels[kind]].sort(byOrder).map((l) => ({ ...l, slaHours: l.slaHours || undefined }));
  for (const b of bugs) if (typeof b.priority === 'string') b.priority = levelName(levels.priority, b.priority);

  // A number used twice in a workspace stays with its first holder.
  const wsOf = new Map(files.map((f) => [String(f.id), String(f.workspaceId || INTERNAL_WS_ID)]));
  for (const rows of [bugs, testcases]) {
    const coded = rows.filter((r) => typeof r.code === 'string') as { id: string; code: string; fileId?: unknown }[];
    dedupeCodes(coded, (r) => wsOf.get(String(r.fileId)) ?? '?');
  }

  // Status names in use that the master lacks are appended to it, in the order the bugs mention them.
  const master = (filled(settings.bugStatusMaster) ? settings.bugStatusMaster : (DEFAULT_STATUS_MASTER as Rec[]))
    .map((s, i) => ({ code: String(s.code), name: String(s.name ?? s.code), color: typeof s.color === 'string' ? s.color : undefined, order: Number(s.order ?? i + 1) }));
  for (const name of bugs.flatMap((b) => [b.status, ...(b.activity ?? []).flatMap((e: Rec) => [e?.from, e?.to])])) {
    if (typeof name !== 'string' || !name || master.some((s) => s.name === name)) continue;
    master.push({ code: statusCodeFromName(name, new Set(master.map((s) => s.code))), name, color: undefined, order: master.length + 1 });
  }
  settings.bugStatusMaster = master.sort(byOrder);

  // Saved permissions lie over the defaults of their role.
  if (settings.rolePermissions) {
    const roles: string[] = (settings.roles ?? DEFAULT_ROLES).map((r: Rec) => r.value);
    settings.rolePermissions = Object.fromEntries([...new Set([...roles, ...Object.keys(settings.rolePermissions)])]
      .map((r) => [r, { ...(roles.includes(r) ? (DEFAULT_ROLE_PERMISSIONS as Rec)[r] : {}), ...settings.rolePermissions[r] }]));
  }

  for (const u of (settings.users ?? []) as Rec[]) {
    u.email = String(u.email ?? '').trim().toLowerCase();
    if (typeof u.password !== 'string') u.password = NO_PASSWORD;
  }
  if (typeof settings.geminiApiKey === 'string') settings.geminiApiKey = settings.geminiApiKey.trim() || undefined;

  return { ...kv, qa_files: files, qa_testcases: testcases, qa_bugs: bugs, qa_settings: settings };
}
