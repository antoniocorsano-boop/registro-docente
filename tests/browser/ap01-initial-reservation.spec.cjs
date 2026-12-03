const { test, expect } = require('@playwright/test');

const baseURL = process.env.BASE_URL || 'http://127.0.0.1:4173';
test.use({ viewport: { width: 390, height: 844 }, trace: 'retain-on-failure' });
test.setTimeout(120000);

/** Read every physical object store, including byte-exact encrypted contents.
 * These tests use isolated browser contexts and synthetic credentials only.
 */
async function readPhysicalArchive(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('registro-docente-secure-vault', 1);
      req.onupgradeneeded = () => { req.transaction?.abort(); reject(Error('Unexpected upgrade')); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const names = [...db.objectStoreNames];
      const tx = db.transaction(names, 'readonly');
      const completion = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
      const req = request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const stores = await Promise.all(names.map(async name => {
        const store = tx.objectStore(name);
        const [keys, values] = await Promise.all([req(store.getAllKeys()), req(store.getAll())]);
        return { name, keyPath: store.keyPath, autoIncrement: store.autoIncrement,
          indexes: [...store.indexNames], keys, values };
      }));
      await completion;
      return JSON.parse(JSON.stringify({version: db.version, stores}, (_, value) => {
        if (value instanceof ArrayBuffer) return { buffer: [...new Uint8Array(value)] };
        if (ArrayBuffer.isView(value)) return { type: value.constructor.name,
          bytes: [...new Uint8Array(value.buffer, value.byteOffset, value.byteLength)] };
        return value;
      }));
    } finally { db.close(); }
  });
}
const RECOVERY = 'Recupera configurazione interrotta';
const RECOVERY_ACTION = 'Verifica e recupera archivio';
const SETUP_REFUSAL = '[data-gate-operation="setup-demo"][data-gate-error-code="ARCHIVE_INITIALIZATION_REJECTED"], [data-gate-operation="setup-demo"][data-gate-error-code="ARCHIVE_INSPECTION_REJECTED"]';
function assertInventory(physical, state) {
  expect(physical.version).toBe(1);
  expect(physical.stores.map(store => store.name)).toEqual(['metadata', 'records']);
  const metadata = physical.stores.find(store => store.name === 'metadata');
  const records = physical.stores.find(store => store.name === 'records');
  expect(metadata.keys).toEqual(['current']);
  expect(metadata.values[0].state).toBe(state);
  expect(records.keys).toEqual(['appData', 'copilotState', 'customTests', 'library', 'meta',
    'planning', 'professionalMemory', 'settings', 'submissions', 'udas']);
  expect(records.values).toHaveLength(10);
  return records;
}
async function outcome(page) {
  if (await page.getByRole('heading', { name: 'Le mie classi' }).isVisible()) return 'success';
  if (await page.getByRole('heading', { name: 'Sicurezza non disponibile' }).isVisible() ||
      await page.getByRole('heading', { name: 'Sblocca Registro' }).isVisible()) return 'refused';
  // RECOVERY_REQUIRED by itself is not a refusal. Require the retained diagnostic
  // of the attempted setup, a settled form, and no carried-over setup password.
  if (await page.getByRole('heading', { name: RECOVERY }).isVisible()) {
    return await page.locator(SETUP_REFUSAL).isVisible() &&
      await page.getByRole('button', { name: RECOVERY_ACTION, exact: true }).isEnabled() &&
      await page.locator('#vault-password').inputValue() === '' ? 'refused' : 'pending';
  }
  const formRejected = await page.getByRole('heading', { name: 'Configura archivio protetto' }).isVisible() &&
    await page.locator('p.text-rose-300').isVisible() &&
    await page.getByRole('button', { name: 'Avvia la prova' }).isEnabled();
  return formRejected ? 'refused' : 'pending';
}
// Freeze only record readback (AES-GCM with AAD), after the physical write and
// before ACTIVE. The actual cryptographic operations and IndexedDB remain real.
async function holdEncryptedReadback(target) {
  await target.addInitScript(() => {
    const prototype = SubtleCrypto.prototype;
    const actual = prototype.decrypt;
    Object.defineProperty(prototype, 'decrypt', { configurable: true, writable: true,
      value: function (...args) {
        if (!args[0]?.additionalData || sessionStorage.getItem('ap01-readback-released') === '1') {
          return actual.apply(this, args);
        }
        window.__ap01ReadbackWaiting = true;
        return new Promise((resolve, reject) => {
          window.__ap01ReadbackQueue ??= [];
          window.__ap01ReadbackQueue.push(() => actual.apply(this, args).then(resolve, reject));
          window.__ap01ReleaseReadback = () => {
            sessionStorage.setItem('ap01-readback-released', '1');
            for (const run of window.__ap01ReadbackQueue.splice(0)) run();
          };
        });
      }
    });
  });
}
async function prepareDemo(page, password) {
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Configura archivio protetto' })).toBeVisible();
  await page.locator('input[name="archive-mode"][value="demo"]').check();
  await page.locator('#vault-password').fill(password);
}
async function rejectRecovery(page, password, expectedState) {
  await expect(page.getByRole('heading', { name: RECOVERY })).toBeVisible();
  await page.locator('#vault-password').fill(password);
  await page.getByRole('button', { name: RECOVERY_ACTION, exact: true }).click();
  // Await a fresh rejection of recovery, not the previously retained setup diagnostic.
  await expect(page.locator('[data-gate-error-code="ACTION_REJECTED"]')).toBeVisible();
  if (expectedState === 'STAGING') {
    await expect(page.getByRole('heading', { name: RECOVERY })).toBeVisible();
    await expect(page.getByRole('button', { name: RECOVERY_ACTION, exact: true })).toBeEnabled();
  } else {
    await expect(page.getByRole('heading', { name: 'Sblocca Registro' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sblocca Registro', exact: true })).toBeEnabled();
  }
  await expect(page.getByRole('heading', { name: 'Le mie classi' })).toHaveCount(0);
}
async function rejectUnlock(page, password) {
  await expect(page.getByRole('heading', { name: 'Sblocca Registro' })).toBeVisible();
  await page.locator('#vault-password').fill(password);
  await page.getByRole('button', { name: 'Sblocca Registro', exact: true }).click();
  await expect(page.locator('[data-gate-error-code="ACTION_REJECTED"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sblocca Registro', exact: true })).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Le mie classi' })).toHaveCount(0);
}

/**
 * AUDIT-PRE-01 / AP-01: real IndexedDB concurrency on two same-origin tabs.
 * Both creators cross the first metadata read before either may reserve STAGING.
 * Preserve the original race and also force a complete STAGING/readback overlap.
 */
for (const heldReadback of [false, true]) {
  test(heldReadback ? 'AP-01: concurrent setup refusal during complete STAGING recovery window' :
    'AP-01: two simultaneous initial configurations cannot replace each other', async ({ context }) => {
    await context.addInitScript(() => {
      const prototype = SubtleCrypto.prototype;
      const actual = prototype.deriveKey;
      Object.defineProperty(prototype, 'deriveKey', {
        configurable: true, writable: true,
        value: function (...args) {
          if (args[0]?.name !== 'PBKDF2' || sessionStorage.getItem('ap01-release') === '1') {
            return actual.apply(this, args);
          }
          window.__ap01Waiting = true;
          return new Promise((resolve, reject) => {
            window.__ap01Release = () => {
              sessionStorage.setItem('ap01-release', '1');
              actual.apply(this, args).then(resolve, reject);
            };
          });
        }
      });
    });
    if (heldReadback) await holdEncryptedReadback(context);
    const pages = [await context.newPage(), await context.newPage()];
    const passwords = ['synthetic-ap01-one', 'synthetic-ap01-two'];
    await Promise.all(pages.map((page, i) => prepareDemo(page, passwords[i])));
    await Promise.all(pages.map(page => page.getByRole('button', { name: 'Avvia la prova' }).click()));
    await expect.poll(async () => Promise.all(pages.map(page =>
      page.evaluate(() => window.__ap01Waiting === true))), { timeout: 30000 }).toEqual([true, true]);
    await Promise.all(pages.map(page => page.evaluate(() => window.__ap01Release())));

    let owner;
    let stagedRecords;
    if (heldReadback) {
      const waiting = () => Promise.all(pages.map(page => page.evaluate(() => !!window.__ap01ReadbackWaiting)));
      await expect.poll(async () => (await waiting()).filter(Boolean).length).toBe(1);
      owner = (await waiting()).indexOf(true);
      const rival = pages[1 - owner];
      try {
        await expect(rival.getByRole('heading', { name: RECOVERY })).toBeVisible();
        await expect.poll(() => outcome(rival)).toBe('refused');
        const before = await readPhysicalArchive(pages[owner]);
        stagedRecords = assertInventory(before, 'STAGING');
        await rejectRecovery(rival, passwords[1 - owner], 'STAGING');
        expect(await readPhysicalArchive(pages[owner])).toEqual(before);
      } finally { await pages[owner].evaluate(() => window.__ap01ReleaseReadback()); }
      await expect(pages[owner].getByRole('heading', { name: 'Le mie classi' })).toBeVisible();
      await expect(rival.getByRole('heading', { name: 'Le mie classi' })).toHaveCount(0);
    } else {
      // A visible Home is not a terminal result for the competing tab.
      await expect.poll(async () => (await Promise.all(pages.map(outcome))).sort(),
        { timeout: 60000 }).toEqual(['refused', 'success']);
      const outcomes = await Promise.all(pages.map(outcome));
      expect(outcomes.filter(value => value === 'success')).toHaveLength(1);
      expect(outcomes.filter(value => value === 'refused')).toHaveLength(1);
      owner = outcomes.indexOf('success');
    }
    expect(owner).toBeGreaterThanOrEqual(0);
    const rival = pages[1 - owner];
    const physical = await readPhysicalArchive(pages[owner]);
    const activeRecords = assertInventory(physical, 'ACTIVE');
    if (heldReadback) expect(activeRecords).toEqual(stagedRecords);
    // A stale recovery screen must not turn ACTIVE back into STAGING or replace it.
    if (await rival.getByRole('heading', { name: RECOVERY }).isVisible()) {
      await rejectRecovery(rival, passwords[1 - owner], 'ACTIVE');
      expect(await readPhysicalArchive(pages[owner])).toEqual(physical);
    }
    // The rival cannot decrypt the durable owner, even after reloading the application.
    await rival.reload({ waitUntil: 'domcontentloaded' });
    await rejectUnlock(rival, passwords[1 - owner]);
    expect(await readPhysicalArchive(pages[owner])).toEqual(physical);
    // The original owner can reopen; preserve the historical negative password check too.
    await pages[owner].reload({ waitUntil: 'domcontentloaded' });
    await rejectUnlock(pages[owner], passwords[1 - owner]);
    await pages[owner].locator('#vault-password').fill(passwords[owner]);
    await pages[owner].getByRole('button', { name: 'Sblocca Registro', exact: true }).click();
    await expect(pages[owner].getByRole('heading', { name: 'Le mie classi' })).toBeVisible();
    expect(await readPhysicalArchive(pages[owner])).toEqual(physical);
  });
}

test('AP-01: interrupted complete STAGING can be recovered only with its original password', async ({ context }) => {
  const owner = await context.newPage();
  const password = 'synthetic-ap01-interrupted';
  await holdEncryptedReadback(owner);
  await prepareDemo(owner, password);
  await owner.getByRole('button', { name: 'Avvia la prova' }).click();
  await expect.poll(() => owner.evaluate(() => !!window.__ap01ReadbackWaiting)).toBe(true);
  const before = await readPhysicalArchive(owner);
  const stagedRecords = assertInventory(before, 'STAGING');
  await owner.close();
  const reopened = await context.newPage();
  await reopened.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await expect(reopened.getByRole('heading', { name: RECOVERY })).toBeVisible();
  expect(await readPhysicalArchive(reopened)).toEqual(before);
  await rejectRecovery(reopened, 'synthetic-ap01-wrong', 'STAGING');
  expect(await readPhysicalArchive(reopened)).toEqual(before);
  await reopened.locator('#vault-password').fill(password);
  await reopened.getByRole('button', { name: RECOVERY_ACTION, exact: true }).click();
  await expect(reopened.getByRole('heading', { name: 'Le mie classi' })).toBeVisible();
  const active = await readPhysicalArchive(reopened);
  expect(assertInventory(active, 'ACTIVE')).toEqual(stagedRecords);
  await reopened.reload({ waitUntil: 'domcontentloaded' });
  await rejectUnlock(reopened, 'synthetic-ap01-wrong');
  await reopened.locator('#vault-password').fill(password);
  await reopened.getByRole('button', { name: 'Sblocca Registro', exact: true }).click();
  await expect(reopened.getByRole('heading', { name: 'Le mie classi' })).toBeVisible();
  expect(await readPhysicalArchive(reopened)).toEqual(active);
});

test('F3-CPL-03: a revoked migration during PBKDF2 cannot reserve an archive', async ({ page }) => {
  const sourceKey = 'registro_docente_data_v35';
  const legacy = JSON.stringify({ classes: [], currentClassId: null });
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Configura archivio protetto' })).toBeVisible();
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [sourceKey, legacy]);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Proteggi i dati esistenti' })).toBeVisible();

  await page.evaluate(() => {
    const original = SubtleCrypto.prototype.deriveKey;
    let held = false;
    Object.defineProperty(SubtleCrypto.prototype, 'deriveKey', {
      configurable: true, writable: true,
      value: function (...args) {
        if (args[0]?.name !== 'PBKDF2' || held) return original.apply(this, args);
        held = true;
        window.__f3KdfHeld = true;
        return new Promise((resolve, reject) => {
          window.__f3KdfRelease = () => original.apply(this, args).then(resolve, reject);
        });
      }
    });
  });

  await page.locator('#vault-password').fill('synthetic-f3-revoked-migration');
  await page.getByRole('button', { name: 'Proteggi i dati esistenti' }).click();
  await expect.poll(() => page.evaluate(() => window.__f3KdfHeld === true),
    { timeout: 30000 }).toBe(true);

  // The browser's pagehide invalidates the Root's archive authority while
  // real PBKDF2 is in flight; the crypto result must not reserve STAGING.
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    window.__f3KdfRelease();
  });
  await expect(page.getByRole('heading', { name: 'Proteggi i dati esistenti' }))
    .toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('heading', { name: 'Le mie classi' })).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), sourceKey)).toBe(legacy);

  const physical = await page.evaluate(async () => {
    const name = 'registro-docente-secure-vault';
    if (!(await indexedDB.databases()).some(item => item.name === name)) {
      return { state: null, keys: [] };
    }
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        request.transaction?.abort();
        reject(Error('Unexpected database upgrade'));
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(['metadata', 'records'], 'readonly');
        const metadata = tx.objectStore('metadata').get('current');
        const keys = tx.objectStore('records').getAllKeys();
        tx.oncomplete = () => resolve({ state: metadata.result?.state ?? null, keys: keys.result });
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  });
  expect(physical).toEqual({ state: null, keys: [] });
});

for (const width of [320, 390]) {
  test(`OBS-44 incomplete initial configuration can restart with explicit confirmation — ${width}px`, async ({ context }) => {
    const owner = await context.newPage();
    const password = 'synthetic-obs44-restart';
    await owner.setViewportSize({width,height:844});
    await holdEncryptedReadback(owner);
    await prepareDemo(owner, password);
    await owner.getByRole('button', { name: 'Avvia la prova' }).click();
    await expect.poll(() => owner.evaluate(() => !!window.__ap01ReadbackWaiting)).toBe(true);
    assertInventory(await readPhysicalArchive(owner),'STAGING');
    await owner.close();
    const page = await context.newPage();
    await page.setViewportSize({width,height:844});
    await page.goto(baseURL, {waitUntil:'domcontentloaded'});
    await expect(page.getByRole('heading',{name:RECOVERY})).toBeVisible();
    // Synthetic interruption: remove one record before the new recovery action.
    await page.evaluate(async()=>{
      const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('registro-docente-secure-vault',1);req.onupgradeneeded=()=>req.transaction.abort();req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      try{await new Promise((resolve,reject)=>{const tx=db.transaction('records','readwrite');tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);tx.objectStore('records').delete('settings');});}finally{db.close();}
    });
    const before=await readPhysicalArchive(page);
    expect(before.stores.find(s=>s.name==='records').keys).toHaveLength(9);
    const confirm=page.getByRole('checkbox',{name:'Confermo di annullare la configurazione incompleta'});
    const restart=page.getByRole('button',{name:'Annulla configurazione incompleta',exact:true});
    await expect(restart).toBeDisabled({timeout:3000});
    await page.locator('#vault-password').fill('synthetic-wrong-password');
    await confirm.check();
    await restart.click();
    await expect(page.locator('[data-gate-operation="restart-setup"][data-gate-error-code="ACTION_REJECTED"]')).toBeVisible();
    expect(await readPhysicalArchive(page)).toEqual(before);
    await expect(confirm).not.toBeChecked();
    await page.locator('#vault-password').fill(password);
    await confirm.check();
    await page.evaluate(()=>localStorage.setItem('registro_archive_established_v1','1'));
    await restart.click();
    await expect(page.locator('[data-gate-operation="restart-setup"][data-gate-error-code="ACTION_REJECTED"]')).toBeVisible();
    expect(await readPhysicalArchive(page)).toEqual(before);
    await page.evaluate(()=>localStorage.removeItem('registro_archive_established_v1'));
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(page.getByRole('heading',{name:RECOVERY})).toBeVisible();
    await page.locator('#vault-password').fill(password);
    await confirm.check();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await restart.click();
    await expect(page.getByRole('heading',{name:'Configura archivio protetto'})).toBeVisible();
    expect((await readPhysicalArchive(page)).stores.every(s=>s.keys.length===0)).toBe(true);
    await page.locator('input[name="archive-mode"][value="demo"]').check();
    await page.locator('#vault-password').fill(password);
    await page.getByRole('button',{name:'Avvia la prova'}).click();
    await expect(page.getByRole('heading',{name:'Le mie classi'})).toBeVisible();
    assertInventory(await readPhysicalArchive(page),'ACTIVE');
  });
}
