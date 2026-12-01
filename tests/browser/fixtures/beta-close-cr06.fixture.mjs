// Real Chromium IndexedDB and WebCrypto. No real archives, no UI or production build.
import { SecureVault } from '../../../src/security/secureVault.ts';
import { IndexedDbVaultStore } from '../../../src/security/vaultStore.ts';
import { VersionFencedVaultStore } from '../../../src/security/versionFencedVaultStore.ts';
import { ExistingSessionVaultStore } from '../../../src/security/existingSessionVaultStore.ts';
import { initializeNewArchive } from '../../../src/security/initialArchiveSetup.ts';
import { migrateLegacyToVault } from '../../../src/security/legacyMigration.ts';
import { STORAGE_KEY } from '../../../src/utils.ts';

const password='synthetic-cr06-passphrase';
const put0=IDBObjectStore.prototype.put, get0=IDBObjectStore.prototype.get, clear0=IDBObjectStore.prototype.clear;
const tests=[];
const assert=(x,m='assertion failed')=>{if(!x)throw Error(m)};
const equal=(a,b,m='value differs')=>assert(JSON.stringify(a)===JSON.stringify(b),`${m}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const reject=async(fn,pattern)=>{let caught;try{await fn()}catch(e){caught=e}assert(caught,'expected refusal');if(pattern)assert(pattern.test(String(caught)),String(caught));return caught};
const fresh=(store)=>new SecureVault(store,m=>store.claimInitialMetadata(m));
const txDone=(tx)=>new Promise((res,rej)=>{tx.addEventListener('complete',res,{once:true});tx.addEventListener('abort',()=>rej(tx.error||Error('transaction aborted')),{once:true})});
const value={classes:[],currentClassId:'synthetic'};
const auth=()=>{};
async function stage(store){let v=fresh(store);await v.createStaging(password,auth);await v.put('appData',value);await v.put('meta',{changes:0,lastBackup:null});return v}
const setup = {
  mode: 'professional',
  profile: { school: 'Istituto sintetico', year: '2026/27', teacher: 'Docente sintetico', subject: 'Tecnologia' },
};
const initialData = { classes: [], currentClassId: null };
async function attempt(store, authorize = auth) {
  const vault = fresh(store);
  await initializeNewArchive(vault, password, setup, authorize);
  return vault;
}
function injectActiveAbort(afterAbort=()=>{}){let injected=0;IDBObjectStore.prototype.put=function(v,...args){const r=put0.call(this,v,...args);if(this.name==='metadata'&&v?.state==='ACTIVE'){const tx=this.transaction;r.addEventListener('success',()=>{injected++;tx.abort();afterAbort(tx)},{once:true})}return r};return ()=>injected}
function snapshotMetadata(m){return {state:m.state,salt:Array.from(m.salt),wrapped:Array.from(new Uint8Array(m.wrappedDek)),iv:Array.from(m.wrapIv),createdAt:m.createdAt,updatedAt:m.updatedAt}}
async function inspect(store,state,n){const m=await store.getMetadata();equal(m?.state??null,state);equal((await store.listRecordKeys()).length,n)}
function test(name,fn){tests.push({name,fn})}

test('CR06 confirmed abort after successful ACTIVE request: empty, then retry',async()=>{const s=new IndexedDbVaultStore();const hits=injectActiveAbort();await reject(()=>attempt(s));equal(hits(),1);await inspect(s,null,0);IDBObjectStore.prototype.put=put0;await attempt(s);await inspect(s,'ACTIVE',10);await s.retireConnection();const reopened=new IndexedDbVaultStore(indexedDB,true);let v=fresh(reopened);await v.unlock(password);equal(await v.get('appData'),initialData);await reopened.retireConnection()});
test('normal activation and reopen with real decrypted record',async()=>{const s=new IndexedDbVaultStore();const v=await attempt(s);equal(await v.get('appData'),initialData);await s.retireConnection();const r=new IndexedDbVaultStore(indexedDB,true);const w=fresh(r);await w.unlock(password);equal(await w.get('appData'),initialData);await inspect(r,'ACTIVE',10);await r.retireConnection()});
test('lost acknowledgement after durable ACTIVE: never delete',async()=>{class Lost extends IndexedDbVaultStore{async putMetadata(m){await super.putMetadata(m);if(m.state==='ACTIVE')throw Error('ack lost')}async activateReservedMetadata(...args){await super.activateReservedMetadata(...args);throw Error('ack lost')}}const s=new Lost();await reject(()=>attempt(s),/ack lost/);await inspect(s,'ACTIVE',10);const w=fresh(s);await w.unlock(password);equal(await w.get('appData'),initialData);await s.retireConnection()});
test('generic uncertain failure without abort proof: keep staging',async()=>{class Unknown extends IndexedDbVaultStore{async putMetadata(m){if(m.state==='ACTIVE')throw Error('unknown outcome');return super.putMetadata(m)}async activateReservedMetadata(expected,authorize,invoked){authorize();invoked();throw Error('unknown outcome')}}const s=new Unknown();await reject(()=>attempt(s),/unknown outcome/);await inspect(s,'STAGING',10);await s.retireConnection()});
test('revoked after ACTIVE abort: preserve staging and encrypted records',async()=>{const s=new IndexedDbVaultStore();let revoked=false;const hits=injectActiveAbort(()=>{revoked=true});await reject(()=>attempt(s,()=>{if(revoked)throw Error('revoked')}));equal(hits(),1);await inspect(s,'STAGING',10);await s.retireConnection()});
test('observation failure in recovery: keep staging',async()=>{const s=new IndexedDbVaultStore();let fail=false;injectActiveAbort(()=>{fail=true});IDBObjectStore.prototype.get=function(...args){if(fail&&this.name==='metadata')throw Error('synthetic observation failure');return get0.apply(this,args)};await reject(()=>attempt(s));fail=false;await inspect(s,'STAGING',10);await s.retireConnection()});
test('cleanup transaction abort: metadata and records both preserved',async()=>{const s=new IndexedDbVaultStore();let cleanup=false,hit=0;injectActiveAbort(()=>{cleanup=true});IDBObjectStore.prototype.clear=function(...args){const r=clear0.apply(this,args);if(cleanup&&this.name==='records'){const tx=this.transaction;r.addEventListener('success',()=>{hit++;tx.abort()},{once:true})}return r};await reject(()=>attempt(s));await inspect(s,'STAGING',10);if(IndexedDbVaultStore.prototype.activateReservedMetadata)equal(hit,1);await s.retireConnection()});
async function race(state){const s=new IndexedDbVaultStore();const v=await stage(s);const original=await s.getMetadata();const other=structuredClone(original);other.salt[0]^=255;other.state=state;let competing;injectActiveAbort(tx=>{const t=tx.db.transaction(['metadata','records'],'readwrite');competing=txDone(t);put0.call(t.objectStore('metadata'),other,'current')});await reject(()=>v.activate(auth,()=>{}));await competing;equal(snapshotMetadata(await s.getMetadata()),snapshotMetadata(other));await inspect(s,state,2);await s.retireConnection()}
test('concurrent different STAGING queued before recovery: preserve',()=>race('STAGING'));
test('concurrent ACTIVE queued before recovery: preserve',()=>race('ACTIVE'));
test('ownership changed before activation: refuse and never clear foreign reservation',async()=>{const s=new IndexedDbVaultStore();const v=await stage(s);const original=await s.getMetadata();const other=structuredClone(original);other.salt[0]^=255;await s.putMetadata(other);await reject(()=>v.activate(auth,()=>{}));await reject(()=>v.discardStaging());equal(snapshotMetadata(await s.getMetadata()),snapshotMetadata(other));await inspect(s,'STAGING',2);await s.retireConnection()});
test('extra unknown metadata field: reject activation and discard',async()=>{const s=new IndexedDbVaultStore();const v=await stage(s);const original=await s.getMetadata();await s.putMetadata({...original,unknown:'synthetic'});await reject(()=>v.activate(auth,()=>{}));await reject(()=>v.discardStaging());equal((await s.getMetadata()).unknown,'synthetic');await inspect(s,'STAGING',2);await s.retireConnection()});
test('pre-activation cancellation: only owned reservation discarded',async()=>{const s=new IndexedDbVaultStore();const v=await stage(s);await v.discardStaging();await inspect(s,null,0);equal(v.isUnlocked(),false);await s.retireConnection()});
test('two concurrent creators: only one claim succeeds, losing creator cannot delete winner',async()=>{const a=new IndexedDbVaultStore(),b=new IndexedDbVaultStore();const va=fresh(a),vb=fresh(b);const results=await Promise.allSettled([va.createStaging(password),vb.createStaging(password)]);equal(results.filter(x=>x.status==='fulfilled').length,1);const loser=results[0].status==='rejected'?va:vb;const original=await a.getMetadata();await reject(()=>loser.discardStaging());equal(snapshotMetadata(await a.getMetadata()),snapshotMetadata(original));await a.retireConnection();await b.retireConnection()});
test('reopened ownerless vault cannot erase staging',async()=>{const s=new IndexedDbVaultStore();await stage(s);await s.retireConnection();const r=new IndexedDbVaultStore(indexedDB,true);await reject(()=>fresh(r).discardStaging());await inspect(r,'STAGING',2);await r.retireConnection()});
test('known abort then generic cleanup caller cannot erase a newly claimed reservation',async()=>{const s=new IndexedDbVaultStore();const v=await stage(s);injectActiveAbort();await reject(()=>v.activate(auth,()=>{}));await inspect(s,null,0);IDBObjectStore.prototype.put=put0;const second=fresh(s);await second.createStaging(password);const m=await s.getMetadata();await reject(()=>v.discardStaging());equal(snapshotMetadata(await s.getMetadata()),snapshotMetadata(m));await s.retireConnection()});
test('migration preserves source on confirmed abort and can then retry', async () => {
  const store = new IndexedDbVaultStore();
  const raw = JSON.stringify(initialData);
  localStorage.setItem(STORAGE_KEY, raw);
  try {
    const hits = injectActiveAbort();
    await reject(() => migrateLegacyToVault(localStorage, fresh(store), password, auth));
    equal(hits(), 1);
    equal(localStorage.getItem(STORAGE_KEY), raw);
    await inspect(store, null, 0);
    IDBObjectStore.prototype.put = put0;
    await migrateLegacyToVault(localStorage, fresh(store), password, auth);
    equal(localStorage.getItem(STORAGE_KEY), null);
    await store.retireConnection();
    const reopened = new IndexedDbVaultStore(indexedDB, true);
    const vault = fresh(reopened);
    await vault.unlock(password);
    equal(await vault.get('appData'), initialData);
    await reopened.retireConnection();
  } finally {
    localStorage.removeItem(STORAGE_KEY);
    await store.retireConnection();
  }
});
async function openExistingPhysicalVault() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('registro-docente-secure-vault');
    request.onupgradeneeded = () => request.transaction.abort();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function encryptedSnapshot(store) {
  const logical = (await store.listRecordKeys()).sort();
  const db = await openExistingPhysicalVault();
  try {
    const tx = db.transaction('records', 'readonly');
    const done = txDone(tx);
    const records = tx.objectStore('records');
    const keys = records.getAllKeys(), values = records.getAll();
    await done;
    // IndexedDB returns keys and values in the same key order in one transaction.
    equal(keys.result, logical, 'physical record inventory differs from logical inventory');
    equal(values.result.length, logical.length, 'physical record inventory length differs');
    return keys.result.map((key, index) => {
      const record = values.result[index];
      equal(record.recordKey, key, 'physical record key mismatch');
      return [key, record.recordKey, record.schemaVersion, [...record.iv], [...new Uint8Array(record.ciphertext)]];
    });
  } finally { db.close(); }
}

async function verifyReopenedArchive(expectedRecords, validPassword, invalidPasswords) {
  const store = new IndexedDbVaultStore(indexedDB, true);
  try {
    const reopened = fresh(store);
    for (const invalid of invalidPasswords) await reject(() => reopened.unlock(invalid));
    await reopened.unlock(validPassword);
    equal(await reopened.get('appData'), initialData);
    equal(await encryptedSnapshot(store), expectedRecords, 'ciphertext or record inventory changed');
    reopened.lock();
  } finally {
    await store.retireConnection();
  }
}

test('OBS-06 concurrent password changes can commit only once', async () => {
  let observed = 0;
  let release;
  const bothRead = new Promise(resolve => { release = resolve; });
  let armed = false;
  class ConcurrentStore extends IndexedDbVaultStore {
    async getMetadata() {
      const metadata = await super.getMetadata();
      if (armed) {
        if (++observed === 2) release();
        await bothRead;
      }
      return metadata;
    }
  }
  const first = new ConcurrentStore();
  const second = new ConcurrentStore();
  try {
    const firstVault = await attempt(first);
    const secondVault = fresh(second);
    await secondVault.unlock(password);
    const originalRecords = await encryptedSnapshot(first);
    const passwords = ['synthetic-first-replacement', 'synthetic-second-replacement'];
    armed = true;
    const outcomes = await Promise.allSettled([
      firstVault.changePassword(password, passwords[0]),
      secondVault.changePassword(password, passwords[1]),
    ]);
    equal(observed, 2);
    equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
    const winner = outcomes.findIndex(outcome => outcome.status === 'fulfilled');
    firstVault.lock();
    secondVault.lock();
    await first.retireConnection();
    await second.retireConnection();
    await verifyReopenedArchive(originalRecords, passwords[winner], [password, passwords[1 - winner]]);
  } finally {
    await first.retireConnection();
    await second.retireConnection();
  }
});

test('OBS-06 revocation before transactional admission preserves credentials and ciphertext', async () => {
  const store = new IndexedDbVaultStore();
  try {
    const vault = await attempt(store);
    const originalRecords = await encryptedSnapshot(store);
    const originalMetadata = snapshotMetadata(await store.getMetadata());
    const replacement = 'synthetic-revoked-replacement';
    let read = 0;
    IDBObjectStore.prototype.get = function (...args) {
      const request = get0.apply(this, args);
      if (this.name === 'metadata' && this.transaction.mode === 'readwrite') {
        request.addEventListener('success', () => {
          read++;
          vault.lock();
        }, { once: true });
      }
      return request;
    };
    await reject(() => vault.changePassword(password, replacement));
    equal(read, 1, 'revocation did not reach the real transaction boundary');
    equal(vault.isUnlocked(), false);
    IDBObjectStore.prototype.get = get0;
    equal(snapshotMetadata(await store.getMetadata()), originalMetadata);
    await store.retireConnection();
    await verifyReopenedArchive(originalRecords, password, [replacement]);
  } finally {
    await store.retireConnection();
  }
});
test('OBS-24 throwing activation hook retains exact owner for physical discard', async () => {
  const store = new IndexedDbVaultStore();
  try {
    const vault = await stage(store);
    const before = snapshotMetadata(await store.getMetadata());
    let activeWrites = 0, hooks = 0;
    IDBObjectStore.prototype.put = function (v, ...args) {
      if (this.name === 'metadata' && v?.state === 'ACTIVE') activeWrites++;
      return put0.call(this, v, ...args);
    };
    await reject(() => vault.activate(auth, () => { hooks++; throw Error('synthetic precommit hook'); }), /synthetic precommit hook/);
    equal(hooks, 1); equal(activeWrites, 0); equal(vault.isUnlocked(), false);
    equal(snapshotMetadata(await store.getMetadata()), before);
    await inspect(store, 'STAGING', 2);
    await vault.discardStaging();
    await inspect(store, null, 0);
  } finally { await store.retireConnection(); }
});
test('OBS-24 encrypted snapshot rejects unknown physical record', async () => {
  const store = new IndexedDbVaultStore();
  try {
    await attempt(store);
    const before = await encryptedSnapshot(store);
    const db = await openExistingPhysicalVault();
    try {
      const record = await store.getRecord('appData');
      // Synthetic unexpected key, bypass the logical key filter only in this test.
      const insert = db.transaction('records', 'readwrite');
      const inserted = txDone(insert);
      insert.objectStore('records').put({ ...record, recordKey: 'synthetic-unknown-record' });
      await inserted;
      equal((await store.listRecordKeys()).length, before.length, 'logical filter should hide unknown key');
      await reject(() => encryptedSnapshot(store), /physical record inventory/);
    } finally { db.close(); }
  } finally { await store.retireConnection(); }
});
// OBS-44 — only a password-authenticated, explicitly authorized incomplete reservation may be discarded.
async function physicalState(store) {
  const inventory = await store.readStagingInventory();
  return { metadata: snapshotMetadata(inventory.metadata), records: await encryptedSnapshot(store) };
}
test('OBS-44 retained empty reservation after failed cleanup can be restarted after reopen', async () => {
  let revoked = false;
  class FailedCleanup extends IndexedDbVaultStore {
    async claimInitialMetadata(m) { await super.claimInitialMetadata(m); revoked = true; }
    async discardReservedMetadata() { throw Error('synthetic cleanup failure'); }
  }
  const first = new FailedCleanup();
  const legacy = JSON.stringify(initialData);
  localStorage.setItem(STORAGE_KEY, legacy);
  try {
    await reject(() => fresh(first).createStaging(password, () => { if (revoked) throw Error('revoked'); }), /revoked/);
    await inspect(first, 'STAGING', 0);
    await first.retireConnection();
    const reopened = new IndexedDbVaultStore(indexedDB, true);
    try {
      const vault = fresh(reopened);
      await reject(() => vault.recoverStaging(password, async()=>{}, auth), /incompleta/);
      await vault.discardIncompleteStaging(password, auth);
      await inspect(reopened, null, 0);
      equal(vault.isUnlocked(), false);
      equal(localStorage.getItem(STORAGE_KEY), legacy);
      await migrateLegacyToVault(localStorage, vault, password, auth);
      // A historical sparse DB1 migration preserves its original scope.
      await inspect(reopened, 'ACTIVE', 1);
      equal(await vault.get('appData'), initialData);
    } finally { await reopened.retireConnection(); }
  } finally { localStorage.removeItem(STORAGE_KEY); await first.retireConnection(); }
});
test('OBS-44 authenticated partial reservation can be discarded; stale owner cannot write', async () => {
  const store = new IndexedDbVaultStore();
  const reopened = new IndexedDbVaultStore(indexedDB, true);
  try {
    const original = await stage(store);
    const vault = fresh(reopened);
    await vault.discardIncompleteStaging(password, auth);
    equal(vault.isUnlocked(), false);
    await inspect(reopened, null, 0);
    await reject(() => original.put('settings', {synthetic:true}));
    await inspect(reopened, null, 0);
    await attempt(reopened);
    await inspect(reopened,'ACTIVE',10);
  } finally { await reopened.retireConnection(); await store.retireConnection(); }
});
for (const mode of ['wrong-password','missing-authority','revoked-before','complete','corrupt','foreign-key','changed-inventory','changed-owner','revoked-transaction','abort-transaction','active']) {
  test('OBS-44 refuses ' + mode + ' without erasing any observed reservation', async () => {
    const store = new IndexedDbVaultStore();
    let admitted = 0, revoked = false, before, changed;
    class Interference extends IndexedDbVaultStore {
      async discardIncompleteStagingInventory(expected, authorize) {
        if (mode === 'changed-inventory') {
          const record = await store.getRecord('appData');
          const variant = structuredClone(record); variant.iv[0] ^= 1;
          await store.putRecord(variant);
          changed = await physicalState(store);
        }
        if (mode === 'changed-owner') {
          const metadata = await store.getMetadata();
          metadata.salt[0] ^= 1;
          await store.putMetadata(metadata);
          changed = await physicalState(store);
        }
        if (mode === 'revoked-transaction') {
          // First admission must succeed, transaction-time authorization must fail.
          return super.discardIncompleteStagingInventory(expected, () => {
            if (++admitted === 2) throw Error('synthetic transaction revocation');
            authorize();
          });
        }
        if (mode === 'abort-transaction') {
          IDBObjectStore.prototype.clear = function(...args) {
            const req = clear0.apply(this,args);
            if(this.name==='records') req.addEventListener('success',()=>{admitted++;this.transaction.abort();},{once:true});
            return req;
          };
        }
        return super.discardIncompleteStagingInventory(expected, authorize);
      }
    }
    const reopened = new Interference(indexedDB, true);
    try {
      const v = mode==='complete' || mode==='active' ? await attempt(store) : await stage(store);
      if(mode==='complete') { const m=await store.getMetadata(); await store.putMetadata({...m,state:'STAGING'}); }
      if(mode==='corrupt') { const record=await store.getRecord('appData'); new Uint8Array(record.ciphertext)[0]^=1; await store.putRecord(record); }
      if(mode==='foreign-key') {
        const record=await store.getRecord('appData'); const db=await openExistingPhysicalVault();
        try { const tx=db.transaction('records','readwrite');const done=txDone(tx);tx.objectStore('records').put({...record,recordKey:'foreign'});await done; } finally { db.close(); }
      }
      // Raw inventory rather than filtered keys, including deliberately unknown keys.
      const physical = async()=>{
        const db=await openExistingPhysicalVault();try{const tx=db.transaction(['metadata','records'],'readonly'),done=txDone(tx);const requests=['metadata','records'].map(n=>[tx.objectStore(n).getAllKeys(),tx.objectStore(n).getAll()]);await done;return JSON.parse(JSON.stringify(requests.map(pair=>pair.map(req=>req.result)),(_,x)=>x instanceof ArrayBuffer?[...new Uint8Array(x)]:x));}finally{db.close();}
      };
      before=await physical();
      const vault=fresh(reopened);
      const authorize=()=>{if(mode==='revoked-before'||revoked)throw Error('revoked');};
      await reject(()=>vault.discardIncompleteStaging(mode==='wrong-password'?'synthetic-wrong':password,mode==='missing-authority'?undefined:authorize));
      equal(vault.isUnlocked(),false);
      if (mode==='changed-inventory'||mode==='changed-owner') { assert(changed,'interference must actually execute');equal(await physicalState(store),changed); }
      else equal(await physical(),before,'physical inventory changed after refusal');
      if(mode==='revoked-transaction')equal(admitted,2);
      if(mode==='abort-transaction')equal(admitted,1);
      v.lock();
    } finally { await reopened.retireConnection(); await store.retireConnection(); }
  });
}

test('OBS-44 missing archive does not create storage', async () => {
  const store = new IndexedDbVaultStore(indexedDB,true);
  try {
    await reject(()=>fresh(store).discardIncompleteStaging(password,auth));
    equal((await indexedDB.databases()).filter(db=>db.name==='registro-docente-secure-vault').length,0);
  } finally { await store.retireConnection(); }
});
test('OBS-44 revocation during authenticated partial-record read prevents discard', async () => {
  const store = new IndexedDbVaultStore();
  const reopened = new IndexedDbVaultStore(indexedDB,true);
  const decrypt = SubtleCrypto.prototype.decrypt;
  try {
    await stage(store);
    const before = await physicalState(store);
    const vault=fresh(reopened); let hits=0;
    SubtleCrypto.prototype.decrypt=async function(...args){
      const value=await decrypt.apply(this,args);
      if(args[0]?.additionalData){hits++;vault.lock();}
      return value;
    };
    await reject(()=>vault.discardIncompleteStaging(password,auth),/revocata/);
    assert(hits>0,'real record decryption not observed');
    equal(await physicalState(store),before);
    equal(vault.isUnlocked(),false);
  } finally { SubtleCrypto.prototype.decrypt=decrypt;await reopened.retireConnection();await store.retireConnection(); }
});
test('OBS-44 revocation after committed discard does not pretend rollback or erase legacy source', async () => {
  const store = new IndexedDbVaultStore(); let revoked=false;
  class RevokedAfter extends IndexedDbVaultStore {
    async discardIncompleteStagingInventory(expected,authorize){await super.discardIncompleteStagingInventory(expected,authorize);revoked=true;}
  }
  const reopened=new RevokedAfter(indexedDB,true);
  localStorage.setItem(STORAGE_KEY,JSON.stringify(initialData));
  try {
    await stage(store);
    await reject(()=>fresh(reopened).discardIncompleteStaging(password,()=>{if(revoked)throw Error('revoked after commit');}),/revoked after commit/);
    equal(revoked,true);await inspect(store,null,0);
    equal(localStorage.getItem(STORAGE_KEY),JSON.stringify(initialData));
  } finally {localStorage.removeItem(STORAGE_KEY);await reopened.retireConnection();await store.retireConnection();}
});
test('OBS-44 version-fenced and existing-session adapters cannot initiate STAGING recovery or upgrade', async () => {
  const store=new IndexedDbVaultStore();
  let fence, existing;
  try {
    const staged=await stage(store);
    const observed=await store.readStagingInventory();
    await staged.discardStaging();
    await attempt(store);
    const before=await encryptedSnapshot(store);
    await store.retireConnection();
    fence=new VersionFencedVaultStore(indexedDB);
    await reject(()=>fence.discardIncompleteStagingInventory(observed,auth));
    equal((await indexedDB.databases()).find(db=>db.name==='registro-docente-secure-vault').version,1,'inherited recovery upgraded DB1');
    await reject(()=>fence.readStagingInventory());
    equal((await indexedDB.databases()).find(db=>db.name==='registro-docente-secure-vault').version,1,'inherited read upgraded DB1');
    await fence.retireConnection();
    existing=new ExistingSessionVaultStore(1,indexedDB);
    await reject(()=>existing.discardIncompleteStagingInventory(observed,auth));
    await reject(()=>existing.readStagingInventory());
    const check=new IndexedDbVaultStore(indexedDB,true);
    try{await inspect(check,'ACTIVE',10);equal(await encryptedSnapshot(check),before);}finally{await check.retireConnection();}
  } finally {await fence?.retireConnection();await existing?.retireConnection();await store.retireConnection();}
});
export const names=tests.map(t=>t.name);
export async function run(i){try{await tests[i].fn();return {name:tests[i].name,pass:true}}catch(e){return {name:tests[i].name,pass:false,error:String(e),stack:e.stack}}finally{IDBObjectStore.prototype.put=put0;IDBObjectStore.prototype.get=get0;IDBObjectStore.prototype.clear=clear0}}

// Supplementary scenarios are bundled through the existing canonical CR06 workflow.
export { names as obs50Names, run as runObs50 } from './obs50-transaction.fixture.mjs';
export { names as obs49ReadNames, run as runObs49Read } from './obs49-read.fixture.mjs';
export { names as obs49AuthNames, run as runObs49Auth } from './obs49-auth.fixture.mjs';

export { obs51Names, runObs51, obs52Names, runObs52 } from './obs50-transaction.fixture.mjs';
