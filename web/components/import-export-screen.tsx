'use client';
// Import & Export: pick a file (or all of them), then the same import, template and export buttons as the two lists; plus a
// JSON backup and restore of this device's data.
import { useMemo, useRef, useState } from 'react';
import { ALL_WS } from '@/lib/client/nav';
import { logActivity } from '@/lib/client/repo';
import type { TcEvent } from '@/lib/domain/review';
import type { Row } from '@/lib/db-types';
import { filesSql, scope } from './analytics-screens';
import { useApp } from './app-provider';
import { FilterBar, Select } from './controls';
import { Empty, Loading, confirmSheet, toast } from './ds';
import { BugIo, TcIo, download } from './file-io';
import { useCan, useLevels, useMaster } from './hooks';
import { useLive } from './use-live';

export default function ImportExport({ ws }: { ws: string }) {
  const app = useApp();
  const c = useCan();
  const [target, setTarget] = useState('');
  const [n, setN] = useState(0);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const sc = scope(ws);
  const master = useMaster(n), levels = useLevels(n);
  const files = useLive(filesSql(ws), sc.params, n);
  const allTcs = useLive(`SELECT * FROM testcases WHERE deleted_at IS NULL AND (${sc.sql}) ORDER BY module, rowid`, sc.params, n);
  const allBugs = useLive(`SELECT * FROM bugs WHERE deleted_at IS NULL AND (${sc.sql}) ORDER BY rowid`, sc.params, n);
  const events = useLive(`SELECT * FROM tc_events WHERE testcase_id IN (SELECT id FROM testcases WHERE deleted_at IS NULL AND (${sc.sql}))`, sc.params, n) as unknown as TcEvent[] | null;
  const defs = useLive('SELECT label FROM custom_field_defs WHERE deleted_at IS NULL ORDER BY server_seq, rowid', [], n);
  const inFile = useMemo(() => (rows: Row[] | null) => (rows ?? []).filter((r) => !target || r.file_id === target), [target]);
  if (!files || !allTcs || !allBugs || !events || !defs) return <Loading />;
  const file = files.find((f) => f.id === target);
  const wsId = file ? String(file.workspace_id ?? '') || null : ws === ALL_WS ? null : ws;
  const done = () => setN((x) => x + 1);
  const guard = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { toast('error', (e as Error).message); } finally { setBusy(false); } };

  const backup = () => guard(async () => {
    const io = await import('@/lib/client/io');
    download(JSON.stringify(await io.makeBackup(app.db!), null, 2), io.exportFileName('BugRail', 'Backup', '', 'json'), 'application/json');
    toast('success', 'Backup JSON diunduh.');
  });
  const restore = (f: File) => guard(async () => {
    const io = await import('@/lib/client/io');
    const b = io.parseBackup(await f.text());
    if (!(await confirmSheet({ title: 'Restore dari backup ini?', message: 'Data di file ini ditambahkan, dan data dengan ID yang sama diganti dengan isi backup.', confirmLabel: 'Restore' }))) return;
    const r = await io.restoreBackup(app.ctx!, b);
    await logActivity(app.ctx!, wsId, 'testcase_create', `${r.written} baris di-restore dari backup JSON`);
    done();
    toast('success', `${r.written} baris di-restore.${r.skipped ? ` ${r.skipped} riwayat dilewati karena sudah ada atau milik user lain.` : ''}`);
  });
  const canTc = c.can('testcase_export') || (c.can('testcase_create') && c.can('testcase_import'));
  const canBug = c.can('bugreport_export') || (c.can('bugreport_create') && c.can('bugreport_import'));
  return (
    <section>
      <FilterBar>
        <Select aria-label="File" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Semua file (export saja)</option>{files.map((f) => <option key={String(f.id)} value={String(f.id)}>{String(f.name)}</option>)}</Select>
        {target ? null : <small>Pilih satu file untuk import.</small>}
      </FilterBar>
      {!canTc && !canBug ? <Empty>Role Anda tidak punya izin import atau export.</Empty> : null}
      <div className="bl-grid-2">
        {canTc ? <div className="bl-card"><h3>Test case</h3><p>{inFile(allTcs).length} test case</p><div className="bl-toolbar"><TcIo fileId={target} fileName={String(file?.name ?? '')} workspaceId={wsId} rows={inFile(allTcs)} events={events} fields={defs.map((d) => String(d.label))} onDone={done} /></div></div> : null}
        {canBug ? <div className="bl-card"><h3>Bug report</h3><p>{inFile(allBugs).length} bug</p><div className="bl-toolbar"><BugIo fileId={target} fileName={String(file?.name ?? '')} workspaceId={wsId} rows={inFile(allBugs)} master={master} levels={levels} onDone={done} /></div></div> : null}
      </div>
      {c.can('testcase_export') && c.can('bugreport_export') ? (
        <div className="bl-card">
          <h3>Backup data di perangkat ini</h3>
          <div className="bl-toolbar">
            <button type="button" disabled={busy} onClick={() => void backup()}>Backup JSON</button>
            {c.can('testcase_create') ? <>
              <input ref={picker} type="file" hidden aria-label="Restore file" accept=".json" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void restore(f); }} />
              <button type="button" disabled={busy} onClick={() => picker.current?.click()}>Restore</button>
            </> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
