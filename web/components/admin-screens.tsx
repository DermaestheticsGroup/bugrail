'use client';
// Master status, Settings (custom fields, Gemini key, theme), User Management, Role Permission, Workspaces.
// Master status and custom fields are synced tables (local writes, work offline). Users, roles, workspaces and the key live on the
// server: those screens call /api/admin and are online-only (the shell already says so when offline).
import { useEffect, useState } from 'react';
import { AdminError, addCustomField, deleteStatus, removeCustomField, saveStatus } from '@/lib/client/admin-model';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_KEYS, type RolePermissions } from '@/lib/domain/auth';
import { useApp } from './app-provider';
import { ColorField, NumberField, SearchField, Select, TableScroll } from './controls';
import { Avatar, Empty, Loading, Modal, StatusBadge, confirmDelete, toast } from './ds';
import { useCan, useMaster, useRun } from './hooks';
import { useLive } from './use-live';

const NO_ACCESS = <Empty testid="no-access">Anda tidak punya akses ke halaman ini.</Empty>;

// One call shape for every admin route: JSON in, { ok, error } out.
async function admin(method: string, url: string, body?: unknown): Promise<{ ok: boolean; error?: string; data?: unknown }> {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  return res.ok ? { ok: true, data: out } : { ok: false, error: out.error ?? `HTTP ${res.status}` };
}

// An admin write, then a config refresh so every screen sees the change.
function useAdminCall() {
  const app = useApp();
  const r = useRun();
  const call = (method: string, url: string, body: unknown, done: string) => r.run(async () => {
    const x = await admin(method, url, body).catch(() => ({ ok: false, error: 'Tidak bisa menghubungi server.' }));
    if (!x.ok) throw new Error(x.error);
    await app.refresh();
  }, done);
  return { ...r, call, alert: r.err ? <p role="alert">{r.err}</p> : null };
}

export function MasterStatus() {
  const app = useApp();
  const c = useCan();
  const { n, run, err } = useRun();
  const list = useMaster(n);
  const [form, setForm] = useState<{ code: string | null; name: string; color: string; order: number } | null>(null);
  const [fields, setFields] = useState<{ name?: string; color?: string }>({});
  if (!c.can('master')) return NO_ACCESS;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setFields({});
    void run(async () => {
      try { await saveStatus(app.ctx!, form, form.code ?? undefined); setForm(null); toast('success', 'Status disimpan.'); }
      catch (x) { if (x instanceof AdminError && 'fields' in x) setFields((x as AdminError & { fields: typeof fields }).fields); else throw x; }
    });
  };
  const edit = (f: NonNullable<typeof form>) => { setFields({}); setForm(f); };
  return (
    <section>
      {err ? <p role="alert">{err}</p> : null}
      <div className="bl-toolbar"><span className="push" /><button type="button" className="primary" onClick={() => edit({ code: null, name: '', color: '#2563EB', order: list.length + 1 })}>+ Status</button></div>
      <TableScroll><table data-testid="status-table">
        <thead><tr><th>Urutan</th><th>Status</th><th>Kode</th><th><span hidden>Aksi</span></th></tr></thead>
        <tbody>{list.map((s) => (
          <tr key={s.code} data-code={s.code}>
            <td>{s.order}</td><td><StatusBadge color={s.color}>{s.name}</StatusBadge></td><td>{s.code}</td>
            <td><div className="bl-row-actions">
              <button type="button" onClick={() => edit({ code: s.code, name: s.name, color: s.color ?? '#2563EB', order: s.order })}>Edit</button>
              <button type="button" className="danger" onClick={() => void confirmDelete(`status "${s.name}"`).then((ok) => { if (ok) void run(() => deleteStatus(app.ctx!, s.code), 'Status dihapus.'); })}>Hapus</button>
            </div></td>
          </tr>
        ))}</tbody>
      </table></TableScroll>
      {form ? (
        <Modal title={form.code ? 'Edit status' : 'Tambah status'} onClose={() => setForm(null)}>
          <form className="bl-form" aria-label="Status form" onSubmit={submit}>
            <label className="full">Nama status *<input aria-label="Nama Status" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus />{fields.name ? <span role="alert" data-error="name">{fields.name}</span> : null}</label>
            <label>Warna label<ColorField aria-label="Warna Label" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} />{fields.color ? <span role="alert" data-error="color">{fields.color}</span> : null}</label>
            <label>Urutan<NumberField aria-label="Urutan" value={form.order} onChange={(e) => setForm({ ...form, order: Number(e.target.value) })} /></label>
            <footer><button type="button" onClick={() => setForm(null)}>Batal</button><button type="submit">Simpan</button></footer>
          </form>
        </Modal>
      ) : null}
    </section>
  );
}

export function Settings() {
  const app = useApp();
  const c = useCan();
  const { n, run, err } = useRun();
  const defs = useLive('SELECT id, label FROM custom_field_defs WHERE deleted_at IS NULL ORDER BY rowid', [], n);
  const counts = useLive('SELECT (SELECT count(*) FROM testcases WHERE deleted_at IS NULL) AS tc, (SELECT count(*) FROM bugs WHERE deleted_at IS NULL) AS bugs', [], n);
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('qa_theme') || 'light'; } catch { return 'light'; } });
  if (!c.can('settings')) return NO_ACCESS;
  const pickTheme = (t: string) => {
    setTheme(t);
    try { localStorage.setItem('qa_theme', t); } catch { /* private mode: applies to this page only */ }
    document.documentElement.dataset.theme = t;
  };
  return (
    <section>
      {err ? <p role="alert">{err}</p> : null}
      <div className="bl-card">
        <h3>Custom field test case</h3>
        <ul data-testid="custom-fields">{(defs ?? []).map((d) => (
          <li key={String(d.id)}>{String(d.label)} <button type="button" className="danger" onClick={() => void confirmDelete(`custom field "${d.label}"`, 'Isian yang sudah ada di test case tidak lagi ditampilkan.').then((ok) => { if (ok) void run(() => removeCustomField(app.ctx!, String(d.id)), 'Custom field dihapus.'); })}>Hapus</button></li>
        ))}</ul>
        <form aria-label="Custom field" onSubmit={(e) => { e.preventDefault(); void run(() => addCustomField(app.ctx!, label), 'Custom field ditambahkan.').then((ok) => { if (ok) setLabel(''); }); }}>
          <input aria-label="Nama custom field" placeholder="Nama field baru" value={label} onChange={(e) => setLabel(e.target.value)} /><button type="submit">Tambah field</button>
        </form>
      </div>
      <div className="bl-card">
        <h3>Tema di browser ini</h3>
        <Select aria-label="Theme" value={theme} onChange={(e) => pickTheme(e.target.value)}><option value="light">Terang</option><option value="dark">Gelap</option></Select>
      </div>
      {c.isAdmin ? (
        <form className="bl-card" aria-label="Gemini key" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await admin('PUT', '/api/admin/settings', { geminiApiKey: key.trim() }); if (!r.ok) throw new Error(r.error); setKey(''); }, 'API key disimpan di server.'); }}>
          <h3>API key Gemini untuk Generate AI</h3>
          <input aria-label="Gemini API key" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
          <button type="submit" disabled={!app.sync.online}>Simpan key</button>
        </form>
      ) : null}
      <p data-testid="data-counts"><small>Di perangkat ini: {String(counts?.[0]?.tc ?? 0)} test case dan {String(counts?.[0]?.bugs ?? 0)} bug.</small></p>
    </section>
  );
}

interface UserRow { id: string; email: string; name: string; role: string; workspace_ids: string[] }

export function Users() {
  const app = useApp();
  const c = useCan();
  const { n, call, alert } = useAdminCall();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<{ id: string | null; email: string; name: string; role: string; workspaceIds: string[]; password: string } | null>(null);
  useEffect(() => {
    let alive = true;
    void admin('GET', '/api/admin/users')
      .then((r) => { if (!alive) return; setLoadErr(r.ok ? null : String(r.error)); setUsers(Array.isArray(r.data) ? (r.data as UserRow[]) : []); })
      .catch(() => { if (alive) { setLoadErr('Tidak bisa memuat daftar user.'); setUsers([]); } });
    return () => { alive = false; };
  }, [n]);
  if (!c.can('usermanagement')) return NO_ACCESS;
  if (!users) return <Loading />;
  const cfg = app.config!;
  const roleName = (v: string) => (v === 'admin' ? 'Admin' : cfg.roles.find((r) => r.value === v)?.label ?? v);
  const wsNames = (ids: string[]) => ids.map((w) => cfg.workspaces.find((x) => x.id === w)?.name ?? w).join(', ');
  const q = query.trim().toLowerCase();
  const shown = users.filter((u) => `${u.email} ${u.name ?? ''} ${roleName(u.role)} ${wsNames(u.workspace_ids)}`.toLowerCase().includes(q));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const body = { email: form.email, name: form.name, role: form.role, workspaceIds: form.workspaceIds, ...(form.password ? { password: form.password } : {}) };
    if (await call(form.id ? 'PATCH' : 'POST', form.id ? `/api/admin/users/${encodeURIComponent(form.id)}` : '/api/admin/users', body, 'User disimpan.')) setForm(null);
  };
  return (
    <section>
      {form ? null : alert}{loadErr ? <p role="alert">{loadErr}</p> : null}
      <div className="bl-toolbar">
        <SearchField aria-label="Cari user" placeholder="Cari user…" value={query} onChange={(e) => setQuery(e.target.value)} /><span className="push" />
        <button type="button" className="primary" onClick={() => setForm({ id: null, email: '', name: '', role: cfg.roles[0]?.value ?? 'qa_internal', workspaceIds: [], password: '' })}>+ User</button>
      </div>
      <TableScroll><table data-testid="user-table">
        <thead><tr><th>User</th><th>Role</th><th>Workspace</th><th><span hidden>Aksi</span></th></tr></thead>
        <tbody>{shown.map((u) => (
          <tr key={u.id} data-email={u.email}>
            <td><span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Avatar name={u.name || u.email} /><span>{u.name ? <>{u.name}<br /></> : null}<small>{u.email}</small></span></span></td>
            <td>{roleName(u.role)}</td><td>{u.role === 'admin' ? 'Semua workspace' : wsNames(u.workspace_ids) || '-'}</td>
            <td><div className="bl-row-actions">
              <button type="button" onClick={() => setForm({ id: u.id, email: u.email, name: u.name ?? '', role: u.role, workspaceIds: u.workspace_ids, password: '' })}>Edit</button>
              <button type="button" className="danger" onClick={() => void confirmDelete(`user ${u.email}`).then((ok) => { if (ok) void call('DELETE', `/api/admin/users/${encodeURIComponent(u.id)}`, undefined, 'User dihapus.'); })}>Hapus</button>
            </div></td>
          </tr>
        ))}</tbody>
      </table></TableScroll>
      {form ? (
        <Modal title={form.id ? 'Edit user' : 'Tambah user'} onClose={() => setForm(null)}>
          <form className="bl-form" aria-label="User form" onSubmit={(e) => void submit(e)}>
            {alert}
            <label>Email *<input aria-label="Email" type="email" required disabled={!!form.id} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
            <label>Nama<input aria-label="Nama" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>Role<Select aria-label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="admin">Admin</option>{cfg.roles.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </Select></label>
            <label>Password{form.id ? '' : ' *'}<input aria-label="Password" type="password" autoComplete="new-password" required={!form.id} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />{form.id ? <small className="hint">Kosongkan bila tidak diubah.</small> : null}</label>
            <fieldset className="full"><legend>Workspace</legend>{cfg.workspaces.map((w) => (
              <label key={w.id}><input type="checkbox" checked={form.workspaceIds.includes(w.id)} onChange={(e) => setForm({ ...form, workspaceIds: e.target.checked ? [...form.workspaceIds, w.id] : form.workspaceIds.filter((x) => x !== w.id) })} /> {w.name}</label>
            ))}</fieldset>
            <footer><button type="button" onClick={() => setForm(null)}>Batal</button><button type="submit">Simpan</button></footer>
          </form>
        </Modal>
      ) : null}
    </section>
  );
}

export function Roles() {
  const app = useApp();
  const c = useCan();
  const { call, alert } = useAdminCall();
  const [draft, setDraft] = useState<RolePermissions | null>(null);
  const [form, setForm] = useState<{ value: string | null; code: string; label: string } | null>(null);
  if (!c.isAdmin) return NO_ACCESS;
  const cfg = app.config!;
  const base: RolePermissions = Object.fromEntries(cfg.roles.map((r) => [r.value, { ...(cfg.rolePermissions[r.value] ?? DEFAULT_ROLE_PERMISSIONS[r.value] ?? {}) }]));
  // A role added or deleted while the matrix is being edited: take the live role list, keep the edits.
  const perms: RolePermissions = Object.fromEntries(Object.keys(base).map((r) => [r, draft?.[r] ?? base[r]]));
  const toggle = (role: string, key: string, v: boolean) => setDraft({ ...perms, [role]: { ...perms[role], [key]: v } });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    if (await call(form.value ? 'PATCH' : 'POST', form.value ? `/api/admin/roles/${encodeURIComponent(form.value)}` : '/api/admin/roles', { code: form.code, label: form.label }, 'Role disimpan.')) setForm(null);
  };
  return (
    <section>
      {form ? null : alert}
      <div className="bl-toolbar">
        <small>Admin selalu punya akses penuh.</small><span className="push" />
        <button type="button" onClick={() => setForm({ value: null, code: '', label: '' })}>+ Role</button>
        <button type="button" className="primary" disabled={!draft} onClick={() => void call('PUT', '/api/admin/roles', perms, 'Izin disimpan.').then((ok) => { if (ok) setDraft(null); })}>Simpan izin</button>
      </div>
      <TableScroll wide><table data-testid="role-matrix">
        <thead><tr><th>Izin</th>{cfg.roles.map((r) => (
          <th key={r.value} data-role={r.value}>{r.label}
            <div className="bl-row-actions">
              <button type="button" aria-label={`Ubah nama role ${r.label}`} onClick={() => setForm({ value: r.value, code: r.value, label: r.label })}>Edit</button>
              <button type="button" className="danger" aria-label={`Hapus role ${r.label}`} onClick={() => void confirmDelete(`role "${r.label}"`, 'Role yang masih dipakai user tidak bisa dihapus.').then((ok) => { if (ok) void call('DELETE', `/api/admin/roles/${encodeURIComponent(r.value)}`, undefined, 'Role dihapus.'); })}>Hapus</button>
            </div></th>
        ))}</tr></thead>
        <tbody>{PERMISSION_KEYS.map((k) => (
          <tr key={k.key}><td>{k.label}</td>{cfg.roles.map((r) => (
            <td key={r.value}><input type="checkbox" aria-label={`${r.value} ${k.key}`} checked={!!perms[r.value]?.[k.key]} onChange={(e) => toggle(r.value, k.key, e.target.checked)} /></td>
          ))}</tr>
        ))}</tbody>
      </table></TableScroll>
      {form ? (
        <Modal title={form.value ? 'Ubah nama role' : 'Tambah role'} onClose={() => setForm(null)}>
          <form className="bl-form" aria-label="Role form" onSubmit={(e) => void submit(e)}>
            {alert}
            <label>Nama role *<input required value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} autoFocus /></label>
            <label>Kode *<input required disabled={!!form.value} placeholder="mis. qa_lead" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />{form.value ? null : <small className="hint">Tidak bisa diubah setelah disimpan.</small>}</label>
            <footer><button type="button" onClick={() => setForm(null)}>Batal</button><button type="submit">Simpan</button></footer>
          </form>
        </Modal>
      ) : null}
    </section>
  );
}

export function Workspaces() {
  const app = useApp();
  const c = useCan();
  const { call, alert } = useAdminCall();
  const [form, setForm] = useState<{ id: string | null; name: string; approval: boolean } | null>(null);
  if (!c.isAdmin) return NO_ACCESS;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    if (await call(form.id ? 'PATCH' : 'POST', form.id ? `/api/admin/workspaces/${encodeURIComponent(form.id)}` : '/api/admin/workspaces', { name: form.name, approval: form.approval }, 'Workspace disimpan.')) setForm(null);
  };
  return (
    <section>
      {form ? null : alert}
      <div className="bl-toolbar"><span className="push" /><button type="button" className="primary" onClick={() => setForm({ id: null, name: '', approval: true })}>+ Workspace</button></div>
      <TableScroll><table data-testid="workspace-list">
        <thead><tr><th>Workspace</th><th>Approval test case</th><th><span hidden>Aksi</span></th></tr></thead>
        <tbody>{app.config!.workspaces.map((w) => (
          <tr key={w.id} data-ws={w.name}>
            <td>{w.name}</td><td>{w.approval === false ? <StatusBadge>Nonaktif</StatusBadge> : <StatusBadge tone="green">Aktif</StatusBadge>}</td>
            <td><div className="bl-row-actions">
              <button type="button" onClick={() => setForm({ id: w.id, name: w.name, approval: w.approval !== false })}>Edit</button>
              <button type="button" className="danger" onClick={() => void confirmDelete(`workspace "${w.name}"`).then((ok) => { if (ok) void call('DELETE', `/api/admin/workspaces/${encodeURIComponent(w.id)}`, undefined, 'Workspace dihapus.'); })}>Hapus</button>
            </div></td>
          </tr>
        ))}</tbody>
      </table></TableScroll>
      {form ? (
        <Modal title={form.id ? 'Edit workspace' : 'Tambah workspace'} onClose={() => setForm(null)}>
          <form className="bl-form" aria-label="Workspace form" onSubmit={(e) => void submit(e)}>
            {alert}
            <label className="full">Nama workspace *<input aria-label="Workspace name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></label>
            <label className="full check"><input type="checkbox" checked={form.approval} onChange={(e) => setForm({ ...form, approval: e.target.checked })} /> Hasil test case perlu di-approve validator</label>
            <footer><button type="button" onClick={() => setForm(null)}>Batal</button><button type="submit">Simpan</button></footer>
          </form>
        </Modal>
      ) : null}
    </section>
  );
}
