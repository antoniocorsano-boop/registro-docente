import { describe, expect, test } from 'bun:test';
import { SecureVault } from './secureVault';
import { createDurableMutationCoordinator } from '../persistence/durableMutationCoordinator';
import { IndexedDbVaultStore, isIncompleteStagingInventory, sameMetadata, type VaultStore } from './vaultStore';
import type { EncryptedVaultRecord, VaultMetadataV1, VaultRecordKey } from './vaultTypes';

class MemoryVaultStore implements VaultStore {
  private metadata: VaultMetadataV1 | null = null;
  private readonly records = new Map<VaultRecordKey, EncryptedVaultRecord>();
  putRecordsCalls = 0;

  async getMetadata(): Promise<VaultMetadataV1 | null> {
    return this.metadata;
  }

  async putMetadata(metadata: VaultMetadataV1): Promise<void> {
    this.metadata = metadata;
  }

  async claimInitialMetadata(metadata: VaultMetadataV1): Promise<void> {
    if (metadata.state !== 'STAGING' || this.metadata || this.records.size) throw new Error('Archivio non vuoto.');
    this.metadata = structuredClone(metadata);
  }

  async activateReservedMetadata(expected: VaultMetadataV1, assertAuthorized?: () => void, onCommitInvoked?: () => void): Promise<void> {
    if (expected.state !== 'STAGING' || !sameMetadata(this.metadata, expected)) throw new Error('Riserva non attuale.');
    assertAuthorized?.();
    onCommitInvoked?.();
    this.metadata = { ...structuredClone(expected), state: 'ACTIVE', updatedAt: new Date().toISOString() };
  }

  async discardReservedMetadata(expected: VaultMetadataV1): Promise<boolean> {
    if (expected.state !== 'STAGING' || !sameMetadata(this.metadata, expected)) return false;
    this.metadata = null;
    this.records.clear();
    return true;
  }

  async replaceActiveMetadata(expected: VaultMetadataV1, replacement: VaultMetadataV1, assertAuthorized: () => void): Promise<void> {
    assertAuthorized();
    if (!sameMetadata(this.metadata, expected)) throw new Error('Metadata archivio non più attuale.');
    await this.putMetadata(replacement);
  }

  async getRecord(key: VaultRecordKey): Promise<EncryptedVaultRecord | null> {
    return this.records.get(key) ?? null;
  }

  async putRecord(record: EncryptedVaultRecord): Promise<void> {
    this.records.set(record.recordKey as VaultRecordKey, record);
  }

  async putRecords(records: EncryptedVaultRecord[], assertAuthorized?: () => void): Promise<void> {
    assertAuthorized?.();
    this.putRecordsCalls += 1;
    records.forEach(record => {
      this.records.set(record.recordKey as VaultRecordKey, record);
    });
  }

  async deleteRecord(key: VaultRecordKey, assertAuthorized?: () => void): Promise<void> {
    assertAuthorized?.();
    this.records.delete(key);
  }

  async listRecordKeys(): Promise<VaultRecordKey[]> {
    return [...this.records.keys()];
  }

  async clearAll(): Promise<void> {
    this.metadata = null;
    this.records.clear();
  }
}

class BlockingVaultStore extends MemoryVaultStore {
  putCalls = 0;
  private firstEnteredResolve!: () => void;
  private releaseFirstResolve!: () => void;
  readonly firstEntered = new Promise<void>(resolve => { this.firstEnteredResolve = resolve; });
  private readonly releaseFirst = new Promise<void>(resolve => { this.releaseFirstResolve = resolve; });

  private async blockFirstWrite(): Promise<void> {
    this.putCalls += 1;
    if (this.putCalls === 1) {
      this.firstEnteredResolve();
      await this.releaseFirst;
    }
  }

  override async putRecord(record: EncryptedVaultRecord): Promise<void> {
    await this.blockFirstWrite();
    await super.putRecord(record);
  }

  override async putRecords(records: EncryptedVaultRecord[], assertAuthorized?: () => void): Promise<void> {
    // This barrier models completion of an already admitted transaction.
    assertAuthorized?.();
    await this.blockFirstWrite();
    await super.putRecords(records);
  }

  release(): void {
    this.releaseFirstResolve();
  }
}

class RejectOnceBatchStore extends MemoryVaultStore {
  private rejectNext = true;

  override async putRecords(records: EncryptedVaultRecord[], assertAuthorized?: () => void): Promise<void> {
    if (this.rejectNext) {
      this.rejectNext = false;
      throw new Error('forced batch failure');
    }
    await super.putRecords(records, assertAuthorized);
  }
}

describe('SEC-1 vault storage boundary', () => {
  test('rejects an unavailable IndexedDB factory instead of falling back to plaintext storage', () => {
    expect(() => new IndexedDbVaultStore(undefined)).toThrow('IndexedDB');
  });

  test('defines a storage contract consumable by a memory test double', async () => {
    const store: VaultStore = new MemoryVaultStore();
    const metadata: VaultMetadataV1 = {
      vaultVersion: 1,
      state: 'STAGING',
      kdf: {
        name: 'PBKDF2',
        hash: 'SHA-256',
        iterations: 600_000
      },
      salt: new Uint8Array(16),
      wrappedDek: new ArrayBuffer(32),
      wrapIv: new Uint8Array(12),
      createdAt: '2026-10-21T00:00:00.000Z',
      updatedAt: '2026-10-21T00:00:00.000Z'
    };
    const record: EncryptedVaultRecord = {
      recordKey: 'appData',
      schemaVersion: 1,
      iv: new Uint8Array(12),
      ciphertext: new ArrayBuffer(24)
    };

    await store.putMetadata(metadata);
    await store.putRecord(record);

    expect(await store.getMetadata()).toEqual(metadata);
    expect(await store.getRecord('appData')).toEqual(record);
    expect(await store.listRecordKeys()).toEqual(['appData']);

    await store.deleteRecord('appData');
    expect(await store.getRecord('appData')).toBeNull();

    await store.clearAll();
    expect(await store.getMetadata()).toBeNull();
  });

  test('pins one IndexedDB transaction for a logical record batch', async () => {
    const source = await Bun.file('src/security/vaultStore.ts').text();

    const batch = source.split('async putRecords(')[1].split('async deleteRecord(')[0];
    expect(batch).toContain('records: EncryptedVaultRecord[], assertAuthorized?: () => void');
    expect(batch.split('db.transaction(').length - 1).toBe(1);
    expect(batch.indexOf('assertAuthorized?.()') >= 0 && batch.indexOf('assertAuthorized?.()') < batch.indexOf('db.transaction(')).toBe(true);
    expect(batch).toContain('const done = transactionDone(tx)');
    expect(batch).toContain('await Promise.all([\n      done,');
    expect(batch).toContain('records.map(record => requestToPromise(store.put(record)))');
    expect(source).toContain("db.transaction(RECORDS_STORE, 'readwrite')");
    expect(source).toContain('return this.putRecords([record])');
    expect(source).not.toContain('for (const record of records) {\n      await this.putRecord(record)');
  });
});

describe('OBS-44 incomplete STAGING recovery boundary', () => {
  test('refuses restart when the authenticated atomic capability is absent and preserves the reservation', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.createStaging('synthetic-obs44-password');
    await vault.put('appData',{synthetic:true});
    const metadata = structuredClone(await store.getMetadata());
    const record = structuredClone(await store.getRecord('appData'));
    await expect(vault.discardIncompleteStaging('synthetic-obs44-password',()=>{})).rejects.toThrow('Ripartenza non disponibile');
    expect(await store.getMetadata()).toEqual(metadata);
    expect(await store.getRecord('appData')).toEqual(record);
    expect(vault.isUnlocked()).toBe(false);
  });
  test('admits only strict partial STAGING metadata and known unique ciphertext shapes', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.createStaging('synthetic-obs44-password');
    await vault.put('appData',{synthetic:true});
    const metadata = (await store.getMetadata())!;
    const record = (await store.getRecord('appData'))!;
    expect(isIncompleteStagingInventory({metadata,records:[]})).toBe(true);
    expect(isIncompleteStagingInventory({metadata,records:[record]})).toBe(true);
    expect(isIncompleteStagingInventory({metadata:{...metadata,state:'ACTIVE'},records:[]})).toBe(false);
    expect(isIncompleteStagingInventory({metadata:{...metadata,kdf:{...metadata.kdf,iterations:1 as 600000}},records:[]})).toBe(false);
    expect(isIncompleteStagingInventory({metadata:{...metadata,createdAt:'invalid'},records:[]})).toBe(false);
    expect(isIncompleteStagingInventory({metadata:{...metadata,salt:new Uint8Array(1)},records:[]})).toBe(false);
    expect(isIncompleteStagingInventory({metadata,records:[record,record]})).toBe(false);
    expect(isIncompleteStagingInventory({metadata,records:[{...record,recordKey:'foreign'}]})).toBe(false);
    expect(isIncompleteStagingInventory({metadata,records:[{...record,iv:new Uint8Array(1)}]})).toBe(false);
  });
});

describe('SEC-1 SecureVault lifecycle', () => {
  test('initializes an active vault, locks it and requires unlock before reads', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);

    await vault.initializeActive('teacher-password');
    expect(vault.isUnlocked()).toBe(true);

    await vault.put('appData', { value: 7 });
    await expect(vault.get<{ value: number }>('appData')).resolves.toEqual({ value: 7 });

    vault.lock();
    expect(vault.isUnlocked()).toBe(false);
    await expect(vault.get('appData')).rejects.toThrow('bloccato');

    await expect(vault.unlock('wrong-password')).rejects.toThrow();
    await vault.unlock('teacher-password');
    await expect(vault.get<{ value: number }>('appData')).resolves.toEqual({ value: 7 });
  });

  test('keeps staging distinct from active and allows activation only from staging', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);

    await vault.createStaging('teacher-password');
    expect((await store.getMetadata())?.state).toBe('STAGING');

    vault.lock();
    await expect(vault.unlock('teacher-password')).rejects.toThrow('STAGING');

    const retryVault = new SecureVault(store);
    await expect(retryVault.activate()).rejects.toThrow('bloccato');
  });

  test('OBS-24 throwing precommit hook preserves only the exact owned staging reservation for cleanup', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.createStaging('synthetic-obs24-password');
    await vault.put('appData', { synthetic: true });
    const owned = await store.getMetadata();
    let hooks = 0;
    await expect(vault.activate(undefined, () => { hooks++; throw new Error('synthetic hook failure'); })).rejects.toThrow('synthetic hook failure');
    expect(hooks).toBe(1);
    expect(vault.isUnlocked()).toBe(false);
    expect(await store.getMetadata()).toEqual(owned);
    expect(await store.listRecordKeys()).toEqual(['appData']);
    await vault.discardStaging();
    expect(await store.getMetadata()).toBeNull();
    expect(await store.listRecordKeys()).toEqual([]);
  });

  test('changes password by rewrapping the DEK without reciphering records', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);

    await vault.initializeActive('old-password');
    await vault.put('settings', { theme: 'cyan' });
    const before = await store.getRecord('settings');

    await vault.changePassword('old-password', 'new-password');
    const after = await store.getRecord('settings');

    expect(after?.iv).toEqual(before?.iv);
    expect(after?.ciphertext).toEqual(before?.ciphertext);

    vault.lock();
    await expect(vault.unlock('old-password')).rejects.toThrow();
    await vault.unlock('new-password');
    await expect(vault.get<{ theme: string }>('settings')).resolves.toEqual({ theme: 'cyan' });
  });

  test('writes a logical batch through one store batch call', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('password');

    await vault.putMany([
      { key: 'appData', value: { classes: [], currentClassId: null } },
      { key: 'meta', value: { changes: 1, lastBackup: null } }
    ]);

    expect(store.putRecordsCalls).toBe(1);
    await expect(vault.get('appData')).resolves.toEqual({ classes: [], currentClassId: null });
    await expect(vault.get('meta')).resolves.toEqual({ changes: 1, lastBackup: null });

    await vault.put('settings', { theme: 'cyan' });
    await expect(vault.get('settings')).resolves.toEqual({ theme: 'cyan' });
  });

  test('does not call putRecords when one entry cannot be encrypted', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('password');

    await expect(vault.putMany([
      { key: 'appData', value: { ok: true } },
      { key: 'meta', value: { invalid: BigInt(1) } }
    ])).rejects.toThrow();

    expect(store.putRecordsCalls).toBe(0);
    await expect(vault.get('appData')).resolves.toBeNull();
  });

  test('a rejected batch does not poison a later vault mutation', async () => {
    const store = new RejectOnceBatchStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('password');

    await expect(vault.putMany([
      { key: 'appData', value: { first: true } },
      { key: 'meta', value: { changes: 1, lastBackup: null } }
    ])).rejects.toThrow('forced batch failure');

    await vault.put('meta', { changes: 2, lastBackup: null });
    await expect(vault.get('meta')).resolves.toEqual({ changes: 2, lastBackup: null });
  });

  test('serializes record mutations so a later save cannot be overwritten by an earlier slow save', async () => {
    const store = new BlockingVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('password');

    const first = vault.put('meta', { changes: 1, lastBackup: null });
    await store.firstEntered;
    const second = vault.put('meta', { changes: 2, lastBackup: null });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(store.putCalls).toBe(1);

    store.release();
    await Promise.all([first, second]);
    await expect(vault.get('meta')).resolves.toEqual({ changes: 2, lastBackup: null });
  });

  test('observes an admitted queued mutation when suspension revokes the vault before drain', async () => {
    const store = new BlockingVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('synthetic-suspension-test');
    const coordinator = createDurableMutationCoordinator();
    let published = 0;
    const save = (value: number) => coordinator.enqueue<number>({
      getCommitted: () => published,
      derive: () => value,
      persist: candidate => vault.put('meta', { changes: candidate, lastBackup: null }),
      publish: candidate => { published = candidate; }
    });
    const first = save(1);
    await store.firstEntered;
    const second = save(2);
    // Observe rejection from admission onward, without unhandled rejections.
    const secondResult = second.then(value => ({ value }), error => ({ error: String(error) }));
    const lease = coordinator.pauseAndDrain();
    expect(lease.resume()).toBe(false);
    await expect(save(3)).rejects.toThrow('Sessione in chiusura');
    // Model the real root's deadline deterministically, without changing its timer.
    vault.lock();
    expect(vault.isUnlocked()).toBe(false);
    await expect(vault.get('meta')).rejects.toThrow('bloccato');
    store.release();
    await expect(first).resolves.toBe(1);
    const outcome = await secondResult;
    expect(outcome).toHaveProperty('error');
    expect('error' in outcome && outcome.error).toContain('bloccato');
    await lease.drained;
    expect(published).toBe(1);
    expect(store.putCalls).toBe(1);
    // Re-authenticate only after settlement; rejected work was never committed.
    await vault.unlock('synthetic-suspension-test');
    await expect(vault.get('meta')).resolves.toEqual({ changes: 1, lastBackup: null });
    expect(lease.resume()).toBe(true);
    await expect(save(2)).resolves.toBe(2);
    await expect(vault.get('meta')).resolves.toEqual({ changes: 2, lastBackup: null });
  });

  test('clearAll locks immediately, waits for queued writes, then leaves no metadata or records', async () => {
    const store = new BlockingVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('password');

    const pendingWrite = vault.put('appData', { value: 'sensitive' });
    await store.firstEntered;
    const reset = vault.clearAll();

    expect(vault.isUnlocked()).toBe(false);
    await expect(vault.put('meta', { changes: 99 })).rejects.toThrow('bloccato');

    store.release();
    await pendingWrite;
    await reset;

    expect(await store.getMetadata()).toBeNull();
    expect(await store.listRecordKeys()).toEqual([]);
  });

  test('discards only staging vaults and never clears an active vault', async () => {
    const stagingStore = new MemoryVaultStore();
    const stagingVault = new SecureVault(stagingStore);
    await stagingVault.createStaging('password');
    await stagingVault.discardStaging();
    expect(await stagingStore.getMetadata()).toBeNull();
    expect(stagingVault.isUnlocked()).toBe(false);

    const activeStore = new MemoryVaultStore();
    const activeVault = new SecureVault(activeStore);
    await activeVault.initializeActive('password');
    await expect(activeVault.discardStaging()).rejects.toThrow('ACTIVE');
    expect((await activeStore.getMetadata())?.state).toBe('ACTIVE');
  });
});

describe('OBS-05 session revocation', () => {
  test('revocation remains effective during asynchronous authentication', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('synthetic-password');
    vault.lock();
    const pending = vault.unlock('synthetic-password');
    vault.lock();
    await expect(pending).rejects.toThrow();
    expect(vault.isUnlocked()).toBe(false);
    await vault.unlock('synthetic-password');
    expect(vault.isUnlocked()).toBe(true);
  });
  test('revocation remains effective during password change', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('synthetic-password');
    const pending = vault.changePassword('synthetic-password', 'synthetic-new-password');
    vault.lock();
    await expect(pending).rejects.toThrow();
    expect(vault.isUnlocked()).toBe(false);
    await vault.unlock('synthetic-password');
    expect(vault.isUnlocked()).toBe(true);
  });
  test('revocation remains effective during staging creation', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    const pending = vault.createStaging('synthetic-password');
    vault.lock();
    await expect(pending).rejects.toThrow();
    expect(vault.isUnlocked()).toBe(false);
    expect(await store.getMetadata()).toBeNull();
  });
});

describe('OBS-05 R22 archive continuity', () => {
  test('revoked password change preserves ciphertext and original credentials', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('synthetic-old');
    await vault.put('appData', { synthetic: 42 });
    const before = structuredClone(await store.getRecord('appData'));
    const metadata = structuredClone(await store.getMetadata());
    const pending = vault.changePassword('synthetic-old', 'synthetic-new');
    vault.lock();
    await expect(pending).rejects.toThrow();
    await expect(vault.get('appData')).rejects.toThrow();
    await expect(vault.put('appData', { synthetic: 99 })).rejects.toThrow();
    expect(await store.getMetadata()).toEqual(metadata);
    expect(await store.getRecord('appData')).toEqual(before);
    await vault.unlock('synthetic-old');
    expect(await vault.get('appData')).toEqual({ synthetic: 42 });
    await vault.changePassword('synthetic-old', 'synthetic-new');
    vault.lock();
    await expect(vault.unlock('synthetic-old')).rejects.toThrow();
    await vault.unlock('synthetic-new');
    expect(await vault.get('appData')).toEqual({ synthetic: 42 });
    expect(await store.getRecord('appData')).toEqual(before);
  });
  test('revocation after metadata commit does not reopen session or lose archive', async () => {
    class CommitStore extends MemoryVaultStore {
      afterCommit?: () => void;
      override async putMetadata(metadata: VaultMetadataV1) {
        await super.putMetadata(metadata);
        this.afterCommit?.();
      }
    }
    const store = new CommitStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('synthetic-old');
    await vault.put('appData', { synthetic: 42 });
    const before = structuredClone(await store.getRecord('appData'));
    store.afterCommit = () => vault.lock();
    await expect(vault.changePassword('synthetic-old', 'synthetic-new')).rejects.toThrow();
    expect(vault.isUnlocked()).toBe(false);
    expect(await store.getRecord('appData')).toEqual(before);
    await expect(vault.unlock('synthetic-old')).rejects.toThrow();
    await vault.unlock('synthetic-new');
    expect(await vault.get('appData')).toEqual({ synthetic: 42 });
  });
});


describe('OBS-05 R25', () => {
  test('late read cannot disclose plaintext after lock', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('synthetic');
    await vault.put('meta', { synthetic: 1 });
    const pending = vault.get('meta');
    vault.lock();
    await expect(pending).rejects.toThrow();
  });
  test('concurrent password changes cannot both succeed with the old password', async () => {
    const store = new MemoryVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('synthetic-old');
    const results = await Promise.allSettled([
      vault.changePassword('synthetic-old', 'synthetic-first'),
      vault.changePassword('synthetic-old', 'synthetic-second')
    ]);
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    vault.lock();
    await vault.unlock('synthetic-first');
  });
  test('queued write cannot cross a lock and reauthentication', async () => {
    const store = new BlockingVaultStore();
    const vault = new SecureVault(store);
    await vault.initializeActive('synthetic');
    const first = vault.put('meta', { synthetic: 1 });
    await store.firstEntered;
    const second = vault.put('meta', { synthetic: 2 });
    const result = second.then(() => false, () => true);
    vault.lock();
    await vault.unlock('synthetic');
    store.release();
    await first;
    expect(await result).toBe(true);
    expect(await vault.get('meta')).toEqual({ synthetic: 1 });
  });
});

// OBS-52: logical session boundaries over the existing memory adapter.
// A fresh SecureVault is not a new IndexedDB connection or process restart.
describe('OBS-52 synthetic session boundaries', () => {
  const password = 'synthetic-obs52';
  function deferred() {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    return {promise, release};
  }
  test('two authenticated instances read independently; revoked pending read never delivers', async () => {
    const entered = deferred(), release = deferred();
    class ReadBarrier extends MemoryVaultStore {
      holdNext = false;
      override async getRecord(key: VaultRecordKey) {
        const record = await super.getRecord(key);
        if (this.holdNext) { this.holdNext = false; entered.release(); await release.promise; }
        return record;
      }
    }
    const store = new ReadBarrier(), a = new SecureVault(store), b = new SecureVault(store);
    await a.initializeActive(password); await a.put('meta', {changes:52}); await b.unlock(password);
    const image = structuredClone(await store.getRecord('meta'));
    store.holdNext = true;
    const pending = a.get('meta').then(value => ({value}), error => ({error:String(error)}));
    await entered.promise;
    try { a.lock(); await expect(b.get('meta')).resolves.toEqual({changes:52}); }
    finally { release.release(); }
    expect(await pending).toHaveProperty('error'); expect(a.isUnlocked()).toBe(false); expect(b.isUnlocked()).toBe(true);
    expect(await store.getRecord('meta')).toEqual(image);
    const fresh = new SecureVault(store); await fresh.unlock(password); await expect(fresh.get('meta')).resolves.toEqual({changes:52});
  });
  test('failed adapter read never returns data; fresh authentication can read unchanged record', async () => {
    class RejectRead extends MemoryVaultStore {
      failNext = false;
      override async getRecord(key: VaultRecordKey) {
        if (this.failNext) { this.failNext=false; throw Error('synthetic read failure'); }
        return super.getRecord(key);
      }
    }
    const store=new RejectRead(), a=new SecureVault(store);
    await a.initializeActive(password); await a.put('meta',{changes:52}); const image=structuredClone(await store.getRecord('meta'));
    store.failNext=true; await expect(a.get('meta')).rejects.toThrow('synthetic read failure');
    expect(await store.getRecord('meta')).toEqual(image); a.lock();
    const b=new SecureVault(store); await b.unlock(password); await expect(b.get('meta')).resolves.toEqual({changes:52});
  });
  test('revocation at last metadata read during unlock rejects stale authentication but independent owner remains valid', async () => {
    const entered=deferred(),release=deferred();
    class UnlockBarrier extends MemoryVaultStore {
      remaining=0;
      override async getMetadata(){const m=await super.getMetadata(); if(this.remaining>0&&--this.remaining===0){entered.release();await release.promise;}return m;}
    }
    const store=new UnlockBarrier(),a=new SecureVault(store),b=new SecureVault(store);await a.initializeActive(password);await a.put('meta',{changes:52});a.lock();
    const before=structuredClone(await store.getMetadata());store.remaining=2;
    const pending=a.unlock(password).then(()=>true,()=>false);await entered.promise;
    try{a.lock();await b.unlock(password);expect(b.isUnlocked()).toBe(true);}finally{release.release();}
    expect(await pending).toBe(false);expect(a.isUnlocked()).toBe(false);expect(await store.getMetadata()).toEqual(before);await expect(b.get('meta')).resolves.toEqual({changes:52});
  });
  test('single, batch and deletion persist across fresh logical vault instances; locked delete never reaches adapter',async()=>{
    class DeleteProbe extends MemoryVaultStore {
      deletes=0; rejectNext=false;
      override async deleteRecord(key:VaultRecordKey,authorized?:()=>void){this.deletes++;if(this.rejectNext){this.rejectNext=false;throw Error('synthetic delete failure');}await super.deleteRecord(key,authorized);}
    }
    const s=new DeleteProbe(),a=new SecureVault(s);await a.initializeActive(password);await a.put('meta',{changes:52});a.lock();
    await expect(a.delete('meta')).rejects.toThrow('bloccato');expect(s.deletes).toBe(0);
    const b=new SecureVault(s);await b.unlock(password);await expect(b.get('meta')).resolves.toEqual({changes:52});
    await b.putMany([{key:'meta',value:{changes:53}},{key:'appData',value:{synthetic:true}}]);b.lock();
    const c=new SecureVault(s);await c.unlock(password);await expect(c.get('meta')).resolves.toEqual({changes:53});await expect(c.get('appData')).resolves.toEqual({synthetic:true});
    const before=structuredClone(await s.getRecord('meta'));s.rejectNext=true;await expect(c.delete('meta')).rejects.toThrow('synthetic delete failure');expect(await s.getRecord('meta')).toEqual(before);await c.delete('meta');c.lock();
    const d=new SecureVault(s);await d.unlock(password);await expect(d.get('meta')).resolves.toBeNull();await expect(d.get('appData')).resolves.toEqual({synthetic:true});expect(s.deletes).toBe(2);
  });
  test('adapter without recovery capability refuses competing attempts and preserves owned staging', async()=>{
    const store=new MemoryVaultStore(),owner=new SecureVault(store),a=new SecureVault(store),b=new SecureVault(store);
    await owner.createStaging(password);await owner.put('meta',{changes:52});const before=structuredClone(await store.getMetadata()),record=structuredClone(await store.getRecord('meta'));let verify=0;
    const [x,y]=await Promise.allSettled([a.recoverStaging(password,async()=>{verify++;},()=>{}),b.discardIncompleteStaging(password,()=>{})]);
    expect(x.status).toBe('rejected');expect(y.status).toBe('rejected');expect(verify).toBe(0);expect(a.isUnlocked()).toBe(false);expect(b.isUnlocked()).toBe(false);expect(await store.getMetadata()).toEqual(before);expect(await store.getRecord('meta')).toEqual(record);
    await owner.discardStaging();expect(await store.getMetadata()).toBeNull();expect(await store.listRecordKeys()).toEqual([]);
    const fresh=new SecureVault(store);await fresh.initializeActive(password);expect(fresh.isUnlocked()).toBe(true);
  });
  test('revocation after encryption prevents single-write adapter admission',async()=>{
    const entered=deferred(),release=deferred(),store=new MemoryVaultStore(),vault=new SecureVault(store);
    await vault.initializeActive(password);await vault.put('meta',{changes:52});const image=structuredClone(await store.getRecord('meta')),calls=store.putRecordsCalls;
    const encrypt=crypto.subtle.encrypt;
    crypto.subtle.encrypt=async function(...args:Parameters<SubtleCrypto['encrypt']>){const data=await encrypt.apply(this,args);entered.release();await release.promise;return data;};
    const pending=vault.put('meta',{changes:53}).then(()=>true,()=>false);
    try{await entered.promise;vault.lock();release.release();expect(await pending).toBe(false);expect(store.putRecordsCalls).toBe(calls);expect(await store.getRecord('meta')).toEqual(image);}
    finally{crypto.subtle.encrypt=encrypt;release.release();}
    const fresh=new SecureVault(store);await fresh.unlock(password);await expect(fresh.get('meta')).resolves.toEqual({changes:52});
  });
  test('logical reopen distinguishes staging, active and discarded reservations',async()=>{
    const s=new MemoryVaultStore(),owner=new SecureVault(s),observer=new SecureVault(s);await owner.createStaging(password);await owner.put('meta',{changes:52});const staging=structuredClone(await s.getMetadata());
    await expect(observer.unlock(password)).rejects.toThrow('STAGING');expect(await s.getMetadata()).toEqual(staging);
    await owner.activate();const active=structuredClone(await s.getMetadata());owner.lock();const fresh=new SecureVault(s);await fresh.unlock(password);await expect(fresh.get('meta')).resolves.toEqual({changes:52});await expect(observer.discardStaging()).rejects.toThrow();expect(await s.getMetadata()).toEqual(active);
    const t=new MemoryVaultStore(),a=new SecureVault(t);await a.createStaging(password);await a.put('meta',{changes:52});await a.discardStaging();const b=new SecureVault(t);await expect(b.unlock(password)).rejects.toThrow();expect(await t.listRecordKeys()).toEqual([]);await b.initializeActive(password);expect(b.isUnlocked()).toBe(true);
  });
  test('explicit synthetic reset failure before mutation preserves the model; successful reset requires a fresh logical setup',async()=>{
    class ResetProbe extends MemoryVaultStore {
      rejectNext=true; resets=0;
      override async clearAll(){this.resets++;if(this.rejectNext){this.rejectNext=false;throw Error('synthetic reset failure before mutation');}await super.clearAll();}
    }
    const s=new ResetProbe(),a=new SecureVault(s);await a.initializeActive(password);await a.put('meta',{changes:52});
    const before=structuredClone(await s.getMetadata()),record=structuredClone(await s.getRecord('meta'));
    await expect(a.clearAll()).rejects.toThrow('synthetic reset failure');expect(a.isUnlocked()).toBe(false);expect(s.resets).toBe(1);expect(await s.getMetadata()).toEqual(before);expect(await s.getRecord('meta')).toEqual(record);
    const b=new SecureVault(s);await b.unlock(password);await expect(b.get('meta')).resolves.toEqual({changes:52});await b.clearAll();expect(b.isUnlocked()).toBe(false);expect(s.resets).toBe(2);expect(await s.getMetadata()).toBeNull();expect(await s.listRecordKeys()).toEqual([]);
    const fresh=new SecureVault(s);await expect(fresh.unlock(password)).rejects.toThrow();await fresh.initializeActive(password);await expect(fresh.get('meta')).resolves.toBeNull();
  });
  test('owned synthetic discard delayed before mutation cannot clear a different reservation',async()=>{
    const entered=deferred(),release=deferred();
    class DiscardBarrier extends MemoryVaultStore { override async discardReservedMetadata(expected:VaultMetadataV1){entered.release();await release.promise;return super.discardReservedMetadata(expected);} }
    const s=new DiscardBarrier(),owner=new SecureVault(s),other=new SecureVault(s);await owner.createStaging(password);await owner.put('meta',{changes:52});const before=structuredClone(await s.getMetadata());const pending=owner.discardStaging();await entered.promise;
    try{await expect(other.createStaging(password)).rejects.toThrow();await expect(other.discardStaging()).rejects.toThrow();expect(await s.getMetadata()).toEqual(before);expect(await s.listRecordKeys()).toEqual(['meta']);}
    finally{release.release();}
    await pending;expect(await s.getMetadata()).toBeNull();expect(await s.listRecordKeys()).toEqual([]);await other.createStaging(password);expect((await s.getMetadata())?.state).toBe('STAGING');expect(sameMetadata(await s.getMetadata(),before)).toBe(false);
  });

});
