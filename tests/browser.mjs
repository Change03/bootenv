/**
 * Browser test for the BootEnv site.
 * Run with:  node tests/browser.mjs
 * Needs a static server on 127.0.0.1:8765 whose root is products/micro-tool-1,
 * and Chromium (see README for the local executable path).
 */
import { chromium } from '/workspace/.tmp/wt/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8765/docs/';
const OUT = new URL('../screenshots/', import.meta.url).pathname;
const EXEC = process.env.CHROME_PATH || '/workspace/.cache/ms-playwright/chromium-1148/chrome-linux/chrome';

fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

const browser = await chromium.launch({
  executablePath: EXEC,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars'],
});

const consoleErrors = [];
const pageErrors = [];
const requests = [];

async function shot(target, path, opts = {}) {
  try {
    await target.screenshot({ path, ...opts });
  } catch (err) {
    console.log('     (retrying screenshot ' + path.split('/').pop() + ': ' + err.message.split('\n')[0] + ')');
    await target.screenshot({ path, ...opts, scale: 'css' });
  }
}

const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
const page = await context.newPage();
page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') consoleErrors.push(`${msg.type()}: ${msg.text()}`); });
page.on('pageerror', (err) => pageErrors.push(String(err)));
page.on('request', (req) => requests.push(req.url()));

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.getElementById('output-code')?.textContent?.includes('SERVER_PORT'));

const outText = async () => (await page.textContent('#output-code')) || '';
const statusText = async () => (await page.textContent('#status')) || '';

// 1. default sample renders with the dash rule applied
let text = await outText();
check('dash rule in .env output', text.includes('SPRING_JPA_HIBERNATE_DDLAUTO=validate') && !text.includes('SPRING_JPA_HIBERNATE_DDL_AUTO='));
check('list indexes in output', text.includes('SPRING_KAFKA_BOOTSTRAPSERVERS_0=kafka-0:9092'));
check('relaxed binding path name', text.includes('SPRING_DATASOURCE_HIKARI_MAXIMUMPOOLSIZE=20'));
check('variable count shown', (await statusText()).includes('variables'));

// download name
{
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#download'),
  ]);
  check('download produces app.env', download.suggestedFilename() === 'app.env', download.suggestedFilename());
}

// 2. profile merge
await page.selectOption('#profile', 'prod');
await page.waitForFunction(() => document.getElementById('output-code')?.textContent?.includes('SERVER_PORT=80'));
text = await outText();
check('profile document overrides base value', text.includes('SERVER_PORT=80') && !text.includes('SERVER_PORT=8080'));

// 3. tabs
await page.click('[data-tab="compose"]');
let compose = await outText();
check('compose tab renders YAML', compose.startsWith('services:') && compose.includes('environment:'));
await page.click('[data-tab="k8s"]');
let k8s = await outText();
check('kubernetes tab splits the secret', k8s.includes('secretKeyRef') && k8s.includes('kind: Secret'));
check('kubernetes values are strings', k8s.includes('- name: SERVER_PORT\n    value: "80"'));
await page.click('[data-tab="prod"]');
let prod = await outText();
check('prod yml tab uses placeholders', prod.includes('port: ${SERVER_PORT}'));
await page.click('[data-tab="json"]');
let json = await outText();
check('json tab is valid JSON', (() => { try { JSON.parse(json); return true; } catch { return false; } })());
check('json tab is nested, not flat keys', (() => { try { return !!JSON.parse(json).spring.datasource.url; } catch { return false; } })());
await page.click('[data-tab="env"]');

// 4. secrets toggle
await page.uncheck('#mark-secrets');
await page.click('[data-tab="k8s"]');
k8s = await outText();
check('secret toggle builds plain values', !k8s.includes('secretKeyRef'));
await page.check('#mark-secrets');
await page.click('[data-tab="env"]');

// 5. properties input
await page.evaluate(() => {
  const area = document.getElementById('input');
  area.value = 'server.port=8081\nspring.datasource.password=topsecret\nspring.jpa.hibernate.ddl-auto=update';
  area.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForFunction(() => document.getElementById('output-code')?.textContent?.includes('SERVER_PORT=8081'));
text = await outText();
check('properties input converted', text.includes('SPRING_DATASOURCE_PASSWORD=topsecret') && text.includes('SPRING_JPA_HIBERNATE_DDLAUTO=update'));
check('properties input labelled', (await page.textContent('#input-name')) === 'application.properties');

// 6. checker tab against that config
await page.click('#mode-check');
await page.fill('#check-input', 'SPRING_JPA_HIBERNATE_DDL_AUTO=update\nSERVER_PORT=9999\nNOPE_AT_ALL=1');
await page.waitForSelector('.check-table');
const checkText = await page.textContent('.check-result');
check('checker marks the fallback spelling', checkText.includes('Fallback spelling'));
check('checker maps an exact name', checkText.includes('Sets this property'));
check('checker reports unmatched names', checkText.includes('Not in this file'));
await shot(page, OUT + 'desktop-checker.png');

// 7. error handling
await page.click('#mode-generate');
await page.evaluate(() => {
  const area = document.getElementById('input');
  area.value = 'server:\n  port: 8080\n   bad: indent\n';
  area.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForFunction(() => document.getElementById('output')?.classList.contains('is-error'));
check('yaml error is shown with a line', (await outText()).includes('line 3'));

// 8. reload restores the input (persisted locally)
await page.evaluate(() => {
  const area = document.getElementById('input');
  area.value = 'server:\n  port: 8080\nspring:\n  jpa:\n    hibernate:\n      ddl-auto: validate\n';
  area.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(300);
await page.reload({ waitUntil: 'networkidle' });
await page.waitForFunction(() => document.getElementById('output-code')?.textContent?.includes('SERVER_PORT'));
check('input survives a reload', (await page.inputValue('#input')).includes('ddl-auto: validate'));

// 8b. dropping a file fills the editor
await page.evaluate(async () => {
  const area = document.getElementById('input');
  const dt = new DataTransfer();
  dt.items.add(new File(['server.port=9091\nspring.datasource.password=x'], 'application.properties', { type: 'text/plain' }));
  area.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
});
await page.waitForFunction(() => document.getElementById('output-code')?.textContent?.includes('SERVER_PORT=9091'));
check('dropped file is loaded', (await outText()).includes('SPRING_DATASOURCE_PASSWORD=x'));

// 9. load sample button restores the demo
await page.click('#load-sample');
await page.waitForFunction(() => document.getElementById('output-code')?.textContent?.includes('SPRING_KAFKA_BOOTSTRAPSERVERS_0'));
check('sample button works', true);

// screenshots: desktop
await shot(page, OUT + 'desktop-tool.png');
await shot(page, OUT + 'desktop-full.png', { fullPage: true });

// 10. mobile layout
const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const mpage = await mobile.newPage();
mpage.on('pageerror', (err) => pageErrors.push('mobile: ' + String(err)));
mpage.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push('mobile: ' + msg.text()); });
await mpage.goto(BASE, { waitUntil: 'networkidle' });
await mpage.waitForFunction(() => document.getElementById('output-code')?.textContent?.includes('SERVER_PORT'));
await mpage.waitForTimeout(400);
const overflow = await mpage.evaluate(() => ({
  scrollWidth: document.documentElement.scrollWidth,
  innerWidth: window.innerWidth,
}));
check('no horizontal scroll on mobile', overflow.scrollWidth <= overflow.innerWidth + 1, JSON.stringify(overflow));
await shot(mpage, OUT + 'mobile-tool.png');
await shot(mpage, OUT + 'mobile-full.png', { fullPage: true });

// tap a tab on mobile
await mpage.click('[data-tab="k8s"]');
await mpage.waitForTimeout(200);
check('tabs work on mobile', (await mpage.textContent('#output-code')).includes('secretKeyRef'));
await shot(mpage, OUT + 'mobile-k8s.png');

// 11. other pages load with title and no console error
for (const [name, path] of [['guide', 'guide/'], ['faq', 'faq/'], ['about', 'about/'], ['privacy', 'privacy/'], ['kubernetes-configmap', 'kubernetes-configmap/']]) {
  const p = await context.newPage();
  p.on('pageerror', (err) => pageErrors.push(`${name}: ${err}`));
  const res = await p.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  const title = await p.title();
  check(`${name} page loads`, res.status() === 200 && title.length > 10, title);
  if (name === 'guide') await shot(p, OUT + 'desktop-guide.png');
  await p.close();
}

// 12. no external requests at all
const external = requests.filter((u) => !u.startsWith('http://127.0.0.1:8765'));
check('no external network requests', external.length === 0, external.join(', '));

check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
check('no console errors or warnings', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`);
fs.writeFileSync(OUT + 'results.json', JSON.stringify({ results, consoleErrors, pageErrors, requests: requests.length }, null, 2));
process.exitCode = failed.length ? 1 : 0;
