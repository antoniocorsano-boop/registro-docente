import type {
  EncryptedVaultRecord,
  VaultMetadataV1,
  VaultRecordKey
} from './vaultTypes';

const DB_NAME = 'registro-docente-secure-vault';
const DB_VERSION = 1;
const METADATA_STORE = 'metadata';
const RECORDS_STORE = 'records';
const CURRENT_METADATA_KEY = 'current';

export type StagingInventory = { metadata: VaultMetadataV1; records: EncryptedVaultRecord[] };

export interface VaultStore {
  readStagingInventory?(): Promise<StagingInventory>;
  recoverStagingInventory?(expected: StagingInventory, assertAuthorized: () => void): Promise<VaultMetadataV1>;
  discardIncompleteStagingInventory?(expected: StagingInventory, assertAuthorized: () => void): Promise<void>;
  getMetadata(): Promise<VaultMetadataV1 | null>;
  claimInitialMetadata?(metadata: VaultMetadataV1): Promise<void>;
  putMetadata(metadata: VaultMetadataV1): Promise<void>;
  /** Optional for stores without the production atomic reservation contract. */
  activateReservedMetadata?(expected: VaultMetadataV1, assertAuthorized?: () => void, onCommitInvoked?: () => void): Promise<void>;
  discardReservedMetadata?(expected: VaultMetadataV1): Promise<boolean>;
  replaceActiveMetadata?(expected: VaultMetadataV1, replacement: VaultMetadataV1, assertAuthorized: () => void): Promise<void>;
  getRecord(key: VaultRecordKey): Promise<EncryptedVaultRecord | null>;
  putRecord(record: EncryptedVaultRecord): Promise<void>;
  putRecords(records: EncryptedVaultRecord[], assertAuthorized?: () => void, expectedReservation?: VaultMetadataV1): Promise<void>;
  deleteRecord(key: VaultRecordKey, assertAuthorized?: () => void, expectedReservation?: VaultMetadataV1): Promise<void>;
  listRecordKeys(): Promise<VaultRecordKey[]>;
  clearAll(): Promise<void>;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Operazione IndexedDB non riuscita.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('Transazione IndexedDB annullata.'));
    transaction.onerror = () => reject(transaction.error ?? new Error('Transazione IndexedDB non riuscita.'));
  });
}

function isVaultRecordKey(value: IDBValidKey): value is VaultRecordKey {
  return (
    typeof value === 'string' &&
    [
      'appData',
      'settings',
      'udas',
      'customTests',
      'submissions',
      'planning',
      'library',
      'professionalMemory',
      'copilotState',
      'meta'
    ].includes(value)
  );
}

/** Only a structurally valid, strictly incomplete subset may be discarded.
 * Unknown or corrupt records must be preserved for diagnosis. */
export function isIncompleteStagingInventory(inventory: StagingInventory): boolean {
  const {metadata:m,records} = inventory;
  const metadataKeys = ['vaultVersion','state','kdf','salt','wrappedDek','wrapIv','createdAt','updatedAt'];
  const kdfKeys = ['name','hash','iterations'];
  return !!m && typeof m === 'object' && Object.keys(m).length === metadataKeys.length &&
    metadataKeys.every(key => Object.prototype.hasOwnProperty.call(m,key)) &&
    m.vaultVersion === 1 && m.state === 'STAGING' && !!m.kdf && typeof m.kdf === 'object' &&
    Object.keys(m.kdf).length === kdfKeys.length && kdfKeys.every(key => Object.prototype.hasOwnProperty.call(m.kdf,key)) &&
    m.kdf.name === 'PBKDF2' && m.kdf.hash === 'SHA-256' && m.kdf.iterations === 600000 &&
    m.salt instanceof Uint8Array && m.salt.byteLength === 16 && m.wrapIv instanceof Uint8Array && m.wrapIv.byteLength === 12 &&
    m.wrappedDek instanceof ArrayBuffer && m.wrappedDek.byteLength >= 16 &&
    typeof m.createdAt === 'string' && Number.isFinite(Date.parse(m.createdAt)) &&
    typeof m.updatedAt === 'string' && Number.isFinite(Date.parse(m.updatedAt)) && Array.isArray(records) &&
    records.length < 10 &&
    new Set(records.map(r => r?.recordKey)).size === records.length &&
    records.every(r => sameKeys(r,{recordKey:0,schemaVersion:0,iv:0,ciphertext:0}) &&
      isVaultRecordKey(r.recordKey) && r.schemaVersion === 1 &&
      r.iv instanceof Uint8Array && r.iv.byteLength === 12 &&
      r.ciphertext instanceof ArrayBuffer && r.ciphertext.byteLength >= 16);
}

/** The reservation identity is its complete original metadata, not STAGING alone.
 * Unknown fields or malformed values are not proof of ownership. */
function sameKeys(value: unknown, expected: object): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' &&
    Object.keys(value).length === Object.keys(expected).length &&
    Object.keys(expected).every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);
}

export function sameMetadata(actual: unknown, expected: VaultMetadataV1): boolean {
  if (!sameKeys(actual, expected) ||
      !sameKeys(actual.kdf, expected.kdf)) return false;
  return actual.vaultVersion === expected.vaultVersion && actual.state === expected.state &&
    actual.createdAt === expected.createdAt && actual.updatedAt === expected.updatedAt &&
    actual.kdf.name === expected.kdf.name && actual.kdf.hash === expected.kdf.hash &&
    actual.kdf.iterations === expected.kdf.iterations &&
    actual.salt instanceof Uint8Array && sameBytes(actual.salt, expected.salt) &&
    actual.wrapIv instanceof Uint8Array && sameBytes(actual.wrapIv, expected.wrapIv) &&
    actual.wrappedDek instanceof ArrayBuffer &&
    sameBytes(new Uint8Array(actual.wrappedDek), new Uint8Array(expected.wrappedDek));
}

type ReservedMutation = 'committed' | 'not-owned' | { aborted: unknown };

export class IndexedDbVaultStore implements VaultStore {
  private readonly factory: IDBFactory;
  private databasePromise: Promise<IDBDatabase> | null = null;
  private connectionRetired = false;
  private activeConnection: IDBDatabase | null = null;
  private abandonOpen: (() => void) | null = null;

  constructor(factory: IDBFactory | undefined = globalThis.indexedDB, private readonly existingOnly = false) {
    if (!factory) {
      throw new Error('IndexedDB non disponibile: impossibile usare il Secure Local Vault.');
    }
    this.factory = factory;
  }

  /** The owner must drain admitted work before retiring its runtime. */
  async retireConnection(): Promise<void> {
    this.connectionRetired = true;
    this.abandonOpen?.();
    this.activeConnection?.close();
    this.activeConnection = null;
  }

  protected openDatabase(recoveryExistingOnly = false): Promise<IDBDatabase> {
    if (this.connectionRetired) return Promise.reject(new Error('Sessione archivio non più attuale.'));
    if (this.databasePromise) return this.databasePromise;

    this.databasePromise = new Promise((resolve, reject) => {
      const request = this.factory.open(DB_NAME, DB_VERSION);
      let abandoned = false;
      const fail = (error: Error | DOMException) => {
        abandoned = true;
        this.abandonOpen = null;
        reject(error);
      };
      this.abandonOpen = () => fail(new Error('Sessione archivio non più attuale.'));

      request.onupgradeneeded = () => {
        if (abandoned || this.connectionRetired || this.existingOnly || recoveryExistingOnly) { request.transaction?.abort(); return; }
        const db = request.result;
        if (!db.objectStoreNames.contains(METADATA_STORE)) {
          db.createObjectStore(METADATA_STORE);
        }
        if (!db.objectStoreNames.contains(RECORDS_STORE)) {
          db.createObjectStore(RECORDS_STORE, { keyPath: 'recordKey' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        if (abandoned || this.connectionRetired) { db.close(); return; }
        this.abandonOpen = null;
        this.activeConnection = db;
        resolve(db);
      };
      request.onerror = () => fail(request.error ?? new Error('Apertura IndexedDB non riuscita.'));
      request.onblocked = () => fail(new Error('Apertura IndexedDB bloccata da un’altra sessione.'));
    });

    return this.databasePromise;
  }

  /** Staging recovery is a DB1 initialization capability, not a capability
   * of migration fences or authenticated existing-session adapters. */
  protected get stagingRecoveryAllowed(): boolean { return true; }

  /** Recovery never uses the initial activation cleanup path. */
  private async stagingInventory(expected?: StagingInventory, authorize?: () => void, discardIncomplete = false): Promise<StagingInventory> {
    const refuse = () => new Error('Riserva STAGING non verificabile o non più attuale.');
    if (!this.stagingRecoveryAllowed) throw refuse();
    const db = await this.openDatabase(true);
    if (db.version !== 1 || this.connectionRetired) throw refuse();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([METADATA_STORE, RECORDS_STORE], expected ? 'readwrite' : 'readonly');
      let failure: unknown, result: StagingInventory;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? tx.error ?? refuse());
      tx.onerror = () => { failure ??= tx.error; };
      try {
        const m = tx.objectStore(METADATA_STORE), r = tx.objectStore(RECORDS_STORE);
        if (db.objectStoreNames.length !== 2 || m.keyPath !== null || m.autoIncrement || m.indexNames.length || r.keyPath !== 'recordKey' || r.autoIncrement || r.indexNames.length) throw refuse();
        const keys = m.getAllKeys(), current = m.get(CURRENT_METADATA_KEY), records = r.getAll(), recordKeys = r.getAllKeys();
        let pending = 4;
        const check = () => {
          if (--pending) return;
          try {
            const metadata = current.result as VaultMetadataV1;
            const values = records.result as EncryptedVaultRecord[];
            if (this.connectionRetired || keys.result.length !== 1 || keys.result[0] !== CURRENT_METADATA_KEY || !metadata || metadata.state !== 'STAGING' || recordKeys.result.length !== values.length || !recordKeys.result.every((key,i) => key === values[i].recordKey)) throw refuse();
            result = { metadata, records: values };
            if (expected) {
              if (!sameMetadata(metadata, expected.metadata) || values.length !== expected.records.length || !values.every((v,i) => {
                const e = expected.records[i];
                return sameKeys(v,e) && v.recordKey === e.recordKey && v.schemaVersion === e.schemaVersion && v.iv instanceof Uint8Array && sameBytes(v.iv,e.iv) && v.ciphertext instanceof ArrayBuffer && sameBytes(new Uint8Array(v.ciphertext),new Uint8Array(e.ciphertext));
              })) throw refuse();
              if (discardIncomplete && (!isIncompleteStagingInventory(result) || typeof authorize !== 'function')) throw refuse();
              authorize?.();
              if (discardIncomplete) {
                // Recheck the exact metadata and every ciphertext in the same
                // transaction; a complete or changed reservation is never erased.
                m.delete(CURRENT_METADATA_KEY);
                r.clear();
              } else {
                result.metadata = {...metadata,state:'ACTIVE',updatedAt:new Date().toISOString()};
                m.put(result.metadata,CURRENT_METADATA_KEY);
              }
            }
          } catch (error) { failure = error; tx.abort(); }
        };
        keys.onsuccess = current.onsuccess = records.onsuccess = recordKeys.onsuccess = check;
      } catch (error) { failure = error; tx.abort(); }
    });
  }

  readStagingInventory(): Promise<StagingInventory> { return this.stagingInventory(); }

  async recoverStagingInventory(expected: StagingInventory, assertAuthorized: () => void): Promise<VaultMetadataV1> {
    assertAuthorized();
    return (await this.stagingInventory(expected, assertAuthorized)).metadata;
  }

  async discardIncompleteStagingInventory(expected: StagingInventory, assertAuthorized: () => void): Promise<void> {
    if (typeof assertAuthorized !== 'function' || !isIncompleteStagingInventory(expected)) {
      throw new Error('Configurazione incompleta non verificabile. Nessun dato rimosso.');
    }
    assertAuthorized();
    await this.stagingInventory(expected, assertAuthorized, true);
  }

  async getMetadata(): Promise<VaultMetadataV1 | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(METADATA_STORE, 'readonly');
    const [result] = await Promise.all([
      requestToPromise(tx.objectStore(METADATA_STORE).get(CURRENT_METADATA_KEY)),
      transactionDone(tx)
    ]);
    return (result as VaultMetadataV1 | undefined) ?? null;
  }

  /** Candidate-only initial reservation. Both stores must be empty in the
   * same readwrite transaction; add() must never replace an existing owner.
   * Success means the reservation has committed, not just a request success. */
  async claimInitialMetadata(metadata: VaultMetadataV1): Promise<void> {
    if (metadata.state !== 'STAGING') throw new Error('Configurazione iniziale non valida.');
    const db = await this.openDatabase();
    if (db.version !== 1) throw new Error('Versione archivio non ammessa per la configurazione iniziale.');
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([METADATA_STORE, RECORDS_STORE], 'readwrite');
      const refused = () => new Error('Archivio non vuoto. Nessun dato è stato sostituito.');
      let failure: unknown = null;
      const abort = (error: unknown) => {
        failure = error;
        try { tx.abort(); } catch { reject(error); }
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? tx.error ?? refused());
      tx.onerror = () => { failure ??= tx.error ?? refused(); };
      try {
        const meta = tx.objectStore(METADATA_STORE);
        const records = tx.objectStore(RECORDS_STORE);
        const metaCount = meta.count();
        const recordCount = records.count();
        let remaining = 2;
        const reserve = () => {
          if (--remaining !== 0) return;
          try {
            if (metaCount.result !== 0 || recordCount.result !== 0) throw refused();
            meta.add(metadata, CURRENT_METADATA_KEY);
          } catch (error) { abort(error); }
        };
        metaCount.onsuccess = recordCount.onsuccess = reserve;
      } catch (error) { abort(error); }
    });
  }

  /** Compare ownership and mutate within one transaction covering both stores.
   * Only onabort is evidence of a refused ACTIVE write; request errors or a
   * thrown exception alone never authorize recovery. */
  private async mutateReservedStaging(
    expected: VaultMetadataV1, action: 'activate' | 'discard',
    assertAuthorized?: () => void, onCommitInvoked?: () => void
  ): Promise<ReservedMutation> {
    assertAuthorized?.();
    const db = await this.openDatabase();
    if (db.version !== 1 || this.connectionRetired) throw new Error('Sessione archivio non più attuale.');
    return new Promise<ReservedMutation>((resolve, reject) => {
      const tx = db.transaction([METADATA_STORE, RECORDS_STORE], 'readwrite');
      let failure: unknown = null;
      let owned = false;
      let activationAttempted = false;
      const refused = () => new Error('Transazione archivio iniziale annullata.');
      const abort = (error: unknown) => {
        failure = error;
        try { tx.abort(); } catch { reject(error); }
      };
      tx.oncomplete = () => resolve(owned ? 'committed' : 'not-owned');
      tx.onerror = () => { failure ??= tx.error ?? refused(); };
      tx.onabort = () => {
        const error = failure ?? tx.error ?? refused();
        if (activationAttempted) resolve({ aborted: error });
        else reject(error);
      };
      try {
        const meta = tx.objectStore(METADATA_STORE);
        const current = meta.get(CURRENT_METADATA_KEY);
        const count = meta.count();
        let remaining = 2;
        const mutate = () => {
          if (--remaining !== 0) return;
          try {
            if (count.result !== 1 || !(expected.state === 'STAGING' && sameMetadata(current.result, expected))) return;
            assertAuthorized?.();
            if (this.connectionRetired) throw new Error('Sessione archivio non più attuale.');
            owned = true;
            if (action === 'activate') {
              onCommitInvoked?.();
              activationAttempted = true;
              meta.put({ ...expected, state: 'ACTIVE', updatedAt: new Date().toISOString() }, CURRENT_METADATA_KEY);
            } else {
              meta.delete(CURRENT_METADATA_KEY);
              tx.objectStore(RECORDS_STORE).clear();
            }
          } catch (error) { abort(error); }
        };
        current.onsuccess = count.onsuccess = mutate;
      } catch (error) { abort(error); }
    });
  }

  async activateReservedMetadata(
    expected: VaultMetadataV1, assertAuthorized?: () => void, onCommitInvoked?: () => void
  ): Promise<void> {
    const outcome = await this.mutateReservedStaging(expected, 'activate', assertAuthorized, onCommitInvoked);
    if (outcome === 'committed') return;
    if (outcome === 'not-owned') throw new Error('Riserva iniziale non più attuale.');
    // The activation transaction has definitely aborted. Recheck the exact
    // reservation and authority in a fresh atomic transaction; a competing
    // ACTIVE/STAGING, revocation or unreadable store must not be cleared.
    try {
      await this.mutateReservedStaging(expected, 'discard', assertAuthorized);
    } catch {
      // Preserve the activation error and leave recovery to protected reopen.
    }
    throw outcome.aborted;
  }

  async discardReservedMetadata(expected: VaultMetadataV1): Promise<boolean> {
    return await this.mutateReservedStaging(expected, 'discard') === 'committed';
  }

  async replaceActiveMetadata(expected: VaultMetadataV1, replacement: VaultMetadataV1, assertAuthorized: () => void): Promise<void> {
    if (expected.state !== 'ACTIVE' || replacement.state !== 'ACTIVE') throw new Error('Cambio metadata non ammesso.');
    assertAuthorized();
    const db = await this.openDatabase();
    if (this.connectionRetired) throw new Error('Sessione archivio non più attuale.');
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(METADATA_STORE, 'readwrite');
      let failure: unknown;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Cambio password annullato.'));
      tx.onerror = () => { failure ??= tx.error; };
      const meta = tx.objectStore(METADATA_STORE);
      const current = meta.get(CURRENT_METADATA_KEY);
      current.onsuccess = () => {
        try {
          assertAuthorized();
          if (this.connectionRetired || !sameMetadata(current.result, expected)) throw new Error('Metadata archivio non più attuale.');
          meta.put(replacement, CURRENT_METADATA_KEY);
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  }

  async putMetadata(metadata: VaultMetadataV1): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(METADATA_STORE, 'readwrite');
    const done = transactionDone(tx);
    await requestToPromise(tx.objectStore(METADATA_STORE).put(metadata, CURRENT_METADATA_KEY));
    await done;
  }

  async getRecord(key: VaultRecordKey): Promise<EncryptedVaultRecord | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(RECORDS_STORE, 'readonly');
    const [result] = await Promise.all([
      requestToPromise(tx.objectStore(RECORDS_STORE).get(key)),
      transactionDone(tx)
    ]);
    return (result as EncryptedVaultRecord | undefined) ?? null;
  }

  putRecord(record: EncryptedVaultRecord): Promise<void> {
    return this.putRecords([record]);
  }

  /** Session writes must prove generation ownership in the same transaction as the mutation. */
  private async mutateReservedRecords(expected: VaultMetadataV1, action: (store: IDBObjectStore) => void, assertAuthorized?: () => void): Promise<void> {
    const db = await this.openDatabase();
    const refused = () => new Error('Generazione archivio non più attuale.');
    assertAuthorized?.();
    if (db.version !== 1 || this.connectionRetired) throw refused();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction([METADATA_STORE, RECORDS_STORE], 'readwrite');
      let failure: unknown;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? tx.error ?? refused());
      tx.onerror = () => { failure ??= tx.error ?? refused(); };
      const abort = (error: unknown) => { failure = error; try { tx.abort(); } catch { reject(error); } };
      try {
        const meta = tx.objectStore(METADATA_STORE);
        const current = meta.get(CURRENT_METADATA_KEY), count = meta.count();
        let remaining = 2;
        const check = () => {
          if (--remaining !== 0) return;
          try {
            if (this.connectionRetired || (expected.state !== 'STAGING' && expected.state !== 'ACTIVE') || count.result !== 1 || !sameMetadata(current.result, expected)) throw refused();
            assertAuthorized?.();
            action(tx.objectStore(RECORDS_STORE));
          } catch (error) { abort(error); }
        };
        current.onsuccess = count.onsuccess = check;
      } catch (error) { abort(error); }
    });
  }

  async putRecords(records: EncryptedVaultRecord[], assertAuthorized?: () => void, expectedReservation?: VaultMetadataV1): Promise<void> {
    if (expectedReservation) return this.mutateReservedRecords(expectedReservation, store => { for (const record of records) store.put(record); }, assertAuthorized);
    const db = await this.openDatabase();
    assertAuthorized?.();
    if (this.connectionRetired) throw new Error('Sessione archivio non più attuale.');
    const tx = db.transaction(RECORDS_STORE, 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore(RECORDS_STORE);

    await Promise.all([
      done,
      ...records.map(record => requestToPromise(store.put(record)))
    ]);
  }

  async deleteRecord(key: VaultRecordKey, assertAuthorized?: () => void, expectedReservation?: VaultMetadataV1): Promise<void> {
    if (expectedReservation) return this.mutateReservedRecords(expectedReservation, store => { store.delete(key); }, assertAuthorized);
    const db = await this.openDatabase();
    assertAuthorized?.();
    if (this.connectionRetired) throw new Error('Sessione archivio non più attuale.');
    const tx = db.transaction(RECORDS_STORE, 'readwrite');
    const done = transactionDone(tx);
    await requestToPromise(tx.objectStore(RECORDS_STORE).delete(key));
    await done;
  }

  async listRecordKeys(): Promise<VaultRecordKey[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(RECORDS_STORE, 'readonly');
    const [keys] = await Promise.all([
      requestToPromise(tx.objectStore(RECORDS_STORE).getAllKeys()),
      transactionDone(tx)
    ]);
    return keys.filter(isVaultRecordKey);
  }

  async clearAll(): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction([METADATA_STORE, RECORDS_STORE], 'readwrite');
    const done = transactionDone(tx);
    await Promise.all([
      requestToPromise(tx.objectStore(METADATA_STORE).clear()),
      requestToPromise(tx.objectStore(RECORDS_STORE).clear())
    ]);
    await done;
  }
}
