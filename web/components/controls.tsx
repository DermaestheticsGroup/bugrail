'use client';
/* BugRail's own form controls, in place of the ones the browser draws. Select takes the same <option> children as the native tag, and every control's
   onChange receives { target: { value } }, so a screen reads the same with either. Popups use the Popover API: they sit in the top
   layer, so a dialog or a scrolling table never clips them. On a phone a popup becomes a bottom sheet (styles/controls.css). */
import { Children, Fragment, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { addDays, addMonths, clampDay, dayLabel, dayLong, inRange, isDay, monthGrid, monthLabel } from '@/lib/client/calendar';
import { wibToday } from '@/lib/domain/metrics';

type Change = (e: { target: { value: string } }) => void;
const emit = (onChange: Change | undefined, value: string) => onChange?.({ target: { value } });

const Icon = ({ d }: { d: string }) => <svg className="bc-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
const CHEVRON = 'M6 9l6 6 6-6', CHECK = 'M5 12.5l4.5 4.5L19 7.5', CROSS = 'M6 6l12 12M18 6L6 18', SEARCH = 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M20 20l-4-4';
const CAL = 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4', LEFT = 'M15 6l-6 6 6 6', RIGHT = 'M9 6l6 6-6 6', MENU = 'M4 7h16M4 12h16M4 17h16', FILTER = 'M4 6h16M7 12h10M10 18h4', UPLOAD = 'M12 16V5M7 10l5-5 5 5M5 20h14';
export const MenuIcon = () => <Icon d={MENU} />;

const isPhone = () => window.matchMedia('(max-width: 640px)').matches;

// Puts a popup under its control, or above it when there is more room there.
function place(pop: HTMLElement, anchor: HTMLElement) {
  if (isPhone()) { pop.style.cssText = ''; return; }
  const a = anchor.getBoundingClientRect(), gap = 6, edge = 8;
  pop.style.minWidth = `${a.width}px`;
  const below = window.innerHeight - a.bottom - gap - edge, above = a.top - gap - edge;
  const up = below < Math.min(pop.scrollHeight, 340) && above > below;
  pop.style.maxHeight = `${Math.max(140, Math.min(380, up ? above : below))}px`;
  pop.style.left = `${Math.max(edge, Math.min(a.left, window.innerWidth - pop.offsetWidth - edge))}px`;
  pop.style.top = up ? `${a.top - gap - pop.offsetHeight}px` : `${a.bottom + gap}px`;
}

function Popup({ anchor, onClose, title, children, className = '' }: { anchor: React.RefObject<HTMLElement | null>; onClose: () => void; title: string; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useLayoutEffect(() => {
    const pop = ref.current, at = anchor.current;
    if (!pop || !at) return;
    pop.showPopover();
    const redo = () => place(pop, at);
    redo();
    // Another popup, Escape or a click elsewhere closes it: the browser does that for popover="auto" and tells us here.
    const toggled = (e: Event) => { if ((e as ToggleEvent).newState === 'closed') close.current(); };
    pop.addEventListener('toggle', toggled);
    window.addEventListener('resize', redo);
    window.addEventListener('scroll', redo, true);
    const size = new ResizeObserver(redo);
    size.observe(pop);
    return () => { size.disconnect(); pop.removeEventListener('toggle', toggled); window.removeEventListener('resize', redo); window.removeEventListener('scroll', redo, true); };
  }, [anchor]);
  // Inside a <label>, a click would otherwise be passed on to the control and open the popup again.
  return <div ref={ref} popover="auto" className={`bc-pop ${className}`} data-popup="" onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}><p className="bc-pop-title" aria-hidden="true">{title}</p>{children}</div>;
}

// Open state for a button with a popup. The press that light-dismisses the popup must not open it again.
function usePopup() {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus({ preventScroll: true }); };
  const trigger = {
    ref: btn,
    onPointerDown: () => { was.current = open; },
    onClick: () => { if (was.current) { was.current = false; setOpen(false); } else setOpen(true); },
  };
  return { open, setOpen, btn, close, trigger };
}

// ---- Select ----
interface Opt { value: string; label: string; disabled?: boolean }
const text = (n: React.ReactNode): string => (typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(text).join('') : isValidElement<{ children?: React.ReactNode }>(n) ? text(n.props.children) : '');
function readOptions(children: React.ReactNode): Opt[] {
  return Children.toArray(children).flatMap((c) => {
    if (!isValidElement<{ value?: string; disabled?: boolean; children?: React.ReactNode }>(c)) return [];
    if (c.type === Fragment) return readOptions(c.props.children);
    const label = text(c.props.children);
    return [{ value: c.props.value ?? label, label, disabled: c.props.disabled }];
  });
}

const SEARCH_FROM = 9; // longer lists get a search box

/* `menu` is for a select that is really a list of actions ("Ubah status…"): its empty first option is only the caption. */
export function Select({ value, onChange, children, disabled, required, menu, 'aria-label': label }: { value: string; onChange?: Change; children: React.ReactNode; disabled?: boolean; required?: boolean; menu?: boolean; 'aria-label'?: string }) {
  const all = readOptions(children);
  const current = all.find((o) => o.value === value);
  const { open, btn, close, setOpen, trigger } = usePopup();
  const id = useId();
  const openKeys = (e: React.KeyboardEvent) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); } };
  return (
    <span className="bc-select">
      <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={label ? (current?.label && !menu ? `${label}: ${current.label}` : label) : undefined}
        data-control={label} data-value={value} disabled={disabled} className="bc-trigger" onKeyDown={openKeys} {...trigger}>
        <span className={`bc-value${value ? '' : ' bc-placeholder'}`}>{current?.label || value || '-'}</span><Icon d={CHEVRON} />
      </button>
      {required ? <input className="bc-required" tabIndex={-1} aria-hidden="true" required value={value} onChange={() => undefined} /> : null}
      {open ? (
        <Popup anchor={btn} title={label ?? all[0]?.label ?? ''} onClose={() => setOpen(false)}>
          <OptionList id={id} label={label ?? 'Pilihan'} options={menu ? all.filter((o) => o.value) : all} value={value} onPick={(v) => { close(); if (v !== value) emit(onChange, v); }} onTab={() => close()} />
        </Popup>
      ) : null}
    </span>
  );
}

function OptionList({ id, label, options, value, onPick, onTab }: { id: string; label: string; options: Opt[]; value: string; onPick: (v: string) => void; onTab: () => void }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)));
  const at = Math.min(active, shown.length - 1);
  const search = options.length >= SEARCH_FROM;
  const list = useRef<HTMLDivElement>(null), box = useRef<HTMLInputElement>(null);
  const typed = useRef({ s: '', t: 0 });
  // On a touch screen the keyboard would cover the list, so the search box waits to be tapped.
  useEffect(() => { (search && window.matchMedia('(pointer: fine)').matches ? box.current : list.current)?.focus({ preventScroll: true }); }, [search]);
  useEffect(() => { list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }); }, [at, q]);
  const step = (from: number, d: number) => { for (let i = from + d; i >= 0 && i < shown.length; i += d) if (!shown[i].disabled) return i; return from; };
  const keys = (e: React.KeyboardEvent) => {
    const go = (i: number) => { e.preventDefault(); setActive(i); };
    if (e.key === 'ArrowDown') go(step(at, 1));
    else if (e.key === 'ArrowUp') go(step(at, -1));
    else if (e.key === 'Home' && !search) go(step(-1, 1));
    else if (e.key === 'End' && !search) go(step(shown.length, -1));
    else if (e.key === 'Enter' || (e.key === ' ' && !search)) { e.preventDefault(); const o = shown[at]; if (o && !o.disabled) onPick(o.value); }
    else if (e.key === 'Tab') { e.preventDefault(); onTab(); }
    else if (!search && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      const now = Date.now();
      typed.current = { s: (now - typed.current.t < 700 ? typed.current.s : '') + e.key.toLowerCase(), t: now };
      const i = shown.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.s));
      if (i >= 0) go(i);
    }
  };
  const activeId = shown[at] ? `${id}-${at}` : undefined;
  return (
    <div className="bc-options" onKeyDown={keys}>
      {search ? <input ref={box} className="bc-option-search" role="combobox" aria-expanded="true" aria-controls={id} aria-activedescendant={activeId} aria-label={`Cari ${label}`} placeholder="Cari…" autoComplete="off" value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} /> : null}
      <div ref={list} id={id} role="listbox" aria-label={label} tabIndex={-1} aria-activedescendant={activeId} className="bc-list">
        {shown.map((o, i) => (
          <div key={`${o.value}-${i}`} id={`${id}-${i}`} role="option" aria-selected={o.value === value} aria-disabled={o.disabled || undefined} data-option={o.value} data-active={i === at ? '' : undefined} className="bc-option"
            onPointerMove={() => { if (i !== at && !o.disabled) setActive(i); }} onClick={() => { if (!o.disabled) onPick(o.value); }}>
            <span>{o.label}</span>{o.value === value ? <Icon d={CHECK} /> : null}
          </div>
        ))}
        {shown.length ? null : <p className="bc-none">Tidak ada yang cocok.</p>}
      </div>
    </div>
  );
}

// ---- Text input with suggestions (was <datalist>). Free text stays allowed. ----
export function Combo({ options, value, onChange, disabled, required, 'aria-label': label }: { options: string[]; value: string; onChange: Change; disabled?: boolean; required?: boolean; 'aria-label': string }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null), pop = useRef<HTMLDivElement>(null);
  const id = useId();
  const q = value.trim().toLowerCase();
  const hits = options.filter((o) => o.toLowerCase().includes(q) && o !== value).slice(0, 50);
  const show = open && hits.length > 0;
  useLayoutEffect(() => {
    const p = pop.current, a = input.current;
    if (!show || !p || !a) return;
    p.showPopover();
    const redo = () => { place(p, a); if (isPhone()) { const r = a.getBoundingClientRect(); p.style.cssText = `left:${r.left}px;top:${r.bottom + 6}px;width:${r.width}px`; } };
    redo();
    window.addEventListener('scroll', redo, true); window.addEventListener('resize', redo);
    return () => { window.removeEventListener('scroll', redo, true); window.removeEventListener('resize', redo); };
  }, [show, hits.length]);
  useEffect(() => { pop.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const pick = (v: string) => { emit(onChange, v); setOpen(false); setActive(-1); };
  return (
    <span className="bc-combo">
      <input ref={input} role="combobox" aria-label={label} aria-autocomplete="list" aria-expanded={show} aria-controls={show ? id : undefined} aria-activedescendant={show && active >= 0 ? `${id}-${active}` : undefined} autoComplete="off" value={value} disabled={disabled} required={required}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={() => setOpen(false)} onChange={(e) => { emit(onChange, e.target.value); setOpen(true); setActive(-1); }}
        onKeyDown={(e) => {
          if (!show) { if (e.key === 'ArrowDown') setOpen(true); return; }
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, hits.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, -1)); }
          else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(hits[active]); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); }
        }} />
      {show ? (
        <div ref={pop} popover="manual" className="bc-pop bc-pop-inline" onPointerDown={(e) => e.preventDefault()} onClick={(e) => e.preventDefault()}>
          <div id={id} role="listbox" aria-label={label} className="bc-list">{hits.map((o, i) => <div key={o} id={`${id}-${i}`} role="option" aria-selected={i === active} data-active={i === active ? '' : undefined} className="bc-option" onClick={() => pick(o)}><span>{o}</span></div>)}</div>
        </div>
      ) : null}
    </span>
  );
}

// ---- Date, with an optional time ----
const WEEKDAYS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];

export function DateField({ value, onChange, min, max, time, disabled, 'aria-label': label }: { value: string; onChange: Change; min?: string; max?: string; time?: boolean; disabled?: boolean; 'aria-label': string }) {
  const { open, btn, close, setOpen, trigger } = usePopup();
  const day = value.slice(0, 10), hm = value.slice(11, 16);
  const shown = isDay(day) ? `${dayLabel(day)}${time ? `, ${hm}` : ''}` : '';
  return (
    <span className="bc-select bc-date">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={shown ? `${label}: ${shown}` : label} data-control={label} data-value={value} disabled={disabled} className="bc-trigger" {...trigger}>
        <Icon d={CAL} /><span className={`bc-value${shown ? '' : ' bc-placeholder'}`}>{shown || label}</span>
      </button>
      {open ? (
        <Popup anchor={btn} title={label} className="bc-pop-date" onClose={() => setOpen(false)}>
          <Calendar label={label} day={isDay(day) ? day : ''} min={min} max={max}
            onPick={(d) => { emit(onChange, time ? `${d}T${hm || '17:00'}` : d); if (!time) close(); }}>
            {time ? <Time value={hm || '17:00'} disabled={!isDay(day)} onChange={(t) => emit(onChange, `${day}T${t}`)} /> : null}
            <div className="bc-date-foot">
              <button type="button" disabled={!value} onClick={() => { emit(onChange, ''); close(); }}>Kosongkan</button>
              {time ? <button type="button" className="primary" onClick={() => close()}>Selesai</button> : <button type="button" disabled={!inRange(wibToday(), min, max)} onClick={() => { emit(onChange, wibToday()); close(); }}>Hari ini</button>}
            </div>
          </Calendar>
        </Popup>
      ) : null}
    </span>
  );
}

function Calendar({ label, day, min, max, onPick, children }: { label: string; day: string; min?: string; max?: string; onPick: (d: string) => void; children: React.ReactNode }) {
  const today = wibToday();
  const [cursor, setCursor] = useState(() => clampDay(day || today, min, max));
  const grid = useRef<HTMLDivElement>(null);
  const follow = useRef(true); // move focus with the keyboard, not when a month button was pressed
  useEffect(() => { if (follow.current) grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true }); }, [cursor]);
  const move = (d: string, focus: boolean) => { follow.current = focus; setCursor(clampDay(d, min, max)); };
  const keys = (e: React.KeyboardEvent) => {
    const w = (new Date(`${cursor}T00:00:00Z`).getUTCDay() + 6) % 7;
    const to: Record<string, () => string> = {
      ArrowLeft: () => addDays(cursor, -1), ArrowRight: () => addDays(cursor, 1), ArrowUp: () => addDays(cursor, -7), ArrowDown: () => addDays(cursor, 7),
      Home: () => addDays(cursor, -w), End: () => addDays(cursor, 6 - w), PageUp: () => addMonths(cursor, e.shiftKey ? -12 : -1), PageDown: () => addMonths(cursor, e.shiftKey ? 12 : 1),
    };
    if (to[e.key]) { e.preventDefault(); move(to[e.key](), true); }
  };
  const days = monthGrid(cursor), month = cursor.slice(0, 7);
  const canPrev = !min || `${month}-01` > min.slice(0, 10), canNext = !max || addMonths(`${month}-01`, 1) <= max.slice(0, 10);
  return (
    <div role="dialog" aria-label={label} className="bc-cal">
      <div className="bc-cal-head">
        <button type="button" className="bl-icon-btn" aria-label="Bulan sebelumnya" disabled={!canPrev} onClick={() => move(addMonths(cursor, -1), false)}><Icon d={LEFT} /></button>
        <strong aria-live="polite">{monthLabel(cursor)}</strong>
        <button type="button" className="bl-icon-btn" aria-label="Bulan berikutnya" disabled={!canNext} onClick={() => move(addMonths(cursor, 1), false)}><Icon d={RIGHT} /></button>
      </div>
      <div className="bc-cal-grid" aria-hidden="true">{WEEKDAYS.map((d) => <span key={d}>{d}</span>)}</div>
      <div ref={grid} className="bc-cal-grid" role="group" aria-label={monthLabel(cursor)} onKeyDown={keys}>
        {days.map((d) => (
          <button key={d} type="button" className="bc-day" tabIndex={d === cursor ? 0 : -1} aria-label={dayLong(d)} aria-pressed={d === day} aria-current={d === today ? 'date' : undefined} data-day={d} data-out={d.slice(0, 7) === month ? undefined : ''} disabled={!inRange(d, min, max)}
            onClick={() => { follow.current = true; setCursor(d); onPick(d); }}>{Number(d.slice(8))}</button>
        ))}
      </div>
      {children}
    </div>
  );
}

const two = (n: number) => String(n).padStart(2, '0');
function Time({ value, onChange, disabled }: { value: string; onChange: (t: string) => void; disabled: boolean }) {
  const [h, m] = value.split(':').map(Number);
  const whole = (v: string, top: number) => Math.max(0, Math.min(top, Math.trunc(Number(v)) || 0));
  return (
    <div className="bc-time" role="group" aria-label="Jam (WIB)">
      <span>Jam</span>
      <NumberField aria-label="Jam" min={0} max={23} pad disabled={disabled} value={h} onChange={(e) => onChange(`${two(whole(e.target.value, 23))}:${two(m)}`)} />
      <span aria-hidden="true">:</span>
      <NumberField aria-label="Menit" min={0} max={59} step={5} pad disabled={disabled} value={m} onChange={(e) => onChange(`${two(h)}:${two(whole(e.target.value, 59))}`)} />
    </div>
  );
}

// ---- Number with its own steppers ----
export function NumberField({ value, onChange, min, max, step = 1, pad, disabled, 'aria-label': label }: { value: number; onChange: Change; min?: number; max?: number; step?: number; pad?: boolean; disabled?: boolean; 'aria-label': string }) {
  // The text being typed, so an empty box or a lone minus is not turned into 0 under the user's cursor.
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  const bump = (d: number) => { setDraft(null); emit(onChange, String(clamp((value || 0) + d * step))); };
  return (
    <span className="bc-number">{/* The input comes first so a <label> around this points at it; CSS puts the minus on the left. */}
      <input type="text" inputMode="numeric" role="spinbutton" aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} autoComplete="off" disabled={disabled} value={draft ?? (pad ? two(value) : String(value))}
        onFocus={(e) => e.target.select()} onBlur={() => setDraft(null)}
        onChange={(e) => { const v = e.target.value.trim(); if (!/^-?\d*$/.test(v)) return; setDraft(v); if (/\d/.test(v)) emit(onChange, String(clamp(Number(v)))); }}
        onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); bump(e.key === 'ArrowUp' ? 1 : -1); } }} />
      <button type="button" tabIndex={-1} className="bc-minus" aria-label={`Kurangi ${label}`} disabled={disabled || (min !== undefined && value <= min)} onClick={() => bump(-1)}>−</button>
      <button type="button" tabIndex={-1} aria-label={`Tambah ${label}`} disabled={disabled || (max !== undefined && value >= max)} onClick={() => bump(1)}>+</button>
    </span>
  );
}

// ---- Colour: a palette plus any hex code ----
const SWATCHES = ['#2563EB', '#0E7490', '#0F766E', '#15803D', '#65A30D', '#CA8A04', '#EA580C', '#DC2626', '#DB2777', '#9333EA', '#4F46E5', '#475569'];
export function ColorField({ value, onChange, 'aria-label': label }: { value: string; onChange: Change; 'aria-label': string }) {
  const { open, btn, close, setOpen, trigger } = usePopup();
  const valid = /^#[0-9a-f]{6}$/i.test(value);
  return (
    <span className="bc-select">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${value}`} data-control={label} data-value={value} className="bc-trigger" {...trigger}>
        <span className="bc-dot" style={{ background: valid ? value : 'transparent' }} /><span className="bc-value">{value.toUpperCase()}</span><Icon d={CHEVRON} />
      </button>
      {open ? (
        <Popup anchor={btn} title={label} onClose={() => setOpen(false)}>
          <div role="dialog" aria-label={label} className="bc-color">
            <div className="bc-swatches">{SWATCHES.map((c) => <button key={c} type="button" aria-label={c} aria-pressed={c === value.toUpperCase()} style={{ background: c }} onClick={() => { emit(onChange, c); close(); }} />)}</div>
            <input aria-label="Kode warna" maxLength={7} spellCheck={false} value={value} onChange={(e) => emit(onChange, e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); close(); } }} />
          </div>
        </Popup>
      ) : null}
    </span>
  );
}

// ---- Search box with its own clear button ----
export function SearchField({ value, onChange, placeholder, 'aria-label': label }: { value: string; onChange: Change; placeholder?: string; 'aria-label'?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <span className="bc-search">
      <Icon d={SEARCH} />
      <input ref={ref} type="search" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => emit(onChange, e.target.value)} />
      {value ? <button type="button" className="bl-icon-btn" aria-label="Hapus pencarian" onClick={(e) => { e.preventDefault(); emit(onChange, ''); ref.current?.focus(); }}><Icon d={CROSS} /></button> : null}
    </span>
  );
}

export function FileButton({ label, accept, multiple, onFiles, children }: { label: string; accept: string; multiple?: boolean; onFiles: (f: File[]) => void; children: React.ReactNode }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" hidden aria-label={label} accept={accept} multiple={multiple} onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length) onFiles(f); }} />
      <button type="button" onClick={() => ref.current?.click()}><Icon d={UPLOAD} />{children}</button>
    </>
  );
}

// ---- Layout helpers ----
// The filter row. On a phone only the first control stays and the rest open with one button, marked when a filter is set (CSS).
export function FilterBar({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return <div role="search" data-open={open || undefined}>{children}<button type="button" className="bc-more" aria-expanded={open} onClick={() => setOpen(!open)}><Icon d={FILTER} />Filter</button></div>;
}

/* A table that turns into a list of cards on a phone. Each cell carries its column's title for that layout; `wide` keeps the
   columns and scrolls sideways instead, for a matrix that is read across. */
export function TableScroll({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (wide) return;
    for (const t of ref.current?.querySelectorAll('table') ?? []) {
      const heads = [...(t.tHead?.rows[0]?.cells ?? [])].map((c) => (c.querySelector('[hidden], input') ? '' : (c.textContent ?? '').replace(/[↑↓]/g, '').trim()));
      for (const b of [...t.tBodies, ...(t.tFoot ? [t.tFoot] : [])]) for (const r of b.rows) for (const c of r.cells) { const h = c.colSpan > 1 ? '' : heads[c.cellIndex] ?? ''; if (c.dataset.label !== h) c.dataset.label = h; }
    }
  });
  return <div ref={ref} className={`bl-scroll${wide ? ' bl-scroll-wide' : ''}`}>{children}</div>;
}

// ---- Hints and validation messages, drawn once for the whole app by <Bubbles /> ----
// Spread on any element: a hint on hover, keyboard focus or tap, and a description for screen readers.
export const tip = (t?: string | null) => (t ? { 'data-tip': t, 'aria-description': t } : {});

function why(el: HTMLInputElement): string {
  const v = el.validity;
  if (v.valueMissing) return 'Wajib diisi.';
  if (v.typeMismatch) return el.type === 'email' ? 'Tulis alamat email yang benar, mis. nama@contoh.com.' : 'Format isian tidak sesuai.';
  return el.validationMessage;
}

export function Bubbles() {
  const [b, setB] = useState<{ el: HTMLElement; text: string; error?: boolean } | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined, first = true;
    const find = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tip]') : null);
    const show = (el: HTMLElement | null, wait: number) => { clearTimeout(timer); if (el) timer = setTimeout(() => { if (el.isConnected) setB({ el, text: el.dataset.tip! }); }, wait); };
    const hide = () => { clearTimeout(timer); setB((c) => (c?.error ? c : null)); };
    const over = (e: PointerEvent) => { if (e.pointerType === 'mouse') { const el = find(e); if (el) show(el, 350); else hide(); } };
    const focus = (e: FocusEvent) => { const el = find(e); if (el === e.target && el?.matches(':focus-visible')) show(el, 0); };
    const tap = (e: PointerEvent) => { const el = e.pointerType === 'mouse' ? null : find(e); if (el && !el.closest('button, a')) show(el, 0); else hide(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    // The browser's own message is replaced: mark every wrong field, then point at the first one.
    const invalid = (e: Event) => {
      e.preventDefault();
      const el = e.target as HTMLInputElement;
      const field = (el.classList.contains('bc-required') ? el.parentElement?.querySelector<HTMLElement>('button') : el) ?? el;
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-description', why(el));
      if (!first) return;
      first = false;
      setTimeout(() => { first = true; });
      field.focus();
      field.scrollIntoView({ block: 'nearest' });
      setB({ el: field, text: why(el), error: true });
    };
    const fixed = (e: Event) => {
      const el = e.target instanceof Element ? e.target.closest('[aria-invalid]') : null;
      if (el) { el.removeAttribute('aria-invalid'); el.removeAttribute('aria-description'); }
      setB(null);
    };
    const on: [string, (e: never) => void][] = [['pointerover', over], ['focusin', focus], ['focusout', hide], ['pointerdown', tap], ['keydown', key], ['invalid', invalid], ['input', fixed], ['click', (e: Event) => { if (e.target instanceof Element && e.target.closest('[aria-invalid]')) fixed(e); }], ['scroll', () => setB((c) => (c?.error ? c : null))]]; // a hint still waiting to show is measured when it shows
    on.forEach(([n, f]) => document.addEventListener(n, f as EventListener, true));
    return () => { clearTimeout(timer); on.forEach(([n, f]) => document.removeEventListener(n, f as EventListener, true)); };
  }, []);
  useLayoutEffect(() => {
    const p = pop.current;
    if (!b || !p) return;
    p.showPopover();
    const a = b.el.getBoundingClientRect(), up = a.bottom + p.offsetHeight + 14 > window.innerHeight;
    p.style.left = `${Math.max(8, Math.min(a.left, window.innerWidth - p.offsetWidth - 8))}px`;
    p.style.top = `${up ? a.top - p.offsetHeight - 6 : a.bottom + 6}px`;
    return () => { if (p.matches(':popover-open')) p.hidePopover(); };
  }, [b]);
  return <div ref={pop} popover="manual" role={b?.error ? 'alert' : 'tooltip'} className={`bc-tip${b?.error ? ' bc-tip-error' : ''}`}>{b?.text}</div>;
}
