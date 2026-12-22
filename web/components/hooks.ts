'use client';
// Small hooks every screen needs: permissions, master data and a write runner that reports errors.
import { useMemo, useState } from 'react';
import { can } from '@/lib/domain/auth';
import { levelsFrom, statusMaster } from '@/lib/client/bug-model';
import { ALL_WS } from '@/lib/client/nav';
import { toast } from './ds';
import { useApp } from './app-provider';
import { useLive } from './use-live';

export function useCan() {
  const { me, rolePermissions } = useApp().config!;
  return { me, role: me.role, isAdmin: me.role === 'admin', can: (k: string) => can({ role: me.role }, k, rolePermissions) };
}

export function useLevels(dep = 0) {
  const rows = useLive('SELECT * FROM bug_levels', [], dep);
  return useMemo(() => levelsFrom(rows), [rows]);
}
export function useMaster(dep = 0) {
  const rows = useLive('SELECT * FROM bug_status_master', [], dep);
  return useMemo(() => statusMaster(rows), [rows]);
}

// `n` goes to useLive as `dep`, so lists refresh after a write. The error also stays on the page until the next try.
export function useRun() {
  const [n, setN] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setErr(null);
    try { await fn(); setN((x) => x + 1); if (done) toast('success', done); return true; } catch (e) { setErr((e as Error).message); return false; }
  };
  return { n, bump: () => setN((x) => x + 1), err, setErr, run };
}

// Workspaces that turned review off (Workspaces > Approval). On "Semua workspace" review shows unless every one is off.
export function useApprovalOn(ws: string): boolean {
  const { workspaces } = useApp().config!;
  return ws === ALL_WS ? !workspaces.length || workspaces.some((w) => w.approval !== false) : workspaces.find((w) => w.id === ws)?.approval !== false;
}
