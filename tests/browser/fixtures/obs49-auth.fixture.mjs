import { SecureVault } from '../../../src/security/secureVault.ts';
import { IndexedDbVaultStore } from '../../../src/security/vaultStore.ts';
import { initializeNewArchive } from '../../../src/security/initialArchiveSetup.ts';
const password='synthetic-obs49-original', nextPassword='synthetic-obs49-next';
const setup={mode:'professional',profile:{school:'Istituto sintetico',year:'2026/27',teacher:'Docente sintetico',subject:'Tecnologia'}};
const check=(condition,label)=>{if(!condition)throw Error(label)};
const capture=p=>p.then(()=>({rejected:false}),e=>({rejected:true,reason:String(e)}));
function barrier(){let signal;const promise=new Promise(resolve=>{signal=resolve});return {promise,signal};}
const replacer=(_k,v)=>v instanceof Uint8Array?Array.from(v):v instanceof ArrayBuffer?Array.from(new Uint8Array(v)):v;
async function snapshot(s){let keys=(await s.listRecordKeys()).sort();const records=await Promise.all(keys.map(k=>s.getRecord(k)));return {metadata:JSON.stringify(await s.getMetadata(),replacer),records:JSON.stringify({keys,records},replacer)};}
export const names=['auth-revocation-during-kdf','password-revocation-during-wrap','password-transaction-abort','password-revocation-after-commit'];
export async function run(name){
 class Store extends IndexedDbVaultStore { afterCommit; async replaceActiveMetadata(...args){await super.replaceActiveMetadata(...args);this.afterCommit?.();} }
 const s=new Store(),v=new SecureVault(s,m=>s.claimInitialMetadata(m));await initializeNewArchive(v,password,setup,()=>{});const before=await snapshot(s);const value=JSON.stringify(await v.get('appData'));check((await s.listRecordKeys()).length===10,'seed count');check((await indexedDB.databases()).some(x=>x.name==='registro-docente-secure-vault'&&x.version===1),'physical DB1');
 const derive=SubtleCrypto.prototype.deriveKey, encrypt=SubtleCrypto.prototype.encrypt, put=IDBObjectStore.prototype.put;let observed=0,entered=barrier(),release=barrier();let outcome;
 try {
  if(name==='auth-revocation-during-kdf'){
   v.lock();SubtleCrypto.prototype.deriveKey=async function(...args){const p=derive.apply(this,args);observed++;entered.signal();const data=await p;await release.promise;return data;};const pending=capture(v.unlock(password));await entered.promise;v.lock();release.signal();outcome=await pending;
  }else if(name==='password-revocation-during-wrap'){
   SubtleCrypto.prototype.encrypt=async function(...args){const p=encrypt.apply(this,args);if(args[0]?.additionalData)return p;observed++;entered.signal();const data=await p;await release.promise;return data;};const pending=capture(v.changePassword(password,nextPassword));await entered.promise;v.lock();release.signal();outcome=await pending;
  }else if(name==='password-transaction-abort'){
   IDBObjectStore.prototype.put=function(value,...args){const req=put.call(this,value,...args);if(this.name==='metadata'&&value?.state==='ACTIVE'){const tx=this.transaction;req.addEventListener('success',()=>{observed++;tx.abort()},{once:true});}return req;};outcome=await capture(v.changePassword(password,nextPassword));
  }else if(name==='password-revocation-after-commit'){
   s.afterCommit=()=>{observed++;v.lock();};outcome=await capture(v.changePassword(password,nextPassword));
  }else throw Error('unknown scenario');
  check(observed===1,'target boundary not reached once');check(outcome.rejected,'unexpected success');
  if(name!=='password-transaction-abort'){check(!v.isUnlocked(),'late session published');check(outcome.reason.includes('revocata'),'unexpected refusal');}
 }finally{release.signal();SubtleCrypto.prototype.deriveKey=derive;SubtleCrypto.prototype.encrypt=encrypt;IDBObjectStore.prototype.put=put;}
 const changed=name==='password-revocation-after-commit';const after=await snapshot(s);check(after.records===before.records,'ciphertext inventory changed');check((after.metadata!==before.metadata)===changed,'unexpected metadata change');v.lock();await s.retireConnection();
 const fresh=new IndexedDbVaultStore(indexedDB,true),w=new SecureVault(fresh);const bad=await capture(w.unlock(changed?password:nextPassword));check(bad.rejected,'incorrect credential accepted');await w.unlock(changed?nextPassword:password);const reopened=await snapshot(fresh);check(reopened.metadata===after.metadata&&reopened.records===after.records,'reopen drift');check(JSON.stringify(await w.get('appData'))===value,'reopen content changed');w.lock();await fresh.retireConnection();return {name,pass:true,version:1,boundaryObserved:observed,inventoryIdentical:true,metadataChanged:changed,coldReopen:true};
}
