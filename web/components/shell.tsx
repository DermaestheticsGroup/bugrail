'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Fragment, useEffect, useRef, useState } from 'react';
import { ALL_WS, allowedWorkspaces, hrefFor, navBySlug, navFor } from '@/lib/client/nav';
import { CLOCK_LIMIT_MS } from '@/lib/client/sync-engine';
import { useApp } from './app-provider';
import { MenuIcon, Select, tip } from './controls';
import NavIcon from './nav-icon';
import { Avatar, Loading, Overlays } from './ds';
import { userName } from '@/lib/domain/notifications';
import NotifBell from './notif-bell';
import RejectedPanel from './rejected-panel';

// Sidebar section labels, in Rewind's grouped-sidebar style; the order still comes from NAV.
const groupOf = (slug: string) =>
  ['import-export', 'activity'].includes(slug) ? 'Data' : ['master/status', 'master/level', 'users', 'roles', 'workspaces', 'settings'].includes(slug) ? 'Admin' : '';

function Badge() {
  const { sync } = useApp();
  const last = sync.lastPullAt ? new Date(sync.lastPullAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : 'belum pernah';
  // The pending count shows offline too: that is when it matters most.
  const label = sync.pending > 0 ? `${sync.pending} belum terkirim` : sync.syncing ? 'menyinkronkan' : 'tersinkron';
  return (
    <p data-testid="sync-badge" {...tip(`Sinkron terakhir: ${last}`)}>
      <span data-testid="conn">{sync.online ? 'online' : 'offline'}</span><span className="br-sep"> · </span><span data-testid="pending">{label}</span><span className="br-last"> · {last}</span>
      {sync.error ? <span role="alert"> · {sync.error}</span> : null}
    </p>
  );
}

// `children` is the current screen. Everything else is shell: nav (gated by the local role matrix), workspace picker, banners.
export default function Shell({ ws, slug, children }: { ws: string; slug: string; children: React.ReactNode }) {
  const app = useApp();
  const router = useRouter();
  const path = usePathname();

  useEffect(() => { if (app.phase === 'anon') router.replace('/login'); }, [app.phase, router]);
  // Below 1024px the sidebar is a drawer. It closes when a link has been followed.
  const [menu, setMenu] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null), side = useRef<HTMLElement>(null);
  const [at, setAt] = useState(path);
  if (at !== path) { setAt(path); setMenu(false); }
  const closeMenu = () => { setMenu(false); menuBtn.current?.focus(); };
  useEffect(() => { if (menu) side.current?.querySelector<HTMLElement>('[aria-current=page], nav a')?.focus({ preventScroll: true }); }, [menu]);
  // Keep the session-expired state visible but never discard local data: the same user's next login pushes the outbox.
  useEffect(() => { if (app.sync.auth === 'expired') router.replace('/login?expired=1'); }, [app.sync.auth, router]);

  // Legacy: a trackpad pinch (sent as ctrl + wheel) must not zoom the app by accident. Keyboard zoom still works.
  useEffect(() => {
    const stop = (e: WheelEvent) => { if (e.ctrlKey) e.preventDefault(); };
    window.addEventListener('wheel', stop, { passive: false });
    return () => window.removeEventListener('wheel', stop);
  }, []);

  if (app.phase === 'booting') return <div data-testid="booting"><Loading message="Membuka data…" /></div>;
  if (app.phase === 'error') return (
    <div role="alert" className="bl-empty">
      <p>Database di browser ini tidak bisa dibuka: {app.error}</p>
      <button type="button" className="ds-button ds-button--filled" onClick={() => window.location.reload()}>Coba lagi</button>
    </div>
  );
  if (app.phase !== 'ready' || !app.config) return null;

  const { me, workspaces, rolePermissions } = app.config;
  const items = navFor(me.role, rolePermissions[me.role] ? rolePermissions : null);
  const current = navBySlug(slug);
  const choices = allowedWorkspaces(me.role, me.workspaceIds, workspaces.map((w) => w.id));
  const nameOf = (id: string) => (id === ALL_WS ? 'Semua workspace' : workspaces.find((w) => w.id === id)?.name ?? id);
  const blocked = Math.abs(app.sync.skewMs) > CLOCK_LIMIT_MS;

  return (
    <div className={app.sync.online ? 'br-app' : 'br-app br-offline'}>
      <div className="br-window">
        {menu ? <div className="br-scrim" onClick={closeMenu} /> : null}
        <aside ref={side} id="br-side" className="br-side" data-open={menu || undefined} onKeyDown={(e) => { if (menu && e.key === 'Escape') closeMenu(); }}>
          <header>
            <span className="br-brand"><span className="br-mark">B</span>BugRail</span>
            {choices.length > 1 ? (
              <Select aria-label="Workspace" value={ws} onChange={(e) => router.push(hrefFor(e.target.value, slug))}>
                {choices.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}
              </Select>
            ) : <span className="br-ws">{nameOf(ws)}</span>}
          </header>
          <nav aria-label="Main">
            {/* Every page lists every link, so Next prefetches them all while online and soft navigation keeps working offline. */}
            {items.map((n, i) => (
              <Fragment key={n.slug}>
                {groupOf(n.slug) !== groupOf(items[i - 1]?.slug ?? '') ? <div className="br-group">{groupOf(n.slug)}</div> : null}
                <Link href={hrefFor(ws, n.slug)} aria-current={path === hrefFor(ws, n.slug) || path.startsWith(`${hrefFor(ws, n.slug)}/`) ? 'page' : undefined}><NavIcon slug={n.slug} />{n.title}</Link>
              </Fragment>
            ))}
            <div className="br-group">Apps</div>
            <Link href="/rewind"><NavIcon slug="rewind" />Rewind</Link>
          </nav>
          <div className="br-foot">
            <div className="br-me"><Avatar name={userName(me.email)} /><span {...tip(me.email)}>{userName(me.email)}</span></div>
            <div className="br-foot-row">
              <button type="button" onClick={() => void app.logout()}>Keluar</button>
            </div>
          </div>
        </aside>
        <div className="br-panel" inert={menu}>
          <div className="br-head">
            <button ref={menuBtn} type="button" className="br-menu" aria-label="Menu" aria-expanded={menu} aria-controls="br-side" onClick={() => setMenu(true)}><MenuIcon /></button>
            <div className="br-title">
              <h1>{current?.title ?? slug}</h1>
              <p>{current?.sub}</p>
            </div>
            <div className="br-actions">
              <Badge />
              <NotifBell ws={ws} />
            </div>
          </div>
          <div className="br-banners">
            {blocked ? <p role="alert" data-testid="clock-banner">Jam perangkat ini selisih lebih dari 5 menit dengan server. Edit dihentikan sampai jamnya dibetulkan.</p> : null}
            <RejectedPanel />
          </div>
          <main>
            {current?.onlineOnly && !app.sync.online ? <p data-testid="needs-connection">Halaman ini perlu koneksi internet.</p> : children}
          </main>
        </div>
      </div>
      <Overlays />
    </div>
  );
}
