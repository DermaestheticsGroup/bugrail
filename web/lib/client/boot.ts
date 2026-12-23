// Render first, authenticate second: a device that already holds data opens straight from the stored snapshot, even offline.
import type { ClientConfig } from '../server/config';

export type Snapshot = ClientConfig['me'];
const USER_KEY = 'bugrail.currentUser';
const CONFIG_KEY = 'bugrail.config';

const store = (): Storage | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const read = <T,>(k: string): T | null => { try { const v = store()?.getItem(k); return v ? (JSON.parse(v) as T) : null; } catch { return null; } };

export const loadSnapshot = () => read<Snapshot>(USER_KEY);
export const saveSnapshot = (u: Snapshot) => store()?.setItem(USER_KEY, JSON.stringify(u));
export const clearSnapshot = () => { store()?.removeItem(USER_KEY); store()?.removeItem(CONFIG_KEY); };
export const loadConfig = () => read<ClientConfig>(CONFIG_KEY);
export const saveConfig = (c: ClientConfig) => store()?.setItem(CONFIG_KEY, JSON.stringify(c));

export type MeResult = { kind: 'ok'; config: ClientConfig } | { kind: 'unauthorized' } | { kind: 'offline' };

// 401 is the only answer that ends a session. A network failure or a 5xx keeps the device working from what it has.
export async function fetchConfig(f: typeof fetch = fetch): Promise<MeResult> {
  try {
    const res = await f('/api/config', { cache: 'no-store' });
    if (res.status === 401) return { kind: 'unauthorized' };
    if (!res.ok) return { kind: 'offline' };
    return { kind: 'ok', config: await res.json() };
  } catch {
    return { kind: 'offline' };
  }
}

// The database engine loads in a module's top-level await, so a failed load stays failed until the page is loaded again.
// The count lives in sessionStorage (one tab) and is capped; when it cannot be stored we never reload, or the page would loop.
const RELOAD_KEY = 'bugrail.bootReloads';
export const RELOAD_DELAYS_MS = [1000, 3000];
type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const tabStore = (): KV | null => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };

// Delay before the next automatic reload, or null when the user has to decide.
export function nextReloadDelay(s: KV | null = tabStore()): number | null {
  try {
    if (!s) return null;
    const n = Number(s.getItem(RELOAD_KEY) ?? 0);
    const delay = RELOAD_DELAYS_MS[n];
    if (delay === undefined) return null;
    s.setItem(RELOAD_KEY, String(n + 1));
    return s.getItem(RELOAD_KEY) === String(n + 1) ? delay : null;
  } catch { return null; }
}
export function clearReloads(s: KV | null = tabStore()): void { try { s?.removeItem(RELOAD_KEY); } catch { /* nothing stored */ } }

export type BootPlan = 'render-then-verify' | 'login' | 'wait-for-server';
// With a snapshot we render now and verify in the background; without one we need the server (online) or the login page.
export function planBoot(snapshot: Snapshot | null, hasLocalData: boolean, online: boolean): BootPlan {
  if (snapshot && hasLocalData) return 'render-then-verify';
  if (snapshot) return online ? 'wait-for-server' : 'login';
  return 'login';
}

// Per-user local databases: a different user on the same device never opens, or inherits, the previous user's file.
export const dbName = (userId: string) => `bugrail-${userId}.db`;
export const previousUser = () => store()?.getItem('bugrail.lastUserId') ?? null;
export const rememberUser = (id: string) => store()?.setItem('bugrail.lastUserId', id);

export type SwitchDeps = {
  previous: string | null;
  open(userId: string): Promise<unknown>;
  outboxSize(db: unknown): Promise<number>;
  close(userId: string): Promise<void>;
  wipe(userId: string): Promise<void>;
  confirm(message: string): boolean | Promise<boolean>;
  alert(message: string): void;
  remember(userId: string): void;
};

// Signing in as someone else: warn about unsent changes, release the old database, wipe it, and only then remember the new user.
export async function switchUser(userId: string, d: SwitchDeps): Promise<boolean> {
  const prev = d.previous;
  if (prev && prev !== userId) {
    try {
      const n = await d.outboxSize(await d.open(prev));
      if (n > 0 && !(await d.confirm(`${n} perubahan milik user sebelumnya belum terkirim dan akan hilang.`))) return false;
    } catch { /* an unreadable database has nothing worth warning about */ }
    try {
      await d.close(prev);
      await d.wipe(prev);
    } catch (e) {
      d.alert(`Data user sebelumnya tidak bisa dihapus dari browser ini: ${(e as Error).message}`);
      return false;
    }
  }
  d.remember(userId);
  return true;
}
