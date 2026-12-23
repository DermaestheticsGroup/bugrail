// Browser check: a failed load of the local database engine recovers by itself, and stops at a retry button when it keeps failing.
// PLAYWRIGHT_CORE=<path> CHROME=<binary> E2E_EMAIL=<user> E2E_PW=<password> node scripts/db-open-retry-e2e.cjs <workspace id>
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const B = process.env.E2E_URL || 'http://localhost:3200';
const WS = process.argv[2];
let failed = 0;
const step = async (name, fn) => { try { console.log('PASS', name, (await fn()) ?? ''); } catch (e) { failed++; console.log('FAIL', name, String(e.message || e).slice(0, 300)); } };
const eq = (a, b, what) => { if (a !== b) throw new Error(`${what}: got ${a}, expected ${b}`); };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME });
  const ctx = await browser.newContext();
  let p = await ctx.newPage();
  await p.goto(`${B}/login`);
  await p.fill('input[name=email]', process.env.E2E_EMAIL);
  await p.fill('input[name=password]', process.env.E2E_PW);
  await Promise.all([p.waitForURL(/\/w\//, { timeout: 30000 }), p.click('button[type=submit]')]);
  await p.waitForSelector('[data-testid=pending]', { timeout: 30000 });
  await p.close();

  // Fails the engine's own fetch of its inlined wasm while `failures` lasts, the way the browser reports it.
  let failures = 0, loads = 0;
  await ctx.exposeFunction('__failEngine', () => { loads++; return failures-- > 0; });
  await ctx.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (u, o) => {
      if (String(u).startsWith('data:application/wasm') && await window.__failEngine()) throw new TypeError('Failed to fetch');
      return real(u, o);
    };
  });
  const open = async (n) => { failures = n; loads = 0; p = await ctx.newPage(); await p.goto(`${B}/w/${encodeURIComponent(WS)}/dashboard`); };
  const ready = () => p.waitForSelector('[data-testid=pending]', { timeout: 12000 });

  await step('one failure recovers without the user', async () => {
    await open(1);
    try { await ready(); } catch { throw new Error(`stuck on: ${(await p.locator('body').innerText()).slice(0, 150)}`); }
    eq(loads, 2, 'engine loads');
  });
  await p.close();
  await step('a lasting failure stops after two reloads and shows the button', async () => {
    await open(1000);
    await p.waitForSelector('[role=alert] button:has-text("Coba lagi")', { timeout: 12000 });
    await p.waitForTimeout(4000);
    eq(loads, 3, 'engine loads');
    if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
  });
  await step('the button opens the app once the cause is gone', async () => { failures = 0; await p.click('[role=alert] button', { timeout: 5000 }); await ready(); });
  await step('a good start resets the count', async () => eq(await p.evaluate(() => sessionStorage.getItem('bugrail.bootReloads')), null, 'count'));
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
