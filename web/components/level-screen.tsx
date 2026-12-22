'use client';
// Master > Severity & Priority. A synced table, so it works offline; renaming a level renames it on the bugs that use it.
import { useState } from 'react';
import { canRenameLevels, deleteLevel, saveLevel, type LevelErrors, type LevelForm } from '@/lib/client/levels';
import { LEVEL_LABEL, levelColor, slaLabel, type LevelKind } from '@/lib/domain/levels';
import { useApp } from './app-provider';
import { NumberField, TableScroll } from './controls';
import { Empty, Modal, StatusBadge, Tabs, confirmDelete, toast } from './ds';
import { useCan, useLevels, useRun } from './hooks';

export default function MasterLevel() {
  const app = useApp();
  const c = useCan();
  const { n, err, run } = useRun();
  const levels = useLevels(n);
  const [kind, setKind] = useState<LevelKind>('severity');
  const [form, setForm] = useState<(LevelForm & { code?: string }) | null>(null);
  const [fields, setFields] = useState<LevelErrors>({});
  if (!c.can('master')) return <Empty testid="no-access">Anda tidak punya akses ke halaman ini.</Empty>;
  const list = levels[kind], prio = kind === 'priority', canRename = canRenameLevels(c.role);
  const edit = (x: LevelForm & { code?: string }) => { setFields({}); setForm(x); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setFields({});
    void run(async () => {
      try {
        const moved = await saveLevel(app.ctx!, kind, form, form.code);
        setForm(null);
        toast('success', `${LEVEL_LABEL[kind]} disimpan.${moved ? ` ${moved} bug ikut diperbarui.` : ''}`);
      } catch (x) { const f = (x as { fields?: LevelErrors }).fields; if (f) setFields(f); else throw x; }
    });
  };
  return (
    <section>
      {err ? <p role="alert">{err}</p> : null}
      <div className="bl-toolbar">
        <Tabs label="Jenis level" value={kind} onChange={setKind} tabs={[{ value: 'severity', label: 'Severity' }, { value: 'priority', label: 'Priority' }]} />
        <span className="push" />
        <button type="button" className="primary" onClick={() => edit({ name: '', order: list.length + 1, days: 0, hours: 0 })}>+ {LEVEL_LABEL[kind]}</button>
      </div>
      <TableScroll><table data-testid="level-table">
        <thead><tr><th>Urutan</th><th>{LEVEL_LABEL[kind]}</th>{prio ? <th>SLA</th> : null}<th><span hidden>Aksi</span></th></tr></thead>
        <tbody>{list.map((l) => (
          <tr key={l.code} data-code={l.code}>
            <td>{l.order}</td><td><StatusBadge color={levelColor(list, l.name)}>{l.name}</StatusBadge></td>{prio ? <td>{slaLabel(l.slaHours)}</td> : null}
            <td><div className="bl-row-actions">
              <button type="button" onClick={() => edit({ code: l.code, name: l.name, order: l.order, days: Math.floor(l.slaHours / 24), hours: l.slaHours % 24 })}>Edit</button>
              {canRename ? <button type="button" className="danger" onClick={() => void confirmDelete(`${LEVEL_LABEL[kind]} "${l.name}"`).then((ok) => { if (ok) void run(() => deleteLevel(app.ctx!, kind, l.code), `${LEVEL_LABEL[kind]} dihapus.`); })}>Hapus</button> : null}
            </div></td>
          </tr>
        ))}</tbody>
      </table></TableScroll>
      <p><small>{prio ? 'SLA menentukan due date otomatis saat priority dipilih. Bug yang sudah punya due date tidak berubah.' : 'Critical dan High dipakai untuk menilai kesiapan go-live.'}</small></p>
      {form ? (
        <Modal title={`${form.code ? 'Edit' : 'Tambah'} ${LEVEL_LABEL[kind]}`} onClose={() => setForm(null)}>
          <form className="bl-form" aria-label="Level form" onSubmit={submit}>
            <label className="full">Nama *<input value={form.name} disabled={!!form.code && !canRename} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus />{form.code && !canRename ? <small>Hanya admin yang bisa mengganti nama.</small> : null}{fields.name ? <span role="alert">{fields.name}</span> : null}</label>
            <label>Urutan<NumberField aria-label="Urutan" min={1} value={form.order} onChange={(e) => setForm({ ...form, order: Number(e.target.value) })} /></label>
            {prio ? <>
              <label>SLA, hari<NumberField aria-label="SLA, hari" min={0} value={form.days} onChange={(e) => setForm({ ...form, days: Number(e.target.value) })} /></label>
              <label>SLA, jam<NumberField aria-label="SLA, jam" min={0} max={23} value={form.hours} onChange={(e) => setForm({ ...form, hours: Number(e.target.value) })} /></label>
              {fields.sla ? <p role="alert">{fields.sla}</p> : null}
            </> : null}
            <footer><button type="button" onClick={() => setForm(null)}>Batal</button><button type="submit">Simpan</button></footer>
          </form>
        </Modal>
      ) : null}
    </section>
  );
}
