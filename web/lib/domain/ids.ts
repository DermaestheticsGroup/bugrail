// Display codes. `id` is the internal unique key, `code` is the BUG-0001 number people see.
export const bugCode = (b?: { code?: string; id?: string } | null): string => (b && (b.code || b.id)) || '';
export const tcCode = bugCode;

export const IdGen = {
  /* Next display number in a workspace = highest number still in use there + 1.
     Computed from live data (no stored counter), so deleting rows frees their
     numbers. Gaps in the middle stay (nothing is renumbered). */
  nextInScope(prefix: string, codesInScope: string[] | null | undefined): string {
    // Module prefixes can hold regex metacharacters ("C++"); match them literally.
    const literalPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^${literalPrefix}-(\\d+)$`);
    const max = (codesInScope || []).reduce((m, c) => {
      const hit = String(c).match(re);
      return hit ? Math.max(m, parseInt(hit[1], 10)) : m;
    }, 0);
    return `${prefix}-${String(max + 1).padStart(4, '0')}`;
  },
  uid(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  },
};

/* Abbreviates a Module name into a 3-letter Test Case ID prefix.
   "Login" -> "LOG", "User Management" -> initials "UM" + extra letters -> "UMS". */
export function moduleAbbrev(module?: string): string {
  const words = String(module || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 'TC';
  const initials = words.map(w => w[0].toUpperCase());
  if (initials.length >= 3) return initials.slice(0, 3).join('');
  const extra = words.flatMap(w => w.slice(1).toUpperCase().split(''));
  return initials.concat(extra).slice(0, 3).join('').padEnd(3, 'X');
}

/* Gives later holders of a number already used in the same workspace the next free one; the first keeps it. A file that
   just moved in (`movedFileId`) gives way to rows that were there before it. Mutates `items` and returns the changes.
   Any "<prefix>-<digits>" code counts: prefixes come from module names, so "E-P", "PR/" and "C++" are real ones. */
export function dedupeCodes<T extends { id: string; code?: string | null; file_id?: unknown }>(
  items: T[], scopeOf: (t: T) => string, movedFileId?: string,
): { id: string; from: string; to: string }[] {
  const split = (c: string) => /^(.+)-(\d+)$/.exec(c);
  const order = movedFileId ? [...items.filter(t => t.file_id !== movedFileId), ...items.filter(t => t.file_id === movedFileId)] : items;
  const max = new Map<string, number>();
  for (const t of items) {
    const m = split(t.code ?? '');
    if (!m) continue;
    const k = JSON.stringify([scopeOf(t), m[1]]);
    max.set(k, Math.max(max.get(k) ?? 0, Number(m[2])));
  }
  const seen = new Set<string>();
  const out: { id: string; from: string; to: string }[] = [];
  for (const t of order) {
    if (!t.code) continue;
    const scope = scopeOf(t), m = split(t.code), key = JSON.stringify([scope, t.code]);
    if (!seen.has(key) || !m) { seen.add(key); continue; }
    const k = JSON.stringify([scope, m[1]]), n = (max.get(k) ?? 0) + 1;
    max.set(k, n);
    const to = `${m[1]}-${String(n).padStart(4, '0')}`;
    out.push({ id: t.id, from: t.code, to });
    t.code = to;
  }
  return out;
}

/* List sorting: the "id" column sorts by the number people see, and numbers
   compare naturally so LOG-0002 < LOG-0010. */
export function compareRows<R extends Record<string, unknown>>(
  a: R, b: R, sortKey: string, sortDir: 'asc' | 'desc', codeOf: (r: R) => string,
): number {
  const val = (r: R) => (sortKey === 'id' ? codeOf(r) : r[sortKey]) ?? '';
  const cmp = String(val(a)).localeCompare(String(val(b)), 'id', { numeric: true, sensitivity: 'base' });
  return sortDir === 'asc' ? cmp : -cmp;
}
