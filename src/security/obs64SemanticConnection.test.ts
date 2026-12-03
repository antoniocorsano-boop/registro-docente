import { afterEach, expect, test } from 'bun:test';
import type { LocalSemanticMemoryPort, SemanticMemoryProjectionV1 } from '../../vendor/contextual-copilot-semantic-memory/index';
import { openEmbeddingSession, revokeEmbeddingSession } from './embeddingSession';
import { SemanticMemoryHttpError, SemanticMemoryRevisionConflictError } from '../semanticMemory/httpClient';
import { syncRegistroSemanticMemory } from '../semanticMemory/sync';
import { loadSemanticMemorySyncLedger } from '../semanticMemory/syncLedger';

const endpoint = 'http://127.0.0.1:8765';
const health = {schema:'trama.semantic-memory-health/v1',status:'ready',protocolVersion:1,modelId:'fixture',dimensions:768,indexRevision:'4'};
const source = {sourceAppId:'registro-docente',sourceType:'library-source',sourceId:'synthetic'};
const projection = {schema:'trama.semantic-memory-projection/v1',...source,revision:'synthetic-rev',namespace:'registro/library',title:'Fixture',text:'Synthetic only',dataClass:'TEACHER_PROFESSIONAL',canonicalRef:'registro://library/source/synthetic',updatedAt:'2026-12-01T00:00:00Z',metadata:{kind:'text'}} as SemanticMemoryProjectionV1;
const receipt = {schema:'trama.semantic-memory-upsert-receipt/v1',status:'inserted',source,revision:projection.revision};
class MemoryStorage implements Storage {
  private m = new Map<string,string>();
  get length(){return this.m.size;}
  clear(){this.m.clear();}
  getItem(k:string){return this.m.get(k)??null;}
  key(i:number){return [...this.m.keys()][i]??null;}
  removeItem(k:string){this.m.delete(k);}
  setItem(k:string,v:string){this.m.set(k,v);}
}
function deferred<T>() { let resolve!:(v:T)=>void, reject!:(e:unknown)=>void; const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;}); return {promise,resolve,reject}; }
function port(overrides:Partial<LocalSemanticMemoryPort>={}):LocalSemanticMemoryPort {
  return {mode:'local',health:async()=>health,upsert:async()=>receipt,remove:async()=>{throw Error('unexpected remove');},search:async()=>({schema:'trama.semantic-memory-search-response/v1',hits:[]}),...overrides} as LocalSemanticMemoryPort;
}
afterEach(()=>revokeEmbeddingSession());

test('OBS-64 rechecks authorization after receipt before CAS ledger write',async()=>{
  const storage=new MemoryStorage();let allowed=true;let calls=0;
  const r=await syncRegistroSemanticMemory({port:port({upsert:async()=>{calls++;allowed=false;return receipt as any;}}),endpoint,projections:[projection],storage,assertCurrent:()=>{if(!allowed)throw new SemanticMemoryHttpError('SESSION_REVOKED');}} as any);
  expect(calls).toBe(1);expect(r.errorCode).toBe('SESSION_REVOKED');expect(storage.length).toBe(0);
});
test('OBS-64 rechecks authorization before clearing a zero-index ledger',async()=>{
  const storage=new MemoryStorage();let allowed=true;let calls=0;
  const prior=await syncRegistroSemanticMemory({port:port(),endpoint,projections:[projection],storage});expect(prior.status).toBe('synced');
  const saved=storage.getItem(storage.key(0)!);
  const r=await syncRegistroSemanticMemory({port:port({health:async()=>{allowed=false;return {...health,indexRevision:'0'} as any;},upsert:async()=>{calls++;return receipt as any;}}),endpoint,projections:[projection],storage,assertCurrent:()=>{if(!allowed)throw new SemanticMemoryHttpError('SESSION_REVOKED');}} as any);
  expect(r.errorCode).toBe('SESSION_REVOKED');expect(calls).toBe(0);expect(storage.getItem(storage.key(0)!)).toBe(saved);
});

import { createSemanticConnectionFence } from '../semanticMemory/connectionFence';
import { subscribeEmbeddingSessionRevocation } from './embeddingSession';

test('disconnect stops remaining requests and discards late receipt; next sync conservatively surfaces CAS conflict',async()=>{
  openEmbeddingSession();const fence=createSemanticConnectionFence(),storage=new MemoryStorage();const first=deferred<void>(), entered=deferred<void>();let calls=0,committed=false;
  const runtime=port({upsert:async r=>{calls++;if(committed)throw new SemanticMemoryRevisionConflictError();entered.resolve();await first.promise;committed=true;return {...receipt,source:r.projection,revision:r.projection.revision} as any;}});
  const old=fence.bind(runtime,fence.admit());const op=fence.beginSync(old)!;
  const pending=syncRegistroSemanticMemory({port:old,endpoint,projections:[projection,{...projection,sourceId:'z',canonicalRef:'registro://library/source/z'}],storage,assertCurrent:()=>fence.checkSync(op)});
  await entered.promise;fence.revoke();first.resolve();const result=await pending;
  expect(result.errorCode).toBe('SESSION_REVOKED');expect(calls).toBe(1);expect(storage.length).toBe(0);expect(fence.finishSync(op)).toBe(false);expect(committed).toBe(true);
  const fresh=fence.bind(runtime,fence.admit());const freshOp=fence.beginSync(fresh)!;
  const retry=await syncRegistroSemanticMemory({port:fresh,endpoint,projections:[projection],storage,assertCurrent:()=>fence.checkSync(freshOp)});
  expect(retry.status).toBe('reconciliation-required');expect(retry.errorCode).toBe('REVISION_CONFLICT');expect(calls).toBe(2);expect(storage.length).toBe(0);expect(fence.finishSync(freshOp)).toBe(true);
});
test('bootstrap lease cannot publish after disconnect, archive reopen or newer bootstrap',()=>{
  openEmbeddingSession();const f=createSemanticConnectionFence();const old=f.admit();f.revoke();expect(()=>f.bind(port(),old)).toThrow('SESSION_REVOKED');
  const preReopen=f.admit();openEmbeddingSession();expect(()=>f.bind(port(),preReopen)).toThrow('SESSION_REVOKED');
  const first=f.admit(),last=f.admit();expect(()=>f.bind(port(),first)).toThrow('SESSION_REVOKED');const current=f.bind(port(),last);expect(f.isPortCurrent(current)).toBe(true);
  revokeEmbeddingSession();expect(()=>f.admit()).toThrow();expect(f.isPortCurrent(current)).toBe(false);
});
test('one synchronization per connection; old finally cannot release newer operation',()=>{
  openEmbeddingSession();const f=createSemanticConnectionFence(),a=f.bind(port(),f.admit());const old=f.beginSync(a)!;expect(f.beginSync(a)).toBeNull();
  const b=f.bind(port(),f.admit()),fresh=f.beginSync(b)!;expect(f.finishSync(old)).toBe(false);expect(f.isSyncCurrent(fresh)).toBe(true);expect(f.beginSync(b)).toBeNull();expect(f.finishSync(fresh)).toBe(true);expect(f.beginSync(b)).not.toBeNull();
});
test('late 401 and late successful search are both rejected for the obsolete connection',async()=>{
  openEmbeddingSession();const f=createSemanticConnectionFence();const h=deferred<any>(),q=deferred<any>();
  const old=f.bind(port({health:()=>h.promise,search:()=>q.promise}),f.admit());const p1=old.health(),p2=old.search({} as any);
  const outcomes=Promise.allSettled([p1,p2]);
  const fresh=f.bind(port(),f.admit());h.reject(new SemanticMemoryHttpError('HTTP_401',401));q.resolve({schema:'trama.semantic-memory-search-response/v1',hits:[]});
  for(const outcome of await outcomes){expect(outcome.status).toBe('rejected');if(outcome.status==='rejected')expect(outcome.reason.code).toBe('SESSION_REVOKED');}expect(f.isPortCurrent(fresh)).toBe(true);await expect(fresh.health()).resolves.toEqual(health);
});
test('all methods check the exact archive lease before transport',async()=>{
  openEmbeddingSession();const f=createSemanticConnectionFence();let calls=0;const bad=async()=>{calls++;throw Error('unexpected');};const a=f.bind(port({health:bad,upsert:bad,remove:bad,search:bad}),f.admit());
  revokeEmbeddingSession();openEmbeddingSession();for(const operation of [()=>a.health(),()=>a.upsert({} as any),()=>a.remove({} as any),()=>a.search({} as any)])await expect(operation()).rejects.toThrow('SESSION_REVOKED');expect(calls).toBe(0);
});
test('revocation notification closes capabilities synchronously, unsubscribes and isolates cleanup errors',()=>{
  openEmbeddingSession();const f=createSemanticConnectionFence(),a=f.bind(port(),f.admit());let notifications=0;const removeBad=subscribeEmbeddingSessionRevocation(()=>{throw Error('synthetic cleanup error');});const off=subscribeEmbeddingSessionRevocation(()=>{notifications++;f.revoke();});
  try {revokeEmbeddingSession();expect(notifications).toBe(1);expect(f.isPortCurrent(a)).toBe(false);revokeEmbeddingSession();expect(notifications).toBe(1);openEmbeddingSession();const b=f.bind(port(),f.admit());openEmbeddingSession();expect(notifications).toBe(2);expect(f.isPortCurrent(b)).toBe(false);off();revokeEmbeddingSession();expect(notifications).toBe(2);} finally {off();removeBad();}
});
test('revocation after remove receipt leaves prior ledger intact',async()=>{
  const storage=new MemoryStorage();await syncRegistroSemanticMemory({port:port(),endpoint,projections:[projection],storage});let allowed=true;const prior=loadSemanticMemorySyncLedger(endpoint,storage);
  const r=await syncRegistroSemanticMemory({port:port({remove:async()=>{allowed=false;return {schema:'trama.semantic-memory-remove-receipt/v1',status:'removed',source,revision:projection.revision} as any;}}),endpoint,projections:[],storage,assertCurrent:()=>{if(!allowed)throw new SemanticMemoryHttpError('SESSION_REVOKED');}});
  expect(r.errorCode).toBe('SESSION_REVOKED');expect(loadSemanticMemorySyncLedger(endpoint,storage)).toEqual(prior);
});
