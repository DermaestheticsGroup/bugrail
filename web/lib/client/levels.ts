// Local writes for Master > Severity & Priority (table bug_levels). Synced rows, so they work offline.
import type { Row } from '../db-types';
import { DEFAULT_LEVELS, LEVEL_LABEL, levelId, levelList, resolveLevel, type Level, type LevelKind } from '../domain/levels';
import { AdminError, statusCode } from './admin-model';
import { logActivity, softDelete, upsertRow, type Ctx } from './repo';

export const canRenameLevels = (role: string | undefined): boolean => role === 'admin';

export interface LevelForm { name: string; order: number; days: number; hours: number }
export type LevelErrors = { name?: string; sla?: string };

export function validateLevel(kind: LevelKind, f: LevelForm, others: Level[]): LevelErrors {
  const e: LevelErrors = {}, name = f.name.trim();
  if (!name) e.name = `Nama ${LEVEL_LABEL[kind]} wajib diisi.`;
  else if (others.some((l) => l.name.toLowerCase() === name.toLowerCase())) e.name = `Nama ${LEVEL_LABEL[kind]} sudah dipakai.`;
  if (kind === 'priority') {
    if (!Number.isInteger(f.days) || f.days < 0 || !Number.isInteger(f.hours) || f.hours < 0 || f.hours > 23) e.sla = 'SLA harus angka bulat: hari 0 atau lebih, jam 0–23.';
    else if (f.days * 24 + f.hours < 1) e.sla = 'SLA minimal 1 jam.';
  }
  return e;
}

// An unsaved master means "the defaults"; the first edit writes them so the change has something to apply to.
async function ensureLevels(ctx: Ctx, kind: LevelKind): Promise<Level[]> {
  const rows = (await ctx.db.all('SELECT * FROM bug_levels WHERE kind = ?', kind)) as Row[];
  if (!rows.some((r) => !r.deleted_at)) {
    for (const l of DEFAULT_LEVELS[kind]) await upsertRow(ctx, 'bug_levels', levelId(kind, l.code), { kind, name: l.name, sla_hours: l.slaHours, sort_order: l.order, deleted_at: null });
  }
  return levelList(kind, rows);
}

async function bugsAt(ctx: Ctx, kind: LevelKind, list: Level[], l: Level): Promise<Row[]> {
  const rows = (await ctx.db.all(`SELECT id, ${kind} AS v FROM bugs WHERE deleted_at IS NULL AND COALESCE(${kind}, '') <> ''`)) as Row[];
  return rows.filter((b) => resolveLevel(list, b.v)?.code === l.code);
}

// Bugs store the level's name, so a rename rewrites the bugs that use it. Returns how many.
export async function saveLevel(ctx: Ctx, kind: LevelKind, f: LevelForm, code?: string): Promise<number> {
  const list = await ensureLevels(ctx, kind);
  const fields = validateLevel(kind, f, list.filter((l) => l.code !== code));
  if (fields.name || fields.sla) throw Object.assign(new AdminError(fields.name ?? fields.sla), { fields });
  const old = code ? list.find((l) => l.code === code) : undefined;
  if (code && !old) throw new AdminError('Level ini sudah tidak ada.');
  const name = f.name.trim();
  if (old && old.name !== name && !canRenameLevels(ctx.role)) throw new AdminError(`Hanya admin yang bisa mengganti nama ${LEVEL_LABEL[kind]}.`);
  const used = old && old.name !== name ? await bugsAt(ctx, kind, list, old) : [];
  await upsertRow(ctx, 'bug_levels', levelId(kind, code ?? statusCode(name, list.map((l) => l.code))), {
    kind, name, sla_hours: kind === 'priority' ? f.days * 24 + f.hours : 0, sort_order: Number(f.order) || 1, deleted_at: null,
  });
  for (const b of used) await upsertRow(ctx, 'bugs', String(b.id), { [kind]: name });
  await logActivity(ctx, null, 'master_level', `${LEVEL_LABEL[kind]} "${name}" ${old ? 'diubah' : 'ditambahkan'}${used.length ? ` (${used.length} bug ikut diperbarui)` : ''}`);
  return used.length;
}

export async function deleteLevel(ctx: Ctx, kind: LevelKind, code: string): Promise<void> {
  if (!canRenameLevels(ctx.role)) throw new AdminError(`Hanya admin yang bisa menghapus ${LEVEL_LABEL[kind]}.`);
  const list = await ensureLevels(ctx, kind);
  const l = list.find((x) => x.code === code);
  if (!l) return;
  const used = (await bugsAt(ctx, kind, list, l)).length;
  if (used) throw new AdminError(`${LEVEL_LABEL[kind]} "${l.name}" masih dipakai ${used} bug report, tidak bisa dihapus.`);
  if (list.length === 1) throw new AdminError(`Minimal harus ada satu ${LEVEL_LABEL[kind]}.`);
  await softDelete(ctx, 'bug_levels', levelId(kind, code));
  await logActivity(ctx, null, 'master_level', `${LEVEL_LABEL[kind]} "${l.name}" dihapus`);
}
