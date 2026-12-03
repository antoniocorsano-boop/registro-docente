import {
  KDF_ITERATIONS_V1,
  decryptJsonRecord,
  deriveKeyEncryptionKey,
  encryptJsonRecord,
  generateDataEncryptionKey,
  unwrapDataEncryptionKey,
  wrapDataEncryptionKey
} from './cryptoPrimitives';
import { isIncompleteStagingInventory, sameMetadata, type VaultStore } from './vaultStore';
import { validMeta, validRecords } from './versionFencedVaultStore';
import type { VaultMetadataV1, VaultRecordKey } from './vaultTypes';

export interface VaultWriteEntry {
  key: VaultRecordKey;
  value: unknown;
  schemaVersion?: number;
}

export class SecureVault {
  private sessionDek: CryptoKey | null = null;
  private sessionRevision = 0;

  private assertSessionRevision(revision: number): void {
    if (revision !== this.sessionRevision) throw new Error('Sessione archivio revocata: vault bloccato.');
  }
  private activeGeneration: VaultMetadataV1 | null = null;
  private initialReservation: VaultMetadataV1 | null = null;
  private mutationTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: VaultStore,
    private readonly reserveInitial?: (metadata: VaultMetadataV1) => Promise<void>
  ) {}

  private enqueueMutation(operation: () => Promise<void>): Promise<void> {
    const run = this.mutationTail.then(operation, operation);
    this.mutationTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private requireUnlocked(): CryptoKey {
    if (!this.sessionDek) {
      throw new Error('Secure Local Vault bloccato.');
    }
    return this.sessionDek;
  }

  private createSalt(): Uint8Array {
    if (!globalThis.crypto) {
      throw new Error('Web Crypto API non disponibile.');
    }
    return globalThis.crypto.getRandomValues(new Uint8Array(16));
  }

  async createStaging(password: string, assertAuthorized?: () => void): Promise<void> {
    const revision = this.sessionRevision;
    assertAuthorized?.();
    const existing = await this.store.getMetadata();
    if (existing) {
      throw new Error(`Secure Local Vault già presente in stato ${existing.state}.`);
    }

    assertAuthorized?.();
    const salt = this.createSalt();
    const dek = await generateDataEncryptionKey();
    assertAuthorized?.();
    const kek = await deriveKeyEncryptionKey(password, salt);
    assertAuthorized?.();
    const wrapped = await wrapDataEncryptionKey(dek, kek);
    assertAuthorized?.();
    const now = new Date().toISOString();

    const metadata: VaultMetadataV1 = {
      vaultVersion: 1,
      state: 'STAGING',
      kdf: {
        name: 'PBKDF2',
        hash: 'SHA-256',
        iterations: KDF_ITERATIONS_V1
      },
      salt,
      wrappedDek: wrapped.wrappedKey,
      wrapIv: wrapped.iv,
      createdAt: now,
      updatedAt: now
    };

    assertAuthorized?.();
    this.assertSessionRevision(revision);
    const reserve = this.reserveInitial ?? this.store.claimInitialMetadata?.bind(this.store);
    if (!reserve || !this.store.activateReservedMetadata || !this.store.discardReservedMetadata) {
      throw new Error('Riserva atomica non disponibile.');
    }
    const reservation = structuredClone(metadata);
    await reserve(metadata);
    try {
      assertAuthorized?.();
      this.assertSessionRevision(revision);
    } catch (error) {
      try { await this.store.discardReservedMetadata(reservation); } catch { /* protected recovery */ }
      throw error;
    }
    this.initialReservation = reservation;
    this.assertSessionRevision(revision);
    this.sessionDek = dek;
  }

  async initializeActive(password: string): Promise<void> {
    await this.createStaging(password);
    await this.activate();
  }

  async recoverStaging(password: string, verify: (values: Record<string, unknown>) => Promise<void>, assertAuthorized: () => void): Promise<void> {
    this.lock();
    const revision = this.sessionRevision;
    const authorize = () => { this.assertSessionRevision(revision); assertAuthorized(); };
    try {
      authorize();
      if (!this.store.readStagingInventory || !this.store.recoverStagingInventory) throw new Error('Recupero non disponibile.');
      const inventory = await this.store.readStagingInventory();
      const m = inventory.metadata;
      if (m.state !== 'STAGING' || !validMeta({...m,state:'ACTIVE'}) || Object.keys(m).length !== 8 || Object.keys(m.kdf).length !== 3 || !validRecords(inventory.records) || inventory.records.some(r => Object.keys(r).length !== 4)) throw new Error('Riserva incompleta o non verificabile.');
      authorize();
      const kek = await deriveKeyEncryptionKey(password,m.salt);
      const dek = await unwrapDataEncryptionKey(m.wrappedDek,m.wrapIv,kek);
      const values = Object.fromEntries(await Promise.all(inventory.records.map(async r => [r.recordKey,await decryptJsonRecord(r,dek)])));
      if (Object.values(values).some(v => v === null || v === undefined)) throw new Error('Riserva incompleta.');
      authorize();
      await verify(values);
      authorize();
      const active = await this.store.recoverStagingInventory(inventory,authorize);
      authorize();
      this.activeGeneration = structuredClone(active);
      this.sessionDek = dek;
    } catch (error) { this.lock(); throw error; }
  }

  /** Explicit restart of an interrupted first configuration, never a reset of ACTIVE.
   * Prove the original password and authenticate every existing partial record.
   * No session is published and no legacy source is modified. */
  async discardIncompleteStaging(password: string, assertAuthorized: () => void): Promise<void> {
    if (typeof assertAuthorized !== 'function') throw new Error('Conferma non autorizzata.');
    assertAuthorized();
    this.lock();
    const revision = this.sessionRevision;
    const authorize = () => { this.assertSessionRevision(revision); assertAuthorized(); };
    if (!this.store.readStagingInventory || !this.store.discardIncompleteStagingInventory) throw new Error('Ripartenza non disponibile.');
    const inventory = await this.store.readStagingInventory();
    const m = inventory.metadata;
    if (!isIncompleteStagingInventory(inventory) || !validMeta({...m,state:'ACTIVE'}) ||
        Object.keys(m).length !== 8 || Object.keys(m.kdf).length !== 3) {
      throw new Error('Configurazione non incompleta o non verificabile. Usa il recupero se completo.');
    }
    authorize();
    try {
      const kek = await deriveKeyEncryptionKey(password,m.salt);
      authorize();
      const dek = await unwrapDataEncryptionKey(m.wrappedDek,m.wrapIv,kek);
      authorize();
      for (const record of inventory.records) {
        await decryptJsonRecord(record,dek);
        authorize();
      }
    } catch (error) {
      authorize();
      throw new Error('Password originale errata o dati non verificabili. Nessun dato rimosso.', {cause:error});
    }
    authorize();
    await this.store.discardIncompleteStagingInventory(inventory,authorize);
    // Do not assume rollback if authority is revoked after transaction commit.
    authorize();
  }

  async unlock(password: string): Promise<void> {
    this.lock();
    const revision = this.sessionRevision;
    const metadata = await this.store.getMetadata();
    if (!metadata) {
      throw new Error('Secure Local Vault non configurato.');
    }
    if (metadata.state !== 'ACTIVE') {
      throw new Error(`Secure Local Vault in stato ${metadata.state}: non può essere usato come ACTIVE.`);
    }

    let dek: CryptoKey;
    try {
      const kek = await deriveKeyEncryptionKey(password, metadata.salt);
      dek = await unwrapDataEncryptionKey(
        metadata.wrappedDek,
        metadata.wrapIv,
        kek
      );
    } catch {
      this.assertSessionRevision(revision);
      this.sessionDek = null;
      throw new Error('Password errata o metadata del vault manomesso.');
    }
    const current = await this.store.getMetadata();
    this.assertSessionRevision(revision);
    if (!sameMetadata(current, metadata)) throw new Error('Metadata archivio non più attuale.');
    this.activeGeneration = structuredClone(metadata);
    this.sessionDek = dek;
  }

  lock(): void {
    this.sessionRevision++;
    this.initialReservation = null;
    this.activeGeneration = null;
    this.sessionDek = null;
  }

  isUnlocked(): boolean {
    return this.sessionDek !== null;
  }

  async get<T>(key: VaultRecordKey): Promise<T | null> {
    const revision = this.sessionRevision;
    const dek = this.requireUnlocked();
    const record = await this.store.getRecord(key);
    this.assertSessionRevision(revision);
    if (!record) return null;
    const value = await decryptJsonRecord<T>(record, dek);
    this.assertSessionRevision(revision);
    return value;
  }

  async put<T>(key: VaultRecordKey, value: T, schemaVersion = 1): Promise<void> {
    await this.putMany([{ key, value, schemaVersion }]);
  }

  async putMany(entries: readonly VaultWriteEntry[], assertAuthorized?: () => void): Promise<void> {
    const revision = this.sessionRevision;
    this.requireUnlocked();
    const reservation = this.initialReservation ?? this.activeGeneration;
    await this.enqueueMutation(async () => {
      this.assertSessionRevision(revision);
      assertAuthorized?.();
      const dek = this.requireUnlocked();
      const records = await Promise.all(
        entries.map(entry => encryptJsonRecord(entry.key, entry.schemaVersion ?? 1, entry.value, dek))
      );
      assertAuthorized?.();
      this.assertSessionRevision(revision);
      await this.store.putRecords(records, () => {
        assertAuthorized?.();
        this.assertSessionRevision(revision);
      }, reservation ?? undefined);
    });
  }

  async delete(key: VaultRecordKey): Promise<void> {
    const revision = this.sessionRevision;
    this.requireUnlocked();
    const reservation = this.initialReservation ?? this.activeGeneration;
    await this.enqueueMutation(async () => {
      this.assertSessionRevision(revision);
      this.requireUnlocked();
      await this.store.deleteRecord(key, () => this.assertSessionRevision(revision), reservation ?? undefined);
    });
  }

  async clearAll(): Promise<void> {
    this.lock();
    await this.enqueueMutation(() => this.store.clearAll());
  }

  async activate(assertAuthorized?: () => void, onCommitInvoked?: () => void): Promise<void> {
    assertAuthorized?.();
    this.requireUnlocked();
    if (this.store.activateReservedMetadata && this.store.discardReservedMetadata) {
      const reservation = this.initialReservation;
      if (!reservation) throw new Error('Riserva iniziale non disponibile.');
      let invoked = false;
      try {
        await this.store.activateReservedMetadata(reservation, () => {
          assertAuthorized?.();
          this.requireUnlocked();
          if (this.initialReservation !== reservation) throw new Error('Riserva iniziale non più attuale.');
        }, () => {
          onCommitInvoked?.();
          invoked = true;
        });
        const active = await this.store.getMetadata();
        if (!active || !sameMetadata(active, { ...reservation, state: 'ACTIVE', updatedAt: active.updatedAt }) || this.initialReservation !== reservation) throw new Error('Metadata archivio non più attuale.');
        this.activeGeneration = structuredClone(active);
      } catch (error) {
        this.activeGeneration = null;
        // Revoke access without losing the owned reservation needed by pre-activation cleanup.
        this.sessionRevision++;
        this.sessionDek = null;
        throw error;
      } finally {
        // Once ACTIVE was attempted, only the store's confirmed-abort path
        // may discard the reservation. A generic later catch cannot do so.
        if (invoked) this.initialReservation = null;
      }
      return;
    }
    throw new Error('Attivazione atomica non disponibile.');
  }

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    const revision = this.sessionRevision;
    await this.enqueueMutation(async () => {
    this.assertSessionRevision(revision);
    const metadata = await this.store.getMetadata();
    if (!metadata || metadata.state !== 'ACTIVE') {
      throw new Error('Cambio password disponibile solo per vault ACTIVE.');
    }

    let dek: CryptoKey;
    try {
      const oldKek = await deriveKeyEncryptionKey(oldPassword, metadata.salt);
      dek = await unwrapDataEncryptionKey(metadata.wrappedDek, metadata.wrapIv, oldKek);
    } catch {
      this.assertSessionRevision(revision);
      throw new Error('Password corrente errata.');
    }

    const salt = this.createSalt();
    const newKek = await deriveKeyEncryptionKey(newPassword, salt);
    const wrapped = await wrapDataEncryptionKey(dek, newKek);

    this.assertSessionRevision(revision);
    const replacement: VaultMetadataV1 = {
      ...metadata,
      salt,
      wrappedDek: wrapped.wrappedKey,
      wrapIv: wrapped.iv,
      updatedAt: new Date().toISOString()
    };
    if (!this.store.replaceActiveMetadata) throw new Error('Cambio password atomico non disponibile.');
    await this.store.replaceActiveMetadata(metadata, replacement, () => this.assertSessionRevision(revision));
    this.assertSessionRevision(revision);
    this.sessionRevision++;
    this.activeGeneration = structuredClone(replacement);
    this.sessionDek = dek;
    });
  }

  async discardStaging(): Promise<void> {
    if (this.store.discardReservedMetadata) {
      const reservation = this.initialReservation;
      try {
        if (!reservation || !await this.store.discardReservedMetadata(reservation)) {
          throw new Error('Riserva iniziale non eliminabile: proprietà non attestata o vault ACTIVE.');
        }
      } finally {
        this.lock();
      }
      return;
    }
    throw new Error('Scarto atomico non disponibile.');
  }
}
