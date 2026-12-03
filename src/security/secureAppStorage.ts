import type {
  AppData,
  AppSettings,
  OnlineSubmission,
  OnlineTest,
  UdaRecord
} from '../types';
import { assertCouncilSnapshotIntegrity } from '../council/councilEvidenceSnapshots';
import { createEmptyCopilotState } from '../copilot/emptyCopilotState';
import {
  isCopilotStateV1,
  normalizeLoadedCopilotState,
  type CopilotStateV1
} from '../copilot/state';
import type { LibraryStateV1 } from '../library/types';
import { createEmptyProfessionalMemoryState } from '../memory/emptyProfessionalMemoryState';
import type { ProfessionalMemoryStateV1 } from '../memory/types';
import { normalizePlanningState } from '../planning/normalizePlanningState';
import type { PlanningState } from '../planning/types';
import { sanitizePersistedSettings } from './dataClassification';
import type { VaultActivationState, VaultRecordKey } from './vaultTypes';
import { SecureVault } from './secureVault';
import { assertNoUnsupportedDocumentHistory } from './documentHistoryBackupFence';

export type VaultGateState =
  | 'CHECKING'
  | 'SETUP_REQUIRED'
  | 'MIGRATION_REQUIRED'
  | 'LOCKED'
  | 'RECOVERY_REQUIRED'
  | 'MIGRATING'
  | 'READY'
  | 'ERROR';

export interface VaultBootstrapInput {
  metadataState: VaultActivationState | null;
  hasLegacyData: boolean;
  indexedDbAvailable: boolean;
  webCryptoAvailable: boolean;
  /** Positive local evidence only; absence is never proof that no archive existed. */
  archivePreviouslyEstablished?: boolean;
  /** Outcome of a separate, read-only physical inventory; never authorizes writes. */
  physicalArchiveStatus?: 'absent' | 'complete' | 'incomplete' | 'unverifiable';
}

export interface BackupVerificationEvidence {
  readonly bytes: number;
  readonly sha256: string;
  readonly source: 'android-readback' | 'web-readback';
  /** 6: historical archive; 7: validated assessment evidence archive. */
  readonly payloadVersion: 6 | 7;
  readonly checkpointAt: string;
}

export interface SecureMeta {
  changes: number;
  lastBackup: string | null;
  /** Local-only attestation issued after verified copy and durable metadata commit. */
  verifiedBackupAt?: string;
  verifiedBackupEvidence?: BackupVerificationEvidence;
}

export interface SecureAppSnapshot {
  appData: AppData | null;
  settings: AppSettings | null;
  udas: UdaRecord[] | null;
  customTests: Record<string, OnlineTest> | null;
  submissions: OnlineSubmission[] | null;
  planning: PlanningState | null;
  library: LibraryStateV1 | null;
  professionalMemory: ProfessionalMemoryStateV1;
  copilotState: CopilotStateV1;
  meta: SecureMeta | null;
}

export interface CompleteSecureAppSnapshot {
  appData: AppData;
  settings: AppSettings;
  udas: UdaRecord[];
  customTests: Record<string, OnlineTest>;
  submissions: OnlineSubmission[];
  planning: PlanningState;
  library: LibraryStateV1;
  professionalMemory?: ProfessionalMemoryStateV1;
  copilotState?: CopilotStateV1;
  meta: SecureMeta;
}

type CanonicalCompleteSecureAppSnapshot = CompleteSecureAppSnapshot & {
  professionalMemory: ProfessionalMemoryStateV1;
  copilotState: CopilotStateV1;
};

const SNAPSHOT_KEYS = [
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
] as const;

function canonicalizeCompleteSnapshot(
  snapshot: CompleteSecureAppSnapshot
): CanonicalCompleteSecureAppSnapshot {
  return {
    appData: snapshot.appData,
    settings: sanitizePersistedSettings(snapshot.settings),
    udas: snapshot.udas,
    customTests: snapshot.customTests,
    submissions: snapshot.submissions,
    planning: normalizePlanningState(snapshot.planning),
    library: snapshot.library,
    professionalMemory: snapshot.professionalMemory ?? createEmptyProfessionalMemoryState(),
    copilotState: normalizeLoadedCopilotState(snapshot.copilotState ?? createEmptyCopilotState()),
    meta: snapshot.meta
  };
}

function snapshotEquals(left: SecureAppSnapshot, right: SecureAppSnapshot): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function requireCompleteSnapshot(snapshot: SecureAppSnapshot): CanonicalCompleteSecureAppSnapshot {
  for (const key of SNAPSHOT_KEYS) {
    if (snapshot[key] === null) {
      throw new Error(`Restore non verificabile: record ${key} mancante nel readback.`);
    }
  }
  return snapshot as CanonicalCompleteSecureAppSnapshot;
}

export async function verifyStagingSnapshot(values: Record<string, unknown>): Promise<void> {
  const snapshot = requireCompleteSnapshot(values as unknown as SecureAppSnapshot);
  assertNoUnsupportedDocumentHistory(snapshot);
  if (!Array.isArray(snapshot.appData?.classes) || !Array.isArray(snapshot.udas) || !Array.isArray(snapshot.submissions) || !snapshot.settings || typeof snapshot.settings !== 'object' || !snapshot.customTests || typeof snapshot.customTests !== 'object' || !isCopilotStateV1(snapshot.copilotState)) throw new Error('Contenuto archivio non verificabile.');
  await assertCouncilSnapshotIntegrity(snapshot.appData);
  const canonical = canonicalizeCompleteSnapshot(snapshot);
  if (!snapshotEquals(canonical, Object.fromEntries(SNAPSHOT_KEYS.map(k => [k,snapshot[k]])) as unknown as SecureAppSnapshot)) throw new Error('Contenuto archivio non canonico.');
}

export function decideVaultBootstrap(input: VaultBootstrapInput): VaultGateState {
  if (!input.indexedDbAvailable || !input.webCryptoAvailable) {
    return 'ERROR';
  }

  // Classification is not authentication or authorization to create storage.
  // In particular, a lost metadata record must never turn an established
  // professional archive into a supposedly fresh installation.
  if (input.physicalArchiveStatus === 'incomplete' ||
      input.physicalArchiveStatus === 'unverifiable' ||
      (input.archivePreviouslyEstablished === true && input.metadataState !== 'ACTIVE')) {
    return 'ERROR';
  }

  if (input.metadataState === 'STAGING') {
    return 'ERROR';
  }

  if (input.metadataState === 'ACTIVE') {
    return 'LOCKED';
  }

  return input.hasLegacyData ? 'MIGRATION_REQUIRED' : 'SETUP_REQUIRED';
}

export class SecureAppStorage {
  constructor(private readonly vault: SecureVault) {}

  async loadSnapshot(observeComplete?: (complete: boolean) => void): Promise<SecureAppSnapshot> {
    const [
      appData,
      settings,
      udas,
      customTests,
      submissions,
      storedPlanning,
      library,
      professionalMemory,
      storedCopilotState,
      meta
    ] = await Promise.all([
      this.vault.get<AppData>('appData'),
      this.vault.get<AppSettings>('settings'),
      this.vault.get<UdaRecord[]>('udas'),
      this.vault.get<Record<string, OnlineTest>>('customTests'),
      this.vault.get<OnlineSubmission[]>('submissions'),
      this.vault.get<unknown>('planning'),
      this.vault.get<LibraryStateV1>('library'),
      this.vault.get<ProfessionalMemoryStateV1>('professionalMemory'),
      this.vault.get<CopilotStateV1>('copilotState'),
      this.vault.get<SecureMeta>('meta')
    ]);

    // Determine completeness before historical defaults are synthesized.
    observeComplete?.([appData,settings,udas,customTests,submissions,storedPlanning,
      library,professionalMemory,storedCopilotState,meta].every(value=>value!==null&&value!==undefined));
    const planning = storedPlanning === null ? null : normalizePlanningState(storedPlanning);
    const copilotState = isCopilotStateV1(storedCopilotState)
      ? normalizeLoadedCopilotState(storedCopilotState)
      : createEmptyCopilotState();

    return {
      appData,
      settings,
      udas,
      customTests,
      submissions,
      planning,
      library,
      professionalMemory: professionalMemory ?? createEmptyProfessionalMemoryState(),
      copilotState,
      meta
    };
  }

  /** Read the committed datasets without the UI's defaults, sorting or
   * session-only projections. Missing datasets are not synthesized here.
   * The protected export caller serializes this read with admitted writes. */
  async loadExactBackupSnapshot(): Promise<CompleteSecureAppSnapshot | null> {
    const entries = await Promise.all(SNAPSHOT_KEYS.map(async key =>
      [key, await this.vault.get<unknown>(key)] as const
    ));
    if (entries.some(([, value]) => value === null || value === undefined)) return null;
    return Object.fromEntries(entries) as unknown as CompleteSecureAppSnapshot;
  }

  async saveAppData(value: AppData): Promise<void> {
    await assertCouncilSnapshotIntegrity(value);
    await this.vault.put('appData', value);
  }

  async saveAppDataAndMeta(appData: AppData, meta: SecureMeta): Promise<void> {
    await assertCouncilSnapshotIntegrity(appData);
    await this.vault.putMany([
      { key: 'appData', value: appData },
      { key: 'meta', value: meta }
    ]);
  }

  saveSettings(value: AppSettings): Promise<void> {
    return this.vault.put('settings', sanitizePersistedSettings(value));
  }

  saveSettingsAndMeta(settings: AppSettings, meta: SecureMeta): Promise<void> {
    return this.vault.putMany([
      { key: 'settings', value: sanitizePersistedSettings(settings) },
      { key: 'meta', value: meta }
    ]);
  }

  saveUdas(value: UdaRecord[]): Promise<void> {
    return this.vault.put('udas', value);
  }

  saveUdasAndMeta(udas: UdaRecord[], meta: SecureMeta): Promise<void> {
    return this.vault.putMany([
      { key: 'udas', value: udas },
      { key: 'meta', value: meta }
    ]);
  }

  saveCustomTests(value: Record<string, OnlineTest>): Promise<void> {
    return this.vault.put('customTests', value);
  }

  saveCustomTestsAndMeta(tests: Record<string, OnlineTest>, meta: SecureMeta): Promise<void> {
    return this.vault.putMany([
      { key: 'customTests', value: tests },
      { key: 'meta', value: meta }
    ]);
  }

  saveSubmissions(value: OnlineSubmission[]): Promise<void> {
    return this.vault.put('submissions', value);
  }

  saveSubmissionsAndMeta(submissions: OnlineSubmission[], meta: SecureMeta): Promise<void> {
    return this.vault.putMany([
      { key: 'submissions', value: submissions },
      { key: 'meta', value: meta }
    ]);
  }

  savePlanning(value: PlanningState): Promise<void> {
    return this.vault.put('planning', value);
  }

  savePlanningAndMeta(planning: PlanningState, meta: SecureMeta): Promise<void> {
    return this.vault.putMany([
      { key: 'planning', value: planning },
      { key: 'meta', value: meta }
    ]);
  }

  saveLibrary(value: LibraryStateV1): Promise<void> {
    return this.vault.put('library', value);
  }

  saveLibraryAndMeta(library: LibraryStateV1, meta: SecureMeta): Promise<void> {
    return this.vault.putMany([
      { key: 'library', value: library },
      { key: 'meta', value: meta }
    ]);
  }

  saveLibraryUdasAndMeta(library: LibraryStateV1, udas: UdaRecord[], meta: SecureMeta): Promise<void> {
    return this.vault.putMany([
      { key: 'library', value: library },
      { key: 'udas', value: udas },
      { key: 'meta', value: meta }
    ]);
  }

  saveProfessionalMemory(value: ProfessionalMemoryStateV1): Promise<void> {
    return this.vault.put('professionalMemory', value);
  }

  saveProfessionalMemoryAndMeta(
    memory: ProfessionalMemoryStateV1,
    meta: SecureMeta
  ): Promise<void> {
    return this.vault.putMany([
      { key: 'professionalMemory', value: memory },
      { key: 'meta', value: meta }
    ]);
  }

  saveCopilotState(copilotState: CopilotStateV1): Promise<void> {
    return this.vault.put('copilotState', copilotState);
  }

  saveCopilotStateAndMeta(copilotState: CopilotStateV1, meta: SecureMeta): Promise<void> {
    return this.vault.putMany([
      { key: 'copilotState', value: copilotState },
      { key: 'meta', value: meta }
    ]);
  }

  saveMeta(value: SecureMeta): Promise<void> {
    return this.vault.put('meta', value);
  }

  private writeCompleteSnapshotAtomic(snapshot: CompleteSecureAppSnapshot): Promise<void> {
    const sanitized = canonicalizeCompleteSnapshot(snapshot);
    return this.vault.putMany([
      { key: 'appData', value: sanitized.appData },
      { key: 'settings', value: sanitized.settings },
      { key: 'udas', value: sanitized.udas },
      { key: 'customTests', value: sanitized.customTests },
      { key: 'submissions', value: sanitized.submissions },
      { key: 'planning', value: sanitized.planning },
      { key: 'library', value: sanitized.library },
      { key: 'professionalMemory', value: sanitized.professionalMemory },
      { key: 'copilotState', value: sanitized.copilotState },
      { key: 'meta', value: sanitized.meta }
    ]);
  }

  private async restorePreviousPhysicalSnapshot(snapshot: SecureAppSnapshot): Promise<void> {
    const operations: Array<[VaultRecordKey, unknown]> = [
      ['appData', snapshot.appData],
      ['settings', snapshot.settings],
      ['udas', snapshot.udas],
      ['customTests', snapshot.customTests],
      ['submissions', snapshot.submissions],
      ['planning', snapshot.planning],
      ['library', snapshot.library],
      ['professionalMemory', snapshot.professionalMemory],
      ['copilotState', snapshot.copilotState],
      ['meta', snapshot.meta]
    ];

    for (const [key, value] of operations) {
      if (value === null) {
        await this.vault.delete(key);
      } else if (key === 'settings') {
        await this.saveSettings(value as AppSettings);
      } else {
        await this.vault.put(key, value);
      }
    }
  }

  /** Only for a staging archive owned by the caller. It contains no previous
   * user data. The owner handles disposal before activation, not rollback
   * of an established archive. Never use for replacing ACTIVE records. */
  async writeInitialSnapshotVerified(
    candidate: CompleteSecureAppSnapshot,
    assertAuthorized: () => void
  ): Promise<void> {
    assertAuthorized();
    assertNoUnsupportedDocumentHistory(candidate);
    const canonical = canonicalizeCompleteSnapshot(candidate);
    await assertCouncilSnapshotIntegrity(canonical.appData);
    assertAuthorized();
    await this.vault.putMany(SNAPSHOT_KEYS.map(key => ({key, value: canonical[key]})), assertAuthorized);
    assertAuthorized();
    const verified = requireCompleteSnapshot(await this.loadSnapshot());
    assertAuthorized();
    await assertCouncilSnapshotIntegrity(verified.appData);
    assertAuthorized();
    if (!snapshotEquals(verified, canonical)) {
      throw new Error('Configurazione non verificabile: il readback non coincide.');
    }
  }

  async restoreSnapshotVerified(
    candidate: CompleteSecureAppSnapshot,
    previousLogical?: CompleteSecureAppSnapshot
  ): Promise<CanonicalCompleteSecureAppSnapshot> {
    assertNoUnsupportedDocumentHistory(candidate);
    assertNoUnsupportedDocumentHistory(previousLogical);
    // The physical archive cannot be trusted to match a caller-supplied
    // previousLogical when an unsupported new domain may already be present.
    const physicalAppData = await this.vault.get<AppData>('appData');
    assertNoUnsupportedDocumentHistory(physicalAppData);
    const previousPhysical = previousLogical ? null : await this.loadSnapshot();
    const canonicalCandidate = canonicalizeCompleteSnapshot(candidate);
    // Reject malformed or tampered council snapshots before mutating the Vault.
    await assertCouncilSnapshotIntegrity(canonicalCandidate.appData);
    const canonicalPrevious = previousLogical ? canonicalizeCompleteSnapshot(previousLogical) : null;

    try {
      await this.writeCompleteSnapshotAtomic(canonicalCandidate);
      const verified = requireCompleteSnapshot(await this.loadSnapshot());
      await assertCouncilSnapshotIntegrity(verified.appData);
      if (!snapshotEquals(verified, canonicalCandidate)) {
        throw new Error('Restore non verificabile: il readback non coincide con lo snapshot candidato.');
      }
      return verified;
    } catch (restoreError) {
      try {
        if (canonicalPrevious) {
          await this.writeCompleteSnapshotAtomic(canonicalPrevious);
          const rollbackReadback = requireCompleteSnapshot(await this.loadSnapshot());
          if (!snapshotEquals(rollbackReadback, canonicalPrevious)) {
            throw new Error('Il readback del rollback non coincide con lo snapshot precedente.');
          }
        } else if (previousPhysical) {
          await this.restorePreviousPhysicalSnapshot(previousPhysical);
          const rollbackReadback = await this.loadSnapshot();
          if (!snapshotEquals(rollbackReadback, previousPhysical)) {
            throw new Error('Il readback del rollback non coincide con lo snapshot precedente.');
          }
        }
      } catch (rollbackError) {
        const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        throw new Error(`Restore fallito e rollback non verificato: ${detail}`);
      }

      const detail = restoreError instanceof Error ? restoreError.message : String(restoreError);
      throw new Error(`Restore rifiutato; snapshot precedente ripristinato: ${detail}`);
    }
  }
}
