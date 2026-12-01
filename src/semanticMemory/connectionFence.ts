import type { LocalSemanticMemoryPort } from '../../vendor/contextual-copilot-semantic-memory/index';
import { assertEmbeddingSession, requireEmbeddingSession } from '../security/embeddingSession';
import { SemanticMemoryHttpError } from './httpClient';

// A connection is bound to the exact authenticated archive generation and
// explicit activation. No pending operation can acquire a replacement lease.
interface ConnectionLease { readonly connection: symbol; readonly archive: symbol }
interface SyncLease { readonly connection: ConnectionLease; readonly operation: symbol }
export function createSemanticConnectionFence() {
  let current: ConnectionLease | null = null;
  let activePort: LocalSemanticMemoryPort | null = null;
  let activeSync: SyncLease | null = null;

  function revoke(): void {
    current = null;
    activePort = null;
    activeSync = null;
  }
  function admit(): ConnectionLease {
    const archive = requireEmbeddingSession();
    revoke();
    return current = Object.freeze({ connection: Symbol('semantic-connection'), archive });
  }
  function isCurrent(lease: ConnectionLease): boolean {
    if (current !== lease) return false;
    try { assertEmbeddingSession(lease.archive); return true; } catch { return false; }
  }
  function check(lease: ConnectionLease): void {
    if (!isCurrent(lease)) throw new SemanticMemoryHttpError('SESSION_REVOKED');
  }
  function bind(port: LocalSemanticMemoryPort, lease: ConnectionLease): LocalSemanticMemoryPort {
    check(lease);
    if (activePort) throw new SemanticMemoryHttpError('CONNECTION_ALREADY_BOUND');
    const invoke = async <T>(operation: () => Promise<T>): Promise<T> => {
      check(lease);
      try {
        const result = await operation();
        check(lease);
        return result;
      } catch (error) {
        // A late HTTP_401 from an obsolete connection must not expire its successor.
        check(lease);
        throw error;
      }
    };
    const guarded: LocalSemanticMemoryPort = Object.freeze({
      mode: 'local' as const,
      health: () => invoke(() => port.health()),
      upsert: (request: Parameters<LocalSemanticMemoryPort['upsert']>[0]) => invoke(() => port.upsert(request)),
      remove: (request: Parameters<LocalSemanticMemoryPort['remove']>[0]) => invoke(() => port.remove(request)),
      search: (request: Parameters<LocalSemanticMemoryPort['search']>[0]) => invoke(() => port.search(request)),
    });
    activePort = guarded;
    return guarded;
  }
  function isPortCurrent(port: LocalSemanticMemoryPort): boolean {
    return activePort === port && current !== null && isCurrent(current);
  }
  function beginSync(port: LocalSemanticMemoryPort): SyncLease | null {
    if (!current || !isPortCurrent(port) || activeSync) return null;
    return activeSync = Object.freeze({ connection: current, operation: Symbol('semantic-sync') });
  }
  function isSyncCurrent(lease: SyncLease): boolean {
    return activeSync === lease && isCurrent(lease.connection);
  }
  function checkSync(lease: SyncLease): void {
    if (!isSyncCurrent(lease)) throw new SemanticMemoryHttpError('SESSION_REVOKED');
  }
  function finishSync(lease: SyncLease): boolean {
    if (!isSyncCurrent(lease)) return false;
    activeSync = null;
    return true;
  }
  return { admit, revoke, isCurrent, check, bind, isPortCurrent, beginSync, isSyncCurrent, checkSync, finishSync };
}
