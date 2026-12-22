// Browser check of the ported flows, on a throwaway database: files, test cases, run, approval, bugs, evidence rules, linked
// auto-pass, two-device sync, offline create, comments. It writes data, so never point it at a real server.
// PLAYWRIGHT_CORE=<path> CHROME=<binary> E2E_EMAIL=<admin> E2E_PW=<password> node scripts/legacy-port-e2e.cjs <profile dir> <workspace id>
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const [DIR, WS] = process.argv.slice(2);
const B = process.env.E2E_URL || 'http://localhost:3200';
const W = `${B}/w/${encodeURIComponent(WS)}`;
const tag = `E2E ${Date.now().toString(36)}`;
let failed = 0;
const step = async (name, fn) => { try { const d = await fn(); console.log('PASS', name, d === undefined ? '' : JSON.stringify(d).slice(0, 160)); } catch (e) { failed++; console.log('FAIL', name, String(e.message || e).slice(0, 400)); } };
const until = async (what, fn, ms = 20000) => { const t = Date.now(); for (;;) { let v; try { v = await fn(); } catch { /* retry */ } if (v) return v; if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
// Next keeps visited screens mounted but hidden: every locator must mean the visible one.
const V = (p, sel) => p.locator(`${sel}:visible`);
// BugRail's own dropdown: press it, then the option.
const pick = async (p, at, value) => { await at.click(); await V(p, `[role=listbox] [data-option="${value}"]`).click(); };
const synced = (p) => until('synced', async () => /tersinkron/.test(await V(p, '[data-testid=pending]').first().textContent()), 60000);

async function device(name, errors) {
  const ctx = await chromium.launchPersistentContext(`${DIR}/${name}`, { headless: true, viewport: { width: 1440, height: 900 }, executablePath: process.env.CHROME });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${String(e).slice(0, 200)}`));
  await p.goto(`${B}/login`);
  await p.fill('input[name=email]', process.env.E2E_EMAIL);
  await p.fill('input[name=password]', process.env.E2E_PW);
  await Promise.all([p.waitForURL(/\/w\//, { timeout: 60000 }), p.click('button[type=submit]')]);
  await p.waitForSelector('[data-testid=pending]', { timeout: 60000 });
  await synced(p);
  return { ctx, p };
}

(async () => {
  const errors = [];
  const { ctx, p } = await device('one', errors);
  let file = '';
  const bugForm = () => V(p, 'form[aria-label="Bug form"]');
  const tcRow = () => V(p, `[data-testid=tc-table] tr:has-text("${tag} skenario")`);
  const saveStatus = async (note, link) => {
    const f = V(p, 'form[aria-label="Status change"]');
    await f.waitFor();
    await f.locator('[aria-label=Keterangan]').fill(note);
    if (link) await f.locator('[aria-label=Evidence]').fill(link);
    await f.locator('button[type=submit]').click();
  };
  const bugUrl = async () => `${W}/bugs/${file}`;

  await step('create a file', async () => {
    await p.goto(`${W}/testcases`);
    await V(p, '[aria-label="Nama file baru"]').fill(tag);
    await V(p, 'button:has-text("Tambah file")').click();
    await V(p, `[data-testid=file-list] a:has-text("${tag}")`).click();
    await V(p, 'button:has-text("+ Test Case")').waitFor();
    file = p.url().split('/testcases/')[1];
  });
  await step('create a test case; the server gives it a code', async () => {
    await V(p, 'button:has-text("+ Test Case")').click();
    const f = V(p, 'form[aria-label="Test case form"]');
    await f.locator('[aria-label=Module]').fill('Login');
    await f.locator('label:has-text("Scenario") input').fill(`${tag} skenario`);
    await f.locator('label:has-text("Test Step") textarea').fill('buka halaman login\ntekan tombol masuk');
    await f.locator('label:has-text("Test Data") textarea').fill('email: a@b.c\nsandi: salah');
    await f.locator('label:has-text("Expected Result") textarea').fill('muncul pesan gagal');
    await f.locator('button[type=submit]').click();
    return until('code', async () => (/[A-Z]{3}-\d{4,}/.exec(await tcRow().first().textContent()) || [])[0]);
  });
  await step('Failed needs evidence; the run is saved', async () => {
    await tcRow().locator('button:has-text("Run")').click();
    const f = V(p, 'form[aria-label="Run test case"]');
    await pick(p, f.locator('.bc-trigger').first(), 'Failed');
    await f.locator('textarea').first().fill('server menjawab 500');
    await f.locator('button[type=submit]').click();
    if (!(await f.count())) throw new Error('saved without evidence');
    await f.locator('[aria-label=Evidence]').fill('https://bukti.test/1');
    await f.locator('button[type=submit]').click();
    await until('Failed', async () => /Failed/.test(await tcRow().first().textContent()));
  });
  await step('a bug from the failed test case is prefilled and keeps line breaks', async () => {
    await tcRow().locator(':is(a, button):has-text("Bug")').first().click();
    await bugForm().waitFor({ timeout: 20000 });
    const data = await bugForm().locator('[aria-label="Test Data"]').inputValue();
    if (data !== 'email: a@b.c\nsandi: salah') throw new Error(`test data ${JSON.stringify(data)}`);
    await bugForm().locator('[aria-label="Bug Title"]').fill(`${tag} bug satu`);
    await pick(p, bugForm().locator('[data-control=Severity]'), 'High');
    await pick(p, bugForm().locator('[data-control=Priority]'), 'High');
    const due = await bugForm().locator('[data-control="Due date"]').getAttribute('data-value');
    if (!due) throw new Error('no due date suggested');
    if (!(await bugForm().locator('[aria-label="Attachment, URL per baris"]').inputValue())) await bugForm().locator('[aria-label="Attachment, URL per baris"]').fill('https://bukti.test/1');
    await bugForm().locator('button[type=submit]').click();
    await bugForm().waitFor({ state: 'detached' });
    await p.goto(await bugUrl());
    return { due, row: await until('bug code', async () => (/BUG-\d{4,}/.exec(await V(p, `[data-testid=bug-table] tr:has-text("${tag} bug satu")`).textContent()) || [])[0]) };
  });
  await step('Closed is refused without evidence, then passes the linked test case', async () => {
    await V(p, `[data-testid=bug-table] tr:has-text("${tag} bug satu") a`).first().click();
    await V(p, '[data-testid=bug-title]').waitFor();
    await pick(p, V(p, '[data-control="Ubah status"]'), 'CLOSED');
    await saveStatus('sudah dicek');
    if (!(await V(p, 'form[aria-label="Status change"]').count())) throw new Error('closed without evidence');
    await saveStatus('sudah dicek', 'https://bukti.test/fix');
    await V(p, 'button:has-text("Aktivitas")').click();
    await until('timeline', async () => /https:\/\/bukti\.test\/fix/.test(await V(p, '[data-testid=timeline]').textContent()));
    await p.goto(`${W}/testcases/${file}`);
    await until('auto-pass', async () => /Passed/.test(await tcRow().first().textContent()), 40000);
  });
  await step('approval is recorded', async () => {
    await tcRow().locator('button:has-text("Approval")').click();
    await V(p, 'form[aria-label=Approval] button[type=submit]').click();
    await until('Approved', async () => /Approved/.test(await tcRow().locator('[data-testid=review-state]').textContent()));
  });

  const two = await device('two', errors);
  await step('a second device sees it all', async () => {
    await two.p.goto(`${W}/testcases/${file}`);
    await until('row', async () => /Passed.*Approved/s.test(await V(two.p, `[data-testid=tc-table] tr:has-text("${tag} skenario")`).textContent()));
  });
  await step('offline: a bug is saved without a number, survives a reload, and gets one online', async () => {
    await p.goto(await bugUrl());
    await V(p, '[data-testid=bug-table]').waitFor();
    await ctx.setOffline(true);
    await V(p, 'button:has-text("+ Buat Bug")').click();
    const set = (l, v) => bugForm().locator(`[aria-label="${l}"]`).fill(v);
    await set('Module', 'Login'); await set('Bug Title', `${tag} bug offline`); await set('Steps to Reproduce', 'matikan jaringan lalu simpan'); await set('Expected Result', 'tersimpan di perangkat'); await set('Actual Result', 'belum bernomor');
    await set('Attachment, URL per baris', 'https://bukti.test/2');
    await pick(p, bugForm().locator('[data-control=Severity]'), 'Low');
    await bugForm().locator('button[type=submit]').click();
    await bugForm().waitFor({ state: 'detached' });
    const row = V(p, `[data-testid=bug-table] tr:has-text("${tag} bug offline")`);
    await until('no number', async () => /menunggu nomor/.test(await row.textContent()));
    await p.reload();
    await until('after reload', async () => /menunggu nomor/.test(await row.textContent()), 40000);
    await ctx.setOffline(false);
    return until('number', async () => (/BUG-\d{4,}/.exec(await row.textContent()) || [])[0], 60000);
  });
  await step('a comment reaches the other device', async () => {
    await V(p, `[data-testid=bug-table] tr:has-text("${tag} bug satu") a`).first().click();
    await V(p, '[aria-label=Komentar]').fill('halo dari perangkat satu');
    await V(p, 'button:has-text("Kirim")').click();
    const url = p.url();
    await synced(p);
    await two.p.goto(url);
    await until('comment', async () => /halo dari perangkat satu/.test(await V(two.p, 'main').textContent()), 40000);
  });
  await step('Report QA counts this work', async () => {
    await p.goto(`${W}/reportqa`);
    return until('count', async () => { const t = await V(p, 'main').textContent(); return /Total aktivitas\s*[1-9]/.test(t) && t.slice(0, 0) + /Total aktivitas\s*(\d+)/.exec(t)[1]; });
  });
  await step('no page errors', async () => { if (errors.length) throw new Error(errors.join(' | ')); });
  await ctx.close(); await two.ctx.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
