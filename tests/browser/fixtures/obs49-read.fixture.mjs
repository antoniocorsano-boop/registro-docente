import { SecureVault } from '../../../src/security/secureVault.ts';
import { IndexedDbVaultStore } from '../../../src/security/vaultStore.ts';
import { initializeNewArchive } from '../../../src/security/initialArchiveSetup.ts';
const password='synthetic-obs49-only';
const setup={mode:'professional',profile:{school:'Istituto sintetico',year:'2026/27',teacher:'Docente sintetico',subject:'Tecnologia'}};
const check=(condition,label)=>{if(!condition)throw Error(label)};
const capture=p=>p.then(()=>({rejected:false}),e=>({rejected:true,reason:String(e)}));
function barrier(){let signal;const promise=new Promise(resolve=>{signal=resolve});return {promise,signal};}
const byteReplacer=(_k,v)=>v instanceof Uint8Array?Array.from(v):v instanceof ArrayBuffer?Array.from(new Uint8Array(v)):v;
async function snapshot(s){let keys=(await s.listRecordKeys()).sort();const records=await Promise.all(keys.map(k=>s.getRecord(k)));return JSON.stringify({metadata:await s.getMetadata(),keys,records},byteReplacer);}
export const names=['locked-before-read','lock-during-decrypt','lock-after-native-decrypt','reauthentication-during-decrypt','decrypt-error'];
export async function run(name){
 const s=new IndexedDbVaultStore();const v=new SecureVault(s,m=>s.claimInitialMetadata(m));
 await initializeNewArchive(v,password,setup,()=>{});const before=await snapshot(s);const value=JSON.stringify(await v.get('appData'));const beforeKeys=(await s.listRecordKeys()).length;
 check(beforeKeys===10,'seed count');const dbs=await indexedDB.databases();check(dbs.some(x=>x.name==='registro-docente-secure-vault'&&x.version===1),'physical DB1');
 const original=SubtleCrypto.prototype.decrypt;let calls=0,entered=barrier(),finished=barrier(),release=barrier();let outcome;
 try {
  SubtleCrypto.prototype.decrypt=async function(...args){
   if(!args[0]?.additionalData)return original.apply(this,args);
   calls++;
   if(name==='decrypt-error')throw Error('synthetic decrypt failure');
   const pending=original.apply(this,args);entered.signal();const data=await pending;finished.signal();await release.promise;return data;
  };
  if(name==='locked-before-read'){v.lock();outcome=await capture(v.get('appData'));check(calls===0,'decrypt should not start');}
  else if(name==='decrypt-error'){outcome=await capture(v.get('appData'));check(calls===1,'decrypt call missing');check(outcome.reason.includes('synthetic decrypt failure'),'wrong refusal');}
  else {
   const pending=capture(v.get('appData'));await entered.promise;
   if(name==='lock-after-native-decrypt')await finished.promise;
   v.lock();
   if(name==='reauthentication-during-decrypt')await v.unlock(password);
   release.signal();outcome=await pending;check(calls===1,'unexpected decrypt count');
  }
  check(outcome.rejected,'late plaintext delivered');
  if(name!=='decrypt-error'&&name!=='locked-before-read')check(outcome.reason.includes('revocata'),'wrong revocation refusal');
 } finally {release.signal();SubtleCrypto.prototype.decrypt=original;}
 check(await snapshot(s)===before,'physical inventory changed');v.lock();await s.retireConnection();
 const fresh=new IndexedDbVaultStore(indexedDB,true);const w=new SecureVault(fresh);await w.unlock(password);
 check(await snapshot(fresh)===before,'cold reopen inventory changed');check(JSON.stringify(await w.get('appData'))===value,'cold reopen content changed');w.lock();await fresh.retireConnection();
 return {name,pass:true,version:1,decryptCalls:calls,inventoryIdentical:true,coldReopen:true};
}
