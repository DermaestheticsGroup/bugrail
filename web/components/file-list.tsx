'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ALL_WS, hrefFor } from '@/lib/client/nav';
import { createFile } from '@/lib/client/repo';
import { countInFile, deleteFileCascade, moveFile, renameFile, setFileShares } from '@/lib/client/files-testcase';
import { useApp } from './app-provider';
import { SearchField, Select } from './controls';
import { Empty, Loading, Modal, StatusBadge, confirmDelete, toast } from './ds';
import { useCan, useRun } from './hooks';
import { useLive } from './use-live';

const s = (v: unknown) => (typeof v === 'string' ? v : '');

// Test Case and Bug Report share one file list; `area` picks the screen a file opens in and which rows are counted.
export type FileArea = 'testcases' | 'bugs';

// The open file carries over between its test cases and its bugs.
export function FileTabs({ ws, fileId, current }: { ws: string; fileId: string; current: FileArea }) {
  const c = useCan();
  return (
    <span style={{ display: 'inline-flex', gap: 6 }}>
      {([['testcases', 'Test Case', 'testcase_read'], ['bugs', 'Bug Report', 'bugreport_read']] as const).filter(([, , perm]) => c.can(perm)).map(([area, label]) => (
        <Link key={area} className={`btn${area === current ? ' primary' : ''}`} aria-current={area === current ? 'page' : undefined} href={hrefFor(ws, `${area}/${encodeURIComponent(fileId)}`)}>{label}</Link>
      ))}
    </span>
  );
}

export function FileList({ ws, area }: { ws: string; area: FileArea }) {
  const app = useApp();
  const c = useCan();
  const { n, bump, err, run } = useRun();
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const where = ws === ALL_WS ? '1' : `f.workspace_id = ? OR f.id IN (SELECT s.file_id FROM file_shares s WHERE s.workspace_id = ? AND s.deleted_at IS NULL)`;
  const files = useLive(
    `SELECT f.id, f.name, f.workspace_id, (SELECT count(*) FROM testcases t WHERE t.file_id = f.id AND t.deleted_at IS NULL) AS tcs, (SELECT count(*) FROM bugs b WHERE b.file_id = f.id AND b.deleted_at IS NULL) AS bugs
     FROM files f WHERE f.deleted_at IS NULL AND (${where}) ORDER BY f.rowid`, ws === ALL_WS ? [] : [ws, ws], n,
  );
  const canCreate = ws !== ALL_WS && (area === 'bugs' ? c.can('bugreport_fileCreate') : c.can('testcase_create'));
  const wsName = (id: unknown) => app.config!.workspaces.find((w) => w.id === id)?.name ?? '';
  const shown = (files ?? []).filter((f) => s(f.name).toLowerCase().includes(query.trim().toLowerCase()));
  if (!files) return <Loading />;

  return (
    <section>
      <div className="bl-toolbar">
        <SearchField aria-label="Cari file" placeholder="Cari file…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="push" />
        {canCreate ? (
          <form aria-label="Tambah file" style={{ margin: 0 }} onSubmit={(e) => { e.preventDefault(); const v = name.trim(); if (!v) return; void run(() => createFile(app.ctx!, ws, v), 'File dibuat.').then((ok) => { if (ok) setName(''); }); }}>
            <input aria-label="Nama file baru" placeholder="Nama file baru" value={name} onChange={(e) => setName(e.target.value)} required />
            <button type="submit">Tambah file</button>
          </form>
        ) : ws === ALL_WS ? <small>Pilih satu workspace untuk menambah file.</small> : null}
      </div>
      {err ? <p role="alert">{err}</p> : null}
      <ul data-testid="file-list">
        {shown.map((f) => {
          const id = String(f.id), owned = f.workspace_id === ws || ws === ALL_WS;
          return (
            <li key={id} data-file={s(f.name)}>
              <Link href={hrefFor(ws, `${area}/${encodeURIComponent(id)}`)}>{s(f.name)}</Link>
              <small>{String(f.tcs)} test case · {String(f.bugs)} bug</small>
              {ws === ALL_WS && wsName(f.workspace_id) ? <StatusBadge>{wsName(f.workspace_id)}</StatusBadge> : null}
              {!owned ? <StatusBadge tone="indigo">Dibagikan dari {wsName(f.workspace_id) || 'workspace lain'}</StatusBadge> : null}
              {owned ? <button type="button" onClick={() => setEditing(id)}>Edit</button> : null}
              {c.isAdmin ? <button type="button" className="danger" onClick={() => void run(async () => {
                const k = await countInFile(app.ctx!, id);
                if (await confirmDelete(`file "${f.name}"`, `${k.testcases} test case dan ${k.bugs} bug di dalamnya ikut terhapus.`)) { await deleteFileCascade(app.ctx!, id); toast('success', 'File dihapus.'); }
              })}>Hapus</button> : null}
            </li>
          );
        })}
      </ul>
      {shown.length === 0 ? <Empty testid="no-files">{files.length ? 'Tidak ada file dengan nama itu.' : 'Belum ada file.'}</Empty> : null}
      {editing ? <FileEditor fileId={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); toast('success', 'File disimpan.'); bump(); }} /> : null}
    </section>
  );
}

function FileEditor({ fileId, onClose, onDone }: { fileId: string; onClose: () => void; onDone: () => void }) {
  const app = useApp();
  const c = useCan();
  const file = useLive('SELECT name, workspace_id FROM files WHERE id = ?', [fileId]);
  const current = useLive('SELECT workspace_id FROM file_shares WHERE file_id = ? AND deleted_at IS NULL', [fileId]);
  const [name, setName] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [home, setHome] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!file?.[0] || !current) return null;
  const row = file[0], workspaces = app.config!.workspaces;
  const shared = picked ?? current.map((r) => String(r.workspace_id));
  const canShare = c.can('testcase_fileShare') && (c.isAdmin || app.config!.me.workspaceIds.includes(String(row.workspace_id)));
  const target = home ?? s(row.workspace_id);
  const others = workspaces.filter((w) => w.id !== target);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await renameFile(app.ctx!, fileId, name ?? s(row.name));
      if (c.isAdmin && home && home !== row.workspace_id) await moveFile(app.ctx!, fileId, home, (id) => workspaces.find((w) => w.id === id)?.name ?? 'tanpa workspace');
      if (canShare && picked) await setFileShares(app.ctx!, fileId, picked.filter((w) => w !== target));
      onDone();
    } catch (x) { setErr((x as Error).message); }
  }
  return (
    <Modal title="Edit file" onClose={onClose}>
      <form className="bl-form" onSubmit={(e) => void save(e)} aria-label="Edit file">
        {err ? <p role="alert">{err}</p> : null}
        <label className="full">Nama file<input value={name ?? s(row.name)} onChange={(e) => setName(e.target.value)} required /></label>
        {c.isAdmin ? (
          <label className="full">Workspace<Select aria-label="Workspace file" value={target} onChange={(e) => setHome(e.target.value)}>
            {row.workspace_id ? null : <option value="">Tanpa workspace</option>}{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>{home && home !== row.workspace_id ? <small className="hint">Semua test case dan bug ikut pindah. Nomor yang sudah dipakai di sana akan diganti.</small> : null}</label>
        ) : null}
        {canShare ? (
          <fieldset><legend>Bagikan ke</legend>
            {others.length ? others.map((w) => (
              <label key={w.id}><input type="checkbox" checked={shared.includes(w.id)} onChange={(e) => setPicked(e.target.checked ? [...shared, w.id] : shared.filter((x) => x !== w.id))} /> {w.name}</label>
            )) : <small>Tidak ada workspace lain.</small>}
          </fieldset>
        ) : null}
        <footer><button type="button" onClick={onClose}>Batal</button><button type="submit">Simpan</button></footer>
      </form>
    </Modal>
  );
}
