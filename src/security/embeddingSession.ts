/** In-memory authority for professional embedding operations.
 * Only the protected root opens a generation, after successful authentication.
 * Revocation is synchronous; a previously admitted operation cannot acquire a new lease.
 */
let current: symbol | null = null;
const revocationListeners = new Set<() => void>();

// UI-owned derived capabilities must be cleared at the same authority boundary.
export function subscribeEmbeddingSessionRevocation(listener: () => void): () => void {
  revocationListeners.add(listener);
  return () => { revocationListeners.delete(listener); };
}


export function openEmbeddingSession(): void {
  revokeEmbeddingSession();
  current = Symbol('embedding-session');
}

export function revokeEmbeddingSession(): void {
  const hadAuthority = current !== null;
  current = null;
  if (!hadAuthority) return;
  for (const listener of [...revocationListeners]) {
    // One UI cleanup must never prevent revocation or another cleanup.
    try { listener(); } catch { /* authority is already revoked */ }
  }
}

export function requireEmbeddingSession(): symbol {
  if (current === null) throw new Error('Sessione embedding non autorizzata.');
  return current;
}

export function assertEmbeddingSession(lease: symbol): void {
  if (current !== lease) throw new Error('Sessione embedding revocata.');
}
