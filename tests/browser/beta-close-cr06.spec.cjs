const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test, expect } = require('@playwright/test');

test('CR06 qualifies archive reservation recovery and password changes on real browser storage', async ({ browser }) => {
  test.setTimeout(180_000);
  const origin = 'http://127.0.0.1';
  const script = readFileSync(join(__dirname, 'beta-close-cr06.fixture.mjs'));
  for (let index = 0; index < 37; index++) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.route(origin + '/cr06', route => route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Synthetic CR06</title>',
      }));
      await page.route(origin + '/cr06.mjs', route => route.fulfill({
        contentType: 'text/javascript',
        body: script,
      }));
      await page.goto(origin + '/cr06');
      const result = await page.evaluate(async index => {
        const cases = await import('/cr06.mjs');
        return { count: cases.names.length, outcome: await cases.run(index) };
      }, index);
      expect(result.count).toBe(37);
      expect(result.outcome.pass, result.outcome.name + ': ' + result.outcome.error).toBe(true);
    } finally {
      await context.close();
    }
  }
});

// Each scenario gets its own origin storage and connection lifetime. The existing
// 37 CR06 scenarios remain unchanged. No production data or network requests.
for (const group of [
  { title: 'OBS-49 DB1 read and revocation', names: 'obs49ReadNames', run: 'runObs49Read', count: 5 },
  { title: 'OBS-49 DB1 authentication and password replacement', names: 'obs49AuthNames', run: 'runObs49Auth', count: 4 },
  { title: 'OBS-50 DB1 read completion, DB2 and migration', names: 'obs50Names', run: 'runObs50', count: 19 },
  { title: 'OBS-51 DB1 mutation and recovery boundaries', names: 'obs51Names', run: 'runObs51', count: 20 },
  { title: 'OBS-52 migration ownership and password fence', names: 'obs52Names', run: 'runObs52', count: 6 },
]) {
  test(group.title, async ({ browser }) => {
    test.setTimeout(180_000);
    const origin = 'http://127.0.0.1';
    const script = readFileSync(join(__dirname, 'beta-close-cr06.fixture.mjs'));
    const seen = new Set();
    for (let index = 0; index < group.count; index++) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(String(error)));
        await page.route(origin + '/cr06', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Synthetic transaction boundary</title>' }));
        await page.route(origin + '/cr06.mjs', route => route.fulfill({ contentType: 'text/javascript', body: script }));
        await page.goto(origin + '/cr06');
        const result = await page.evaluate(async ({ group, index }) => {
          const cases = await import('/cr06.mjs');
          const names = cases[group.names];
          const name = names[index];
          return { count: names.length, name, outcome: await cases[group.run](name) };
        }, { group, index });
        expect(result.count).toBe(group.count);
        expect(seen.has(result.name)).toBe(false);
        seen.add(result.name);
        expect(result.outcome.name).toBe(result.name);
        expect(result.outcome.pass).toBe(true);
        expect(errors).toEqual([]);
        console.log('SYNTHETIC_TRANSACTION_PASS ' + result.name);
      } finally { await context.close(); }
    }
    expect(seen.size).toBe(group.count);
  });
}
