'use client';
/* DermaestheticsDS components as this app uses them: same class names and markup as the package (styles/ds.css), plus the few
   data pieces the design system has no component for (stat card, donut, stacked bar). Layout classes are in styles/screens.css. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Bubbles, tip } from './controls';

export type Tone = 'amber' | 'neutral' | 'peach' | 'indigo' | 'indigoBordered' | 'green' | 'danger';

// AppStatusBadge. `color` is for statuses whose colour is master data: the pill is tinted with it instead of a fixed tone.
export function StatusBadge({ tone = 'neutral', color, children, title }: { tone?: Tone; color?: string | null; children: React.ReactNode; title?: string }) {
  return (
    <span className={`ds-status-badge ${color ? 'bl-badge-tint' : `ds-status-badge--${tone}`}`} style={color ? ({ '--tint': color } as React.CSSProperties) : undefined} {...tip(title)}>
      <span className="ds-status-badge__label">{children}</span>
    </span>
  );
}

const TC_TONE: Record<string, Tone> = { Open: 'neutral', Passed: 'green', Failed: 'danger', Blocked: 'amber', Retest: 'indigo' };
export const TcStatus = ({ status }: { status: string }) => <StatusBadge tone={TC_TONE[status] ?? 'neutral'}>{status || '-'}</StatusBadge>;

export const Spinner = () => <span className="ds-spinner" aria-hidden="true" />;
export const Loading = ({ message = 'Memuat data…' }: { message?: string }) => <div className="ds-loading bl-loading" role="status"><Spinner /><p className="ds-loading__message">{message}</p></div>;

export function Avatar({ name }: { name: string }) {
  const two = name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return <span className="ds-patient-avatar bl-avatar" aria-hidden="true">{two}</span>;
}

// CategoryTabs
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { value: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="ds-category-tabs bl-tabs" role="group" aria-label={label}>
      {tabs.map((t) => <button key={t.value} type="button" aria-pressed={t.value === value} className={`ds-category-tab${t.value === value ? ' ds-category-tab--active' : ''}`} onClick={() => onChange(t.value)}>{t.label}</button>)}
    </div>
  );
}

/* A native modal dialog, so focus stays inside, Escape closes it and nested ones stack. `kind` is what isUserBusy reads:
   'detail' may be redrawn by a sync, anything else may not. */
export function Modal({ title, onClose, children, kind = 'form', wide, sheet }: { title: string; onClose: () => void; children: React.ReactNode; kind?: string; wide?: boolean; sheet?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); return () => d?.close(); }, []);
  return (
    <dialog ref={ref} aria-label={title} data-modal-open={kind} className={`bl-modal${wide ? ' bl-modal-wide' : ''}${sheet ? ' bl-modal-sheet' : ''}`} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      {sheet ? children : (
        <>
          <header className="bl-modal-head"><h2>{title}</h2><button type="button" className="bl-icon-btn" aria-label="Tutup" onClick={onClose}>✕</button></header>
          <div className="bl-modal-body">{children}</div>
        </>
      )}
    </dialog>
  );
}

// ---- Toast and confirmation: called from anywhere, drawn once by <Overlays /> in the shell. ----
interface ToastItem { id: number; tone: 'success' | 'error'; title: string; message: string }
export interface ConfirmOptions { title: string; message: string; confirmLabel: string; cancelLabel?: string; extraLabel?: string; destructive?: boolean }
type Answer = 'confirm' | 'extra' | 'cancel';
let state: { toasts: ToastItem[]; ask: (ConfirmOptions & { done: (a: Answer) => void }) | null } = { toasts: [], ask: null };
const listeners = new Set<() => void>();
const update = (p: Partial<typeof state>) => { state = { ...state, ...p }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
let seq = 0;

export function toast(tone: 'success' | 'error', message: string, title = tone === 'success' ? 'Berhasil' : 'Gagal'): void {
  const id = ++seq;
  update({ toasts: [...state.toasts.slice(-2), { id, tone, title, message }] });
  setTimeout(() => dismiss(id), tone === 'error' ? 8000 : 3000);
}
const dismiss = (id: number) => update({ toasts: state.toasts.filter((t) => t.id !== id) });

// Three-way: confirm, an optional second action, or cancel.
export const choose = (o: ConfirmOptions): Promise<Answer> => new Promise((resolve) => {
  state.ask?.done('cancel'); // a second question replaces an unanswered one
  update({ ask: { ...o, done: (a) => { update({ ask: null }); resolve(a); } } });
});
export const confirmSheet = async (o: ConfirmOptions): Promise<boolean> => (await choose({ cancelLabel: 'Batal', ...o })) === 'confirm';
export const confirmDelete = (what: string, detail = 'Tindakan ini tidak bisa dibatalkan.') => confirmSheet({ title: `Hapus ${what}?`, message: detail, confirmLabel: 'Hapus', destructive: true });

export function Overlays() {
  const s = useSyncExternalStore(subscribe, () => state, () => state);
  const a = s.ask;
  // Toasts sit in the top layer. Showing them again puts them above a dialog that opened later.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const b = box.current;
    if (!b) return;
    if (b.matches(':popover-open')) b.hidePopover();
    if (s.toasts.length) b.showPopover();
  }, [s.toasts]);
  return (
    <>
      {a ? (
        <Modal key={a.title} title={a.title} kind="confirm" sheet onClose={() => a.done('cancel')}>
          <div className="ds-sheet__content" data-testid="confirm-sheet">
            <h2 className="ds-sheet__title">{a.title}</h2>
            <p className="ds-sheet__message">{a.message}</p>
            <hr className="ds-sheet__divider" />
            <div className="ds-sheet__actions">
              <button type="button" className={`ds-button ds-button--filled${a.destructive ? ' ds-button--destructive' : ''}`} onClick={() => a.done('confirm')}>{a.confirmLabel}</button>
              {a.extraLabel ? <button type="button" className="ds-button ds-button--outlined" onClick={() => a.done('extra')}>{a.extraLabel}</button> : null}
              {a.cancelLabel ? <button type="button" className="ds-button ds-button--outlined" onClick={() => a.done('cancel')}>{a.cancelLabel}</button> : null}
            </div>
          </div>
        </Modal>
      ) : null}
      <Bubbles />
      <div ref={box} popover="manual" className="bl-toasts" aria-live="polite">
        {s.toasts.map((t) => (
          <div key={t.id} role={t.tone === 'error' ? 'alert' : 'status'} className={`ds-toast ds-toast--${t.tone}`} data-testid={`toast-${t.tone}`}>
            <div className="ds-toast__text"><p className="ds-toast__title">{t.title}</p><p className="ds-toast__message">{t.message}</p></div>
            <button type="button" className="ds-toast__dismiss" aria-label="Tutup notifikasi" onClick={() => dismiss(t.id)}>✕</button>
          </div>
        ))}
      </div>
    </>
  );
}

// ---- Data display ----
export function StatCard({ label, value, sub, pct, color, testid }: { label: string; value: React.ReactNode; sub?: string; pct?: number; color?: string; testid?: string }) {
  return (
    <div className="bl-stat" data-testid={testid}>
      <span className="bl-stat-label">{label}</span>
      <span className="bl-stat-value" data-testid={testid ? `${testid}-value` : undefined} style={color ? { color } : undefined}>{value}</span>
      {sub ? <small>{sub}</small> : null}
      {pct === undefined ? null : <span className="bl-meter"><span style={{ width: `${Math.min(pct, 100)}%`, background: color }} /></span>}
    </div>
  );
}

export function Donut({ title, unit, labels, counts, colors, testid }: { title: string; unit?: string; labels: string[]; counts: number[]; colors: string[]; testid?: string }) {
  const total = counts.reduce((a, b) => a + b, 0);
  const R = 42, C = 2 * Math.PI * R;
  let off = 0;
  return (
    <div className="bl-card bl-donut" data-testid={testid}>
      <h3>{title}</h3>
      <div>
        <svg width="124" height="124" viewBox="0 0 124 124" role="img" aria-label={`${title}: ${labels.map((l, i) => `${l} ${counts[i]}`).join(', ')}`}>
          <circle cx="62" cy="62" r={R} fill="none" stroke="var(--rw-surface2)" strokeWidth="16" />
          {total ? counts.map((n, i) => { const len = (n / total) * C, from = off; off += len; return n ? <circle key={labels[i]} cx="62" cy="62" r={R} fill="none" stroke={colors[i]} strokeWidth="16" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-from} transform="rotate(-90 62 62)" /> : null; }) : null}
          <text x="62" y="64" textAnchor="middle" fill="currentColor" className="bl-donut-total">{total}</text>
          {unit ? <text x="62" y="78" textAnchor="middle" className="bl-donut-unit">{unit}</text> : null}
        </svg>
        <ul>{labels.map((l, i) => <li key={l}><i style={{ background: colors[i] }} />{l}<b>{counts[i]}</b><small>{total ? Math.round((counts[i] / total) * 1000) / 10 : 0}%</small></li>)}</ul>
      </div>
    </div>
  );
}

export interface Part { label: string; value: number; color: string }
export function StackBars({ rows, legend, testid }: { rows: { label: string; parts: Part[] }[]; legend: { label: string; color: string }[]; testid?: string }) {
  return (
    <div data-testid={testid}>
      <p className="bl-legend">{legend.map((l) => <span key={l.label}><i style={{ background: l.color }} />{l.label}</span>)}</p>
      {rows.map((r) => {
        const total = r.parts.reduce((s, p) => s + p.value, 0) || 1;
        const text = r.parts.map((p) => `${p.label} ${p.value}`).join(', ');
        return (
          <div className="bl-bar-row" key={r.label} {...tip(`${r.label}: ${text}`)}>
            <span className="bl-bar-label">{r.label}</span>
            <span className="bl-bar" role="img" aria-label={`${r.label}: ${text}`}>{r.parts.map((p) => (p.value ? <span key={p.label} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} /> : null))}</span>
            <span className="bl-bar-n">{r.parts.map((p) => p.value).join(' / ')}</span>
          </div>
        );
      })}
    </div>
  );
}

// A short definition next to a heading. Click, not hover, so it works by touch and keyboard.
export function Info({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="bl-info" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
      <button type="button" className="bl-icon-btn" aria-label="Info" aria-expanded={open} onClick={() => setOpen(!open)}>i</button>
      {open ? <span role="note">{children}</span> : null}
    </span>
  );
}

export const Empty = ({ children, testid }: { children: React.ReactNode; testid?: string }) => <p className="bl-empty" data-testid={testid}>{children}</p>;

export function Pager({ page, pages, info, onPage }: { page: number; pages: number; info: string; onPage: (p: number) => void }) {
  return (
    <nav aria-label="Halaman" className="bl-pager">
      <span data-testid="page-info">{info}</span>
      <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)}>Sebelumnya</button>
      <span>{page} / {pages}</span>
      <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)}>Berikutnya</button>
    </nav>
  );
}
