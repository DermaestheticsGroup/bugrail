// Pure helpers for scripts/extract-mongo.ts.
type Doc = Record<string, unknown>;

// SSH_COMMAND is a plain "ssh [-p N] [-o X] user@host". No shell runs it, so quotes and metacharacters are refused.
export function parseSshCommand(cmd: string): { bin: string; args: string[] } {
  const parts = cmd.trim().split(/\s+/);
  if (parts[0] !== 'ssh' || parts.length < 2) throw new Error('SSH_COMMAND must look like: ssh -p 22 user@host');
  if (parts.some((p) => /["'`$;|&<>\\]/.test(p))) throw new Error('SSH_COMMAND: quotes and shell characters are not supported');
  return { bin: 'ssh', args: parts.slice(1) };
}

// Lines are {c,d} documents, {c,end:n} per collection, then {done:n}. Any mismatch means the stream was cut.
export function parseDump(text: string): Map<string, Doc[]> {
  const cols = new Map<string, Doc[]>();
  let ended = 0, done = -1;
  for (const line of text.split('\n')) {
    if (!line) continue;
    const o = JSON.parse(line) as { c?: string; d?: Doc; end?: number; done?: number };
    if (o.done !== undefined) { done = o.done; continue; }
    const c = o.c as string;
    if (!/^[\w.-]+$/.test(c)) throw new Error('unexpected collection name');
    const list = cols.get(c) ?? cols.set(c, []).get(c)!;
    if (o.d) list.push(o.d);
    else { ended++; if (o.end !== list.length) throw new Error(`${c}: got ${list.length} of ${o.end} documents`); }
  }
  if (done < 0 || done !== ended) throw new Error('dump is truncated: no matching end marker');
  return cols;
}

// Canonical EJSON -> plain JSON for the kv blobs ({ $numberInt: "3" } -> 3).
export function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plain);
  if (!v || typeof v !== 'object') return v;
  const o = v as Doc, k = Object.keys(o);
  if (k.length === 1) {
    if (k[0] === '$numberInt' || k[0] === '$numberLong' || k[0] === '$numberDouble') return Number(o[k[0]]);
    if (k[0] === '$oid') return o.$oid;
    if (k[0] === '$date') { const d = plain(o.$date); return new Date(d as number | string).toISOString(); }
  }
  return Object.fromEntries(k.map((x) => [x, plain(o[x])]));
}

export const kvBlobs = (docs: Doc[]): Doc => Object.fromEntries(docs.map((d) => [String(d._id), plain(d.value)]));
