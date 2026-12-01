// Test-only synchronous model: no IndexedDB transaction or timing equivalence claimed.
import { sameMetadata } from './vaultStore';
import type { EncryptedVaultRecord, VaultMetadataV1, VaultRecordKey } from './vaultTypes';

export abstract class SyntheticVaultLifecycle {
  protected metadata: VaultMetadataV1 | null = null;
  protected readonly records = new Map<VaultRecordKey, EncryptedVaultRecord>();

  async claimInitialMetadata(metadata: VaultMetadataV1): Promise<void> {
    if (metadata.state !== 'STAGING' || this.metadata || this.records.size) throw new Error('Archivio non vuoto.');
    this.metadata = structuredClone(metadata);
  }
  async activateReservedMetadata(expected: VaultMetadataV1, assertAuthorized?: () => void, onCommitInvoked?: () => void): Promise<void> {
    assertAuthorized?.();
    if (expected.state !== 'STAGING' || !sameMetadata(this.metadata, expected)) throw new Error('Riserva non attuale.');
    assertAuthorized?.();
    onCommitInvoked?.();
    this.metadata = {...structuredClone(expected), state:'ACTIVE', updatedAt:new Date().toISOString()};
  }
  async discardReservedMetadata(expected: VaultMetadataV1): Promise<boolean> {
    if (expected.state !== 'STAGING' || !sameMetadata(this.metadata, expected)) return false;
    this.metadata = null;
    this.records.clear();
    return true;
  }
  async replaceActiveMetadata(expected: VaultMetadataV1, replacement: VaultMetadataV1, assertAuthorized: () => void): Promise<void> {
    if (expected.state !== 'ACTIVE' || replacement.state !== 'ACTIVE') throw new Error('Cambio metadata non ammesso.');
    assertAuthorized();
    assertAuthorized();
    if (!sameMetadata(this.metadata, expected)) throw new Error('Metadata archivio non più attuale.');
    this.metadata = structuredClone(replacement);
  }
}
