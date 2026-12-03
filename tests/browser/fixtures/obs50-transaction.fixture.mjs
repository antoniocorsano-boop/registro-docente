import {SecureVault} from '../../../src/security/secureVault.ts';
import {IndexedDbVaultStore} from '../../../src/security/vaultStore.ts';
import {ExistingSessionVaultStore} from '../../../src/security/existingSessionVaultStore.ts';
import {initializeNewArchive,createInitialArchiveSnapshot} from '../../../src/security/initialArchiveSetup.ts';
import {SecureAppStorage} from '../../../src/security/secureAppStorage.ts';
import {createAuthorizedVaultMigration} from '../../../src/security/authorizedVaultMigration.ts';
import {createLocalMigrationSessionBoundary} from '../../../src/security/migrationSessionBoundary.ts';
import {createDurableMutationCoordinator} from '../../../src/persistence/durableMutationCoordinator.ts';
import {captureDb2,sameDb2Physical} from '../../../src/security/db2PhysicalLifecycle.ts';
import {createBackupPayload} from '../../../src/security/backupPayload.ts';
import {encryptDataWithPassword} from '../../../src/cryptoUtils.ts';
import {migrateLegacyToVault,cleanupVerifiedLegacyAfterActivation} from '../../../src/security/legacyMigration.ts';
import {STORAGE_KEY,SETTINGS_KEY,META_KEY} from '../../../src/utils.ts';
const dbName='registro-docente-secure-vault',password='synthetic-obs50',copyPassword='synthetic-obs50-copy';
const setup={mode:'professional',profile:{school:'Istituto sintetico',year:'2026/27',teacher:'Docente sintetico',subject:'Tecnologia'}};
const check=(x,msg)=>{if(!x)throw Error(msg)};
const outcome=p=>p.then(value=>({ok:true,value}),e=>({ok:false,error:String(e)}));
function barrier(){let signal;const promise=new Promise(resolve=>{signal=resolve});return {promise,signal};}
const same=sameDb2Physical;
const version=async()=>(await indexedDB.databases()).find(x=>x.name===dbName)?.version??0;
const own=(s)=>new SecureVault(s,m=>s.claimInitialMetadata(m));
async function raw(){let db=await new Promise((resolve,reject)=>{let r=indexedDB.open(dbName);r.onupgradeneeded=()=>r.transaction.abort();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});try{return await new Promise((resolve,reject)=>{const tx=db.transaction(['metadata','records'],'readonly'),m=tx.objectStore('metadata').get('current'),r=tx.objectStore('records').getAll();tx.oncomplete=()=>resolve({version:db.version,metadata:m.result??null,records:r.result});tx.onabort=tx.onerror=()=>reject(tx.error)})}finally{db.close()}}
async function seed1(){const s=new IndexedDbVaultStore(),v=own(s);await initializeNewArchive(v,password,setup,()=>{});const snap=await new SecureAppStorage(v).loadExactBackupSnapshot();check(snap,'seed incomplete');const copy=new Blob([await encryptDataWithPassword(createBackupPayload(snap,'2026-11-30T12:00:00.000Z'),copyPassword)]);v.lock();await s.retireConnection();return {copy,snap,physical:await raw()}}
async function seed2(){const base=await seed1();const m=createAuthorizedVaultMigration();const grant=await m.prepare(password,base.copy,copyPassword);await m.migrate(grant,true);check(await version()===2,'not DB2');const p=await captureDb2(indexedDB);check(same(p.metadata,base.physical.metadata)&&same(p.records,base.physical.records),'migration changed bytes');return p;}
async function reopen2(expected,values={}){const s=new ExistingSessionVaultStore(2),v=own(s);try{await v.unlock(password);await s.verifyAuthenticatedRecords(password);for(const [k,val] of Object.entries(values))check(same(await v.get(k),val),'reopen content '+k);check(same(await captureDb2(indexedDB),expected),'reopen inventory differs')}finally{v.lock();await s.retireConnection()}}
async function db2(name){const before=await seed2();const s=new ExistingSessionVaultStore(2),v=own(s);const value={classes:[],currentClassId:null};let observed=0,expected=before,values={};const entered=barrier(),release=barrier();const derive=SubtleCrypto.prototype.deriveKey,encrypt=SubtleCrypto.prototype.encrypt,get=IDBObjectStore.prototype.get,put=IDBObjectStore.prototype.put;
 try{
 if(name==='db2-auth-revoke-kdf'){
  SubtleCrypto.prototype.deriveKey=async function(...args){const p=derive.apply(this,args);observed++;entered.signal();const data=await p;await release.promise;return data};const pending=outcome(v.unlock(password));await entered.promise;v.lock();release.signal();check(!(await pending).ok&&!v.isUnlocked(),'late authentication');
 }else{
 await v.unlock(password);
 if(name==='db2-auth-lock-read'){check(v.isUnlocked(),'not authenticated');v.lock();IDBObjectStore.prototype.get=function(...args){observed++;return get.apply(this,args)};check(!(await outcome(v.get('appData'))).ok&&observed===0,'locked read reached store');}
 else if(name==='db2-read-abort'){IDBObjectStore.prototype.get=function(...args){const req=get.apply(this,args);if(this.name==='records'&&args[0]==='appData'){const tx=this.transaction;req.addEventListener('success',()=>{observed++;tx.abort()},{once:true})}return req};check(!(await outcome(v.get('appData'))).ok&&observed===1,'read abort not observed');}
 else if(name==='db2-single-revoke-encrypt'||name==='db2-batch-revoke-encrypt'){
 SubtleCrypto.prototype.encrypt=async function(...args){const p=encrypt.apply(this,args);if(!args[0]?.additionalData)return p;observed++;entered.signal();const data=await p;await release.promise;return data};const pending=outcome(name.includes('batch')?v.putMany([{key:'appData',value},{key:'meta',value:{changes:9,lastBackup:null}}]):v.put('appData',value));await entered.promise;v.lock();release.signal();check(!(await pending).ok,'revoked write committed');check(observed===(name.includes('batch')?2:1),'encrypt count');
 }else if(name==='db2-single-abort'){IDBObjectStore.prototype.put=function(...args){const req=put.apply(this,args);if(this.name==='records'&&args[0]?.recordKey==='meta'){const tx=this.transaction;req.addEventListener('success',()=>{observed++;tx.abort()},{once:true})}return req};check(!(await outcome(v.put('meta',{changes:9,lastBackup:null}))).ok&&observed===1,'write abort not observed');}
 else if(name==='db2-single-commit'){values={meta:{changes:11,lastBackup:null}};await v.put('meta',values.meta);expected=await captureDb2(indexedDB);check(same(expected.metadata,before.metadata),'metadata changed');check(expected.records.filter((r,i)=>!same(r,before.records[i])).length===1&&!same(expected.records.find(r=>r.recordKey==='meta'),before.records.find(r=>r.recordKey==='meta')),'wrong record changed');v.lock();check(!(await outcome(v.get('meta'))).ok,'late read');observed=1;}
 else if(name==='db2-single-two-owners'){const otherS=new ExistingSessionVaultStore(2),other=own(otherS);await other.unlock(password);try{values={meta:{changes:12,lastBackup:null},appData:value};const results=await Promise.allSettled([v.put('meta',values.meta),other.put('appData',values.appData)]);check(results.every(x=>x.status==='fulfilled'),'concurrent write refused');expected=await captureDb2(indexedDB);check(same(expected.metadata,before.metadata)&&expected.records.filter((r,i)=>!same(r,before.records[i])).length===2,'lost concurrent write');observed=2;}finally{other.lock();await otherS.retireConnection()}}
 else throw Error('unknown DB2 scenario');
 }
 }finally{release.signal();SubtleCrypto.prototype.deriveKey=derive;SubtleCrypto.prototype.encrypt=encrypt;IDBObjectStore.prototype.get=get;IDBObjectStore.prototype.put=put;v.lock();await s.retireConnection()}
 check(same(await captureDb2(indexedDB),expected),'unexpected durable change');await reopen2(expected,values);return {name,pass:true,version:2,observed,inventoryUnchanged:same(before,expected),coldConnectionReopen:true};}
async function migration(name){const base=await seed1();let observed=0;
 if(name==='migration-two-grants'){
 const a=createAuthorizedVaultMigration(),b=createAuthorizedVaultMigration();const [ga,gb]=await Promise.all([a.prepare(password,base.copy,copyPassword),b.prepare(password,base.copy,copyPassword)]);const result=await Promise.allSettled([a.migrate(ga,true),b.migrate(gb,true)]);check(result.filter(x=>x.status==='fulfilled').length===1,'not exactly one upgrade');observed=2;check(!(await outcome(a.migrate(ga,true))).ok&&!(await outcome(b.migrate(gb,true))).ok,'grant replay accepted');
 }else if(name==='migration-revoke-after-commit'){
 const queue=createDurableMutationCoordinator();let owner=true;const original=IDBFactory.prototype.open;let boundary;IDBFactory.prototype.open=function(n,v){const req=original.call(this,n,v);if(n===dbName&&v===2){req.addEventListener('upgradeneeded',()=>{req.transaction.addEventListener('complete',()=>{observed++;owner=false;boundary.revoke()},{once:true})},{once:true})}return req};try{boundary=createLocalMigrationSessionBoundary({queue,isCurrent:()=>owner,readLocalCopy:async()=>base.copy,confirm:async()=>true,retireDb1:async()=>{}});const result=await boundary.run(password,copyPassword);check(result==='inspect-reopen-required','unexpected terminal '+result);check(observed===1,'commit not observed');check(await boundary.run(password,copyPassword)==='not-started','replay accepted')}finally{IDBFactory.prototype.open=original}
 }else throw Error('unknown migration scenario');
 check(await version()===2,'upgrade not committed');const after=await captureDb2(indexedDB);check(same(after.metadata,base.physical.metadata)&&same(after.records,base.physical.records),'upgrade rewrote encrypted image');await reopen2(after,{appData:base.snap.appData});return {name,pass:true,version:2,observed,inventoryUnchanged:true,coldConnectionReopen:true};}
const legacyKeys=[STORAGE_KEY,SETTINGS_KEY,META_KEY];
function seedLegacy(){localStorage.setItem(STORAGE_KEY,JSON.stringify({classes:[],currentClassId:null}));localStorage.setItem(SETTINGS_KEY,JSON.stringify({teacher:'Docente sintetico'}));localStorage.setItem(META_KEY,JSON.stringify({changes:3,lastBackup:null}));return legacyKeys.map(k=>localStorage.getItem(k))}
const legacyValues=()=>legacyKeys.map(k=>localStorage.getItem(k));
async function legacy(name){const initial=seedLegacy();const store=new IndexedDbVaultStore(),v=own(store);let current=true,observed=0;const authorize=()=>{if(!current)throw Error('synthetic authorization revoked')};const put=IDBObjectStore.prototype.put,get=IDBObjectStore.prototype.get,del=IDBObjectStore.prototype.delete;let result;
 try{
 if(name==='legacy-write-abort-retry'){
 IDBObjectStore.prototype.put=function(...args){const req=put.apply(this,args);if(this.name==='records'&&args[0]?.recordKey==='settings'){const tx=this.transaction;req.addEventListener('success',()=>{observed++;tx.abort()},{once:true})}return req};result=await outcome(migrateLegacyToVault(localStorage,v,password,authorize));check(!result.ok&&observed===1,'write abort absent');check(same(initial,legacyValues()),'legacy lost');const failed=await raw();check(failed.metadata===null&&failed.records.length===0,'discard incomplete');
 }else if(name==='legacy-read-abort-retry'){
 IDBObjectStore.prototype.get=function(...args){const req=get.apply(this,args);if(this.name==='records'&&args[0]==='appData'){const tx=this.transaction;req.addEventListener('success',()=>{observed++;tx.abort()},{once:true})}return req};result=await outcome(migrateLegacyToVault(localStorage,v,password,authorize));check(!result.ok&&observed===1,`read abort not propagated: observed=${observed}, fulfilled=${result.ok}, sourceRemoved=${legacyValues().every(x=>x===null)}`);check(same(initial,legacyValues()),'legacy lost');const failed=await raw();check(failed.metadata===null&&failed.records.length===0,'discard incomplete');
 }else if(name==='legacy-reservation-revoked-discard-abort'){
 const original=store.claimInitialMetadata.bind(store);store.claimInitialMetadata=async m=>{await original(m);observed++;current=false};IDBObjectStore.prototype.delete=function(...args){const req=del.apply(this,args);if(this.name==='metadata'){const tx=this.transaction;req.addEventListener('success',()=>{observed++;tx.abort()},{once:true})}return req};result=await outcome(migrateLegacyToVault(localStorage,v,password,authorize));check(!result.ok&&observed===2,'reserve and discard abort not reached');check(same(initial,legacyValues()),'legacy lost');const failed=await raw();check(failed.metadata?.state==='STAGING'&&failed.records.length===0,'reservation not retained');
 }else if(name==='legacy-two-initializations'){
 const secondStore=new IndexedDbVaultStore(),second=own(secondStore),entered=barrier(),release=barrier();const original=store.claimInitialMetadata.bind(store);store.claimInitialMetadata=async m=>{await original(m);observed++;entered.signal();await release.promise};const pending=outcome(migrateLegacyToVault(localStorage,v,password,authorize));await entered.promise;try{const competitor=await outcome(migrateLegacyToVault(localStorage,second,'synthetic-other-owner',()=>{}));check(!competitor.ok,'competing owner accepted');const still=await raw();check(still.metadata?.state==='STAGING'&&same(initial,legacyValues()),'competing owner changed source');}finally{release.signal();second.lock();await secondStore.retireConnection()}result=await pending;check(result.ok,'legitimate migration refused');check(legacyValues().every(x=>x===null),'source not cleaned');
 }else if(name==='legacy-revoke-after-activation-cleanup'){
 const original=store.activateReservedMetadata.bind(store);store.activateReservedMetadata=async (...args)=>{await original(...args);observed++;current=false};result=await outcome(migrateLegacyToVault(localStorage,v,password,authorize));check(!result.ok&&observed===1,'post activation revocation absent');check(same(initial,legacyValues()),'source deleted despite revoke');check((await raw()).metadata?.state==='ACTIVE','activation not durable');
 }else throw Error('unknown legacy scenario');
 }finally{IDBObjectStore.prototype.put=put;IDBObjectStore.prototype.get=get;IDBObjectStore.prototype.delete=del;v.lock();await store.retireConnection()}
 current=true;const fresh=new IndexedDbVaultStore(indexedDB,true),w=own(fresh);try{
 if(name==='legacy-reservation-revoked-discard-abort'){await w.discardIncompleteStaging(password,authorize);const empty=await raw();check(empty.metadata===null&&empty.records.length===0&&same(initial,legacyValues()),'restart changed source');await migrateLegacyToVault(localStorage,w,password,authorize)}
 else if(name==='legacy-write-abort-retry'||name==='legacy-read-abort-retry'){await migrateLegacyToVault(localStorage,w,password,authorize)}
 else if(name==='legacy-revoke-after-activation-cleanup'){await w.unlock(password);const before=await raw();const removed=await cleanupVerifiedLegacyAfterActivation(localStorage,w,authorize);check(removed.length===3&&same(before,await raw()),'cleanup rewrote archive');}
 else await w.unlock(password);
 check(legacyValues().every(x=>x===null),'legacy cleanup incomplete');check(same(await w.get('appData'),JSON.parse(initial[0])),'source content not preserved');check((await raw()).metadata?.state==='ACTIVE','active not established');
 }finally{w.lock();await fresh.retireConnection()}
 const last=await raw();const verify=new IndexedDbVaultStore(indexedDB,true),z=own(verify);try{await z.unlock(password);check(same(await z.get('appData'),JSON.parse(initial[0]))&&same(last,await raw()),'final reopen changed data')}finally{z.lock();await verify.retireConnection()}
 return {name,pass:true,version:1,observed,sourcePreservedUntilAuthorizedCleanup:true,coldConnectionReopen:true};}
async function db1(name){
 const base=await seed1();const s=new IndexedDbVaultStore(indexedDB,true);let observed=0,aborted=0;const abortEvent=barrier();const get=IDBObjectStore.prototype.get,keys=IDBObjectStore.prototype.getAllKeys;
 const inject=(req,tx)=>{tx.addEventListener('abort',()=>{aborted++;abortEvent.signal()},{once:true});if(name==='db1-record-abort-before-success'){observed++;tx.abort()}else req.addEventListener('success',()=>{observed++;tx.abort()},{once:true});return req};
 try{
  let pending;
  if(name==='db1-keys-abort'){IDBObjectStore.prototype.getAllKeys=function(...args){const req=keys.apply(this,args);return this.name==='records'?inject(req,this.transaction):req};pending=outcome(s.listRecordKeys())}
  else {const metadata=name==='db1-metadata-abort';IDBObjectStore.prototype.get=function(...args){const req=get.apply(this,args);return this.name===(metadata?'metadata':'records')?inject(req,this.transaction):req};pending=outcome(metadata?s.getMetadata():s.getRecord('appData'))}
  const result=await pending;await abortEvent.promise;check(observed===1&&aborted===1,`injection not observed: ${observed}/${aborted}`);check(!result.ok,`aborted read delivered: ${name}`);
 }finally{IDBObjectStore.prototype.get=get;IDBObjectStore.prototype.getAllKeys=keys;await s.retireConnection()}
 check(same(await raw(),base.physical),'DB1 inventory changed');const fresh=new IndexedDbVaultStore(indexedDB,true),w=own(fresh);try{await w.unlock(password);check(same(await w.get('appData'),base.snap.appData),'DB1 reopen data differs');check((await fresh.listRecordKeys()).length===10,'DB1 keys differ')}finally{w.lock();await fresh.retireConnection()}
 return {name,pass:true,version:1,observed,aborted,inventoryUnchanged:true,coldConnectionReopen:true};}
export const names=['db1-record-abort','db1-metadata-abort','db1-keys-abort','db1-record-abort-before-success','db2-auth-revoke-kdf','db2-auth-lock-read','db2-read-abort','db2-single-revoke-encrypt','db2-batch-revoke-encrypt','db2-single-abort','db2-single-commit','db2-single-two-owners','migration-two-grants','migration-revoke-after-commit','legacy-write-abort-retry','legacy-read-abort-retry','legacy-reservation-revoked-discard-abort','legacy-two-initializations','legacy-revoke-after-activation-cleanup'];
export const run=n=>n.startsWith('db1-')?db1(n):n.startsWith('db2-')?db2(n):n.startsWith('migration-')?migration(n):legacy(n);

// OBS-51: physical DB1 mutation admissions, cancellation and legacy cleanup.
async function mutations(name){
 const base=await seed1(), s=new IndexedDbVaultStore(indexedDB,true),v=own(s), key='meta', value={changes:51,lastBackup:null}, batch=[{key,value},{key:'appData',value:{classes:[],currentClassId:null}}];
 const original=base.physical, entered=barrier(),release=barrier(); let observed=0, expected=original, target='unchanged', other;
 const put=IDBObjectStore.prototype.put,del=IDBObjectStore.prototype.delete,get=IDBObjectStore.prototype.get,enc=SubtleCrypto.prototype.encrypt;
 const changedKeys=(a,b)=>a.records.filter(r=>!same(r,b.records.find(t=>t.recordKey===r.recordKey))).map(r=>r.recordKey).sort();
 try{
 if(name==='locked-single'||name==='locked-batch'||name==='locked-delete'){
  IDBObjectStore.prototype.put=function(...a){observed++;return put.apply(this,a)};IDBObjectStore.prototype.delete=function(...a){observed++;return del.apply(this,a)};
  const result=await outcome(name==='locked-single'?v.put(key,value):name==='locked-batch'?v.putMany(batch):v.delete(key));check(!result.ok&&observed===0,'locked mutation reached store');
 }else{
 await v.unlock(password);
 if(name==='single-revoke-encrypt'||name==='batch-revoke-encrypt'){
  SubtleCrypto.prototype.encrypt=async function(...a){const p=enc.apply(this,a);if(!a[0]?.additionalData)return p;observed++;entered.signal();const data=await p;await release.promise;return data};
  const pending=outcome(name==='single-revoke-encrypt'?v.put(key,value):v.putMany(batch));await entered.promise;v.lock();release.signal();check(!(await pending).ok,'revoked write committed');check(observed===(name==='single-revoke-encrypt'?1:2),'encrypt count');
 }else if(name==='single-abort'||name==='batch-abort'){
  IDBObjectStore.prototype.put=function(...a){const req=put.apply(this,a);if(this.name==='records'&&a[0]?.recordKey===key){const tx=this.transaction;req.addEventListener('success',()=>{observed++;tx.abort()},{once:true})}return req};check(!(await outcome(name==='single-abort'?v.put(key,value):v.putMany(batch))).ok&&observed===1,'write abort not propagated');
 }else if(name==='delete-abort'){
  IDBObjectStore.prototype.delete=function(...a){const req=del.apply(this,a);if(this.name==='records'&&a[0]===key){const tx=this.transaction;req.addEventListener('success',()=>{observed++;tx.abort()},{once:true})}return req};check(!(await outcome(v.delete(key))).ok&&observed===1,'delete abort not propagated');
 }else if(name==='delete-revoke-admission'){
  IDBObjectStore.prototype.get=function(...a){const req=get.apply(this,a);if(this.name==='metadata'&&this.transaction.mode==='readwrite'){req.addEventListener('success',()=>{observed++;v.lock()},{once:true})}return req};check(!(await outcome(v.delete(key))).ok&&observed===1,'revocation before delete not respected');
 }else if(name==='single-commit-revoke'||name==='batch-commit-revoke'||name==='delete-commit-revoke'){
  const inject=(req,tx)=>{tx.addEventListener('complete',()=>{observed++;v.lock();entered.signal()},{once:true});return req};
  if(name==='delete-commit-revoke')IDBObjectStore.prototype.delete=function(...a){const req=del.apply(this,a);return this.name==='records'&&a[0]===key?inject(req,this.transaction):req};
  else IDBObjectStore.prototype.put=function(...a){const req=put.apply(this,a);return this.name==='records'&&a[0]?.recordKey===key?inject(req,this.transaction):req};
  const result=await outcome(name==='delete-commit-revoke'?v.delete(key):name==='single-commit-revoke'?v.put(key,value):v.putMany(batch));await entered.promise;check(observed===1&&!v.isUnlocked(),'commit revocation not observed');check(result.ok,'durable commit misreported as rollback');expected=await raw();target=name==='delete-commit-revoke'?'deleted':name==='single-commit-revoke'?'single':'batch';
  check(same(expected.metadata,original.metadata),'metadata changed');check(same(changedKeys(original,expected),target==='batch'?['appData','meta']:['meta']),'unexpected affected records');check(expected.records.length===original.records.length-(target==='deleted'?1:0),'unexpected record count');
 }else if(name==='delete-stale-generation'||name==='batch-stale-generation'){
  other=new IndexedDbVaultStore(indexedDB,true);const w=own(other);await w.unlock(password);await w.changePassword(password,'synthetic-obs51-replaced');w.lock();expected=await raw();check(same(expected.records,original.records)&&!same(expected.metadata,original.metadata),'replacement not observed');const result=await outcome(name==='delete-stale-generation'?v.delete(key):v.putMany(batch));check(!result.ok,'stale generation changed archive');observed=1;target='new-password';
 }else throw Error('unknown '+name);
 }
 }finally{IDBObjectStore.prototype.put=put;IDBObjectStore.prototype.delete=del;IDBObjectStore.prototype.get=get;SubtleCrypto.prototype.encrypt=enc;v.lock();await s.retireConnection();if(other)await other.retireConnection()}
 check(same(await raw(),expected),'unexpected physical inventory');const fresh=new IndexedDbVaultStore(indexedDB,true),z=own(fresh);try{await z.unlock(target==='new-password'?'synthetic-obs51-replaced':password);if(target==='deleted')check(await z.get(key)===null,'deleted record returned');else if(target==='single'||target==='batch')check(same(await z.get(key),value),'write not durable');else check(same(await z.get(key),base.snap.meta),'unexpected meta on reopen');if(target==='batch')check(same(await z.get('appData'),batch[1].value),'batch not durable');else check(same(await z.get('appData'),base.snap.appData),'unrelated data changed');check(same(await raw(),expected),'reopen rewrote data')}finally{z.lock();await fresh.retireConnection()}
 return {name,pass:true,observed,target,coldConnectionReopen:true,physicalImageVerified:true};
}
async function legacyCleanup(name){
 const initial=seedLegacy();const store=new IndexedDbVaultStore(),v=own(store);let observed=0;const wrapper={getItem:k=>localStorage.getItem(k),removeItem:k=>{observed++;if(observed===2)throw Error('synthetic cleanup fault');localStorage.removeItem(k)}};
 try{const r=await outcome(migrateLegacyToVault(wrapper,v,password,()=>{}));check(!r.ok&&observed===2,'cleanup interruption not observed');const physical=await raw();check(physical.metadata?.state==='ACTIVE','archive not ACTIVE');check(legacyValues()[0]===null&&legacyValues()[1]===initial[1]&&legacyValues()[2]===initial[2],'unexpected partial cleanup');check(same(await v.get('appData'),JSON.parse(initial[0])),'removed source not in vault');v.lock();await store.retireConnection();const fresh=new IndexedDbVaultStore(indexedDB,true),z=own(fresh);try{await z.unlock(password);const removed=await cleanupVerifiedLegacyAfterActivation(localStorage,z,()=>{});check(removed.length===2&&legacyValues().every(x=>x===null),'retry cleanup failed');check(same(await raw(),physical),'retry changed active archive');check(same(await z.get('appData'),JSON.parse(initial[0])),'removed value lost')}finally{z.lock();await fresh.retireConnection()}return {name,pass:true,observed,partialCleanup:true,verifiedRetry:true,coldConnectionReopen:true};}finally{v.lock();await store.retireConnection()}
}
async function fullRecovery(name){
 const s=new IndexedDbVaultStore(),v=own(s),snap=createInitialArchiveSnapshot(setup);await v.createStaging(password);await new SecureAppStorage(v).writeInitialSnapshotVerified(snap,()=>{});v.lock();await s.retireConnection();const before=await raw();check(before.metadata?.state==='STAGING'&&before.records.length===10,'seed not full STAGING');
 const t=new IndexedDbVaultStore(indexedDB,true),w=own(t),entered=barrier(),release=barrier();let observed=0,authorized=true,verified=0;const decrypt=SubtleCrypto.prototype.decrypt;
 const authorize=()=>{if(!authorized)throw Error('synthetic authorization revoked')};const verify=async values=>{verified++;check(same(values,snap),'recovery snapshot differs')};
 try{
 if(name==='full-recovery-revoke-decrypt'){
 SubtleCrypto.prototype.decrypt=async function(...a){const p=decrypt.apply(this,a);if(!a[0]?.additionalData)return p;observed++;entered.signal();const data=await p;await release.promise;return data};const pending=outcome(w.recoverStaging(password,verify,authorize));await entered.promise;authorized=false;w.lock();release.signal();check(!(await pending).ok&&observed===10&&verified===0&&!w.isUnlocked(),'late recovery admitted');
 }else throw Error('unknown recovery');
 }finally{SubtleCrypto.prototype.decrypt=decrypt;w.lock();await t.retireConnection()}
 check(same(before,await raw()),'STAGING changed after revocation');const fresh=new IndexedDbVaultStore(indexedDB,true),z=own(fresh);authorized=true;try{await z.recoverStaging(password,verify,authorize);check(verified===1&&z.isUnlocked(),'authorized recovery failed');const after=await raw();check(after.metadata.state==='ACTIVE'&&same(after.records,before.records),'recovery rewrote records');check(same(await z.get('appData'),snap.appData),'recovery content differs');}finally{z.lock();await fresh.retireConnection()}
 return {name,pass:true,observed,recoveryVerified:true,coldConnectionReopen:true,physicalImageVerified:true};
}
async function reserveAbort(name){
 const initial=seedLegacy();const store=new IndexedDbVaultStore(),v=own(store);let observed=0;const add=IDBObjectStore.prototype.add;
 try{IDBObjectStore.prototype.add=function(...a){const r=add.apply(this,a);if(this.name==='metadata'&&a[0]?.state==='STAGING'){const tx=this.transaction;r.addEventListener('success',()=>{observed++;tx.abort()},{once:true})}return r};check(!(await outcome(migrateLegacyToVault(localStorage,v,password,()=>{}))).ok&&observed===1,'reservation abort not propagated');const before=await raw();check(before.metadata===null&&before.records.length===0&&same(legacyValues(),initial),'abort did not preserve source/empty store');}finally{IDBObjectStore.prototype.add=add;v.lock();await store.retireConnection()}
 const fresh=new IndexedDbVaultStore(indexedDB,true),z=own(fresh);try{await migrateLegacyToVault(localStorage,z,password,()=>{});check(legacyValues().every(x=>x===null)&&same(await z.get('appData'),JSON.parse(initial[0])),'authorized migration retry failed');check((await raw()).metadata.state==='ACTIVE','not active')}finally{z.lock();await fresh.retireConnection()}
 return {name,pass:true,observed,legacySourcePreserved:true,verifiedRetry:true};
}
async function concurrentRead(name){
 const base=await seed1(), s=new IndexedDbVaultStore(indexedDB,true),t=new IndexedDbVaultStore(indexedDB,true),v=own(s),w=own(t);const entered=barrier(),release=barrier();let observed=0;const decrypt=SubtleCrypto.prototype.decrypt;
 try{await Promise.all([v.unlock(password),w.unlock(password)]);SubtleCrypto.prototype.decrypt=async function(...a){const p=decrypt.apply(this,a);if(!a[0]?.additionalData)return p;if(++observed!==1)return p;entered.signal();const data=await p;await release.promise;return data};const pending=outcome(v.get('appData'));await entered.promise;v.lock();const other=await w.get('appData');check(same(other,base.snap.appData)&&w.isUnlocked(),'second valid session affected');release.signal();check(!(await pending).ok&&!v.isUnlocked()&&observed===2,'revoked first session delivered');}finally{SubtleCrypto.prototype.decrypt=decrypt;release.signal();v.lock();w.lock();await s.retireConnection();await t.retireConnection()}
 check(same(await raw(),base.physical),'read changed image');return {name,pass:true,observed,physicalImageVerified:true};
}
async function reserveCommitted(name){
 const s=new IndexedDbVaultStore(),v=own(s);await v.createStaging(password);await v.put('meta',{changes:51,lastBackup:null});const before=await raw();v.lock();await s.retireConnection();const t=new IndexedDbVaultStore(indexedDB,true),w=own(t);try{const second=await outcome(w.createStaging('synthetic-other-owner'));check(!second.ok&&!w.isUnlocked(),'second reservation accepted');check(same(await raw(),before),'reservation changed');check(!(await outcome(w.discardStaging())).ok,'non-owner discard succeeded');check(same(await raw(),before),'non-owner discard changed image');await w.discardIncompleteStaging(password,()=>{});const after=await raw();check(after.metadata===null&&after.records.length===0,'authenticated restart failed');}finally{w.lock();await t.retireConnection()}return {name,pass:true,reservationPreserved:true,nonOwnerRefused:true,authorizedRestart:true};
}
async function concurrentLegacyCleanup(name){
 const initial=seedLegacy(),s=new IndexedDbVaultStore(),v=own(s);let current=true;const original=s.activateReservedMetadata.bind(s);s.activateReservedMetadata=async (...args)=>{await original(...args);current=false};try{check(!(await outcome(migrateLegacyToVault(localStorage,v,password,()=>{if(!current)throw Error('synthetic revoke')}))).ok,'migration not interrupted');check(same(initial,legacyValues())&&(await raw()).metadata.state==='ACTIVE','source not retained')}finally{v.lock();await s.retireConnection()}
 const a=new IndexedDbVaultStore(indexedDB,true),b=new IndexedDbVaultStore(indexedDB,true),x=own(a),y=own(b),entered=barrier(),release=barrier();const decrypt=SubtleCrypto.prototype.decrypt;let observed=0;const before=await raw();try{await Promise.all([x.unlock(password),y.unlock(password)]);SubtleCrypto.prototype.decrypt=async function(...args){const p=decrypt.apply(this,args);if(!args[0]?.additionalData)return p;if(++observed!==1)return p;entered.signal();const result=await p;await release.promise;return result};const pending=outcome(cleanupVerifiedLegacyAfterActivation(localStorage,x,()=>{}));await entered.promise;const removed=await cleanupVerifiedLegacyAfterActivation(localStorage,y,()=>{});check(removed.length===3&&legacyValues().every(v=>v===null),'second cleanup failed');release.signal();const r=await pending;check(!r.ok,'stale source cleanup accepted');check(same(await raw(),before),'cleanup changed ACTIVE image');check(same(await y.get('appData'),JSON.parse(initial[0])),'source content not preserved');}finally{SubtleCrypto.prototype.decrypt=decrypt;release.signal();x.lock();y.lock();await a.retireConnection();await b.retireConnection()}return {name,pass:true,observed,staleCleanupRefused:true,physicalImageVerified:true};
}

export const runObs51=n=>n==='legacy-partial-cleanup-retry'?legacyCleanup(n):n==='full-recovery-revoke-decrypt'?fullRecovery(n):n==='legacy-reservation-transaction-abort'?reserveAbort(n):n==='two-reader-sessions-revocation'?concurrentRead(n):n==='reservation-reopen-nonowner'?reserveCommitted(n):n==='legacy-concurrent-cleanup'?concurrentLegacyCleanup(n):mutations(n);
export const obs51Names=["locked-single", "locked-batch", "locked-delete", "single-revoke-encrypt", "batch-revoke-encrypt", "single-abort", "batch-abort", "delete-abort", "delete-revoke-admission", "single-commit-revoke", "batch-commit-revoke", "delete-commit-revoke", "delete-stale-generation", "batch-stale-generation", "legacy-partial-cleanup-retry", "full-recovery-revoke-decrypt", "legacy-reservation-transaction-abort", "two-reader-sessions-revocation", "reservation-reopen-nonowner", "legacy-concurrent-cleanup"];

// OBS-52: exact migration grant and protected owner boundaries.
async function concurrentBoundaries(name){
 const base=await seed1(), first=barrier(), second=barrier(), release=barrier();
 let aCount=0,bCount=0;
 const make=(entered, count)=>createLocalMigrationSessionBoundary({queue:createDurableMutationCoordinator(),isCurrent:()=>true,readLocalCopy:async()=>base.copy,confirm:async()=>{count();entered.signal();await release.promise;return true},retireDb1:async()=>{}});
 const a=make(first,()=>aCount++),b=make(second,()=>bCount++);
 const pa=a.run(password,copyPassword),pb=b.run(password,copyPassword);
 try{await Promise.all([first.promise,second.promise]);check(aCount===1&&bCount===1,'two distinct authenticated grants not reached');release.signal();const results=await Promise.all([pa,pb]);check(results.filter(x=>x==='migrated-reopen-required').length===1&&results.filter(x=>x==='inspect-reopen-required').length===1,'unexpected terminal decisions '+results);check(await a.run(password,copyPassword)==='not-started'&&await b.run(password,copyPassword)==='not-started','consumed boundary reopened');}finally{release.signal();a.revoke();b.revoke()}
 check(await version()===2,'version 2 not established');const after=await captureDb2(indexedDB);check(same(after.metadata,base.physical.metadata)&&same(after.records,base.physical.records),'migration changed ciphertext');await reopen2(after,{appData:base.snap.appData});return {name,pass:true,twoConfirmedGrants:true,singleUpgrade:true,physicalImageVerified:true};
}
async function staleGrantPassword(name){
 const base=await seed1(),m=createAuthorizedVaultMigration(),g=await m.prepare(password,base.copy,copyPassword),s=new IndexedDbVaultStore(indexedDB,true),v=own(s),newPassword='synthetic-obs52-new';
 let replaced;
 try{await v.unlock(password);await v.changePassword(password,newPassword);replaced=await raw();check(same(replaced.records,base.physical.records)&&!same(replaced.metadata,base.physical.metadata),'rotation not observed');}finally{v.lock();await s.retireConnection()}
 check(!(await outcome(m.migrate(g,true))).ok,'stale grant accepted');check(await version()===1&&same(await raw(),replaced),'stale grant rewrote archive');check(!(await outcome(m.migrate(g,true))).ok,'grant replay accepted');
 const fresh=new IndexedDbVaultStore(indexedDB,true),w=own(fresh);try{check(!(await outcome(w.unlock(password))).ok,'old password accepted');await w.unlock(newPassword);check(same(await w.get('appData'),base.snap.appData),'content changed');}finally{w.lock();await fresh.retireConnection()}
 const next=createAuthorizedVaultMigration();const grant=await next.prepare(newPassword,base.copy,copyPassword);await next.migrate(grant,true);check(await version()===2,'new authenticated grant not accepted');const after=await captureDb2(indexedDB);check(same(after.metadata,replaced.metadata)&&same(after.records,replaced.records),'new grant changed ciphertext');const db2=new ExistingSessionVaultStore(2),z=own(db2);try{await z.unlock(newPassword);await db2.verifyAuthenticatedRecords(newPassword);check(same(await z.get('appData'),base.snap.appData),'DB2 content changed')}finally{z.lock();await db2.retireConnection()}
 return {name,pass:true,staleGrantRefused:true,newGrantAccepted:true,physicalImageVerified:true};
}
async function legacyPasswordFence(name){
 const initial=seedLegacy(),s=new IndexedDbVaultStore(),v=own(s),entered=barrier(),release=barrier();const original=s.claimInitialMetadata.bind(s);let observed=0;
 s.claimInitialMetadata=async m=>{await original(m);entered.signal();await release.promise};const pending=outcome(migrateLegacyToVault(localStorage,v,password,()=>{}));await entered.promise;
 const t=new IndexedDbVaultStore(indexedDB,true),w=own(t);try{const before=await raw();check(before.metadata?.state==='STAGING','staging not reached');check(!(await outcome(w.changePassword(password,'synthetic-other'))).ok,'password mutation of STAGING admitted');observed++;check(same(before,await raw())&&same(initial,legacyValues()),'password attempt changed staging/source');}finally{release.signal();w.lock();await t.retireConnection()}
 try{check((await pending).ok,'owner migration refused');check(legacyValues().every(x=>x===null),'legacy cleanup incomplete');}finally{v.lock();await s.retireConnection()}
 const after=await raw(),f=new IndexedDbVaultStore(indexedDB,true),z=own(f);try{await z.unlock(password);check(same(await z.get('appData'),JSON.parse(initial[0])),'source not preserved');check(same(after,await raw()),'reopen changed inventory');}finally{z.lock();await f.retireConnection()}
 return {name,pass:true,observed,passwordChangeRefusedInStaging:true,physicalImageVerified:true};
}
async function legacyFirstWriteRevoked(name){
 const initial=seedLegacy(),s=new IndexedDbVaultStore(),v=own(s);let authorized=true,writes=0;const create=v.createStaging.bind(v),put=v.put.bind(v);const auth=()=>{if(!authorized)throw Error('synthetic revoked')};
 v.createStaging=async(...args)=>{await create(...args);authorized=false};v.put=async(...args)=>{writes++;return put(...args)};
 try{check(!(await outcome(migrateLegacyToVault(localStorage,v,password,auth))).ok,'revoked first admission accepted');check(writes===0,'write attempted before authority');const empty=await raw();check(empty.metadata===null&&empty.records.length===0&&same(initial,legacyValues()),'revocation changed source or left unexpected staging')}finally{v.lock();await s.retireConnection()}
 authorized=true;const fresh=new IndexedDbVaultStore(indexedDB,true),w=own(fresh);try{await migrateLegacyToVault(localStorage,w,password,auth);check(same(await w.get('appData'),JSON.parse(initial[0]))&&legacyValues().every(x=>x===null),'retry did not preserve source content')}finally{w.lock();await fresh.retireConnection()}
 return {name,pass:true,firstWriteRefused:true,sourcePreserved:true};
}
async function legacyForeignOwner(name){
 const initial=seedLegacy(),s=new IndexedDbVaultStore(),v=own(s),entered=barrier(),release=barrier();const put=s.putRecords.bind(s);let first=true;
 s.putRecords=async(...args)=>{if(first){first=false;entered.signal();await release.promise}return put(...args)};
 const pending=outcome(migrateLegacyToVault(localStorage,v,password,()=>{}));await entered.promise;
 const t=new IndexedDbVaultStore(indexedDB,true),w=own(t);try{const before=await raw();check(before.metadata?.state==='STAGING'&&before.records.length===0,'owned staging not observed');check(!(await outcome(w.unlock(password))).ok,'foreign staging unlock accepted');check(!(await outcome(w.put('appData',{synthetic:true}))).ok,'foreign write accepted');check(!(await outcome(w.activate())).ok,'foreign activation accepted');check(!(await outcome(w.discardStaging())).ok,'foreign discard accepted');check(same(before,await raw())&&same(initial,legacyValues()),'foreign operation changed owner or source');}finally{release.signal();w.lock();await t.retireConnection()}
 try{check((await pending).ok,'authorized migration refused');check(same(await v.get('appData'),JSON.parse(initial[0]))&&legacyValues().every(x=>x===null),'authorized migration result incorrect')}finally{v.lock();await s.retireConnection()}
 const after=await raw(),f=new IndexedDbVaultStore(indexedDB,true),z=own(f);try{await z.unlock(password);check(same(after,await raw())&&same(await z.get('appData'),JSON.parse(initial[0])),'reopen mismatch')}finally{z.lock();await f.retireConnection()}
 return {name,pass:true,foreignWriteActivationDiscardRefused:true,physicalImageVerified:true};
}
async function legacyRevokedDuringDiscard(name){
 const initial=seedLegacy(),s=new IndexedDbVaultStore(),v=own(s);let authorized=true,observed=0,writes=0;const auth=()=>{if(!authorized)throw Error('synthetic revoked')};const put=s.putRecords.bind(s),del=IDBObjectStore.prototype.delete;
 s.putRecords=async(...args)=>{if(++writes===2)throw Error('synthetic write failure');return put(...args)};
 IDBObjectStore.prototype.delete=function(...args){const req=del.apply(this,args);if(this.name==='metadata'&&args[0]==='current'){req.addEventListener('success',()=>{observed++;authorized=false},{once:true})}return req};
 try{check(!(await outcome(migrateLegacyToVault(localStorage,v,password,auth))).ok,'failing migration unexpectedly succeeded');check(observed===1&&!authorized,'revocation in discard not observed');const empty=await raw();check(empty.metadata===null&&empty.records.length===0&&same(initial,legacyValues()),'owned cleanup did not preserve source')}finally{IDBObjectStore.prototype.delete=del;v.lock();await s.retireConnection()}
 authorized=true;const fresh=new IndexedDbVaultStore(indexedDB,true),w=own(fresh);try{await migrateLegacyToVault(localStorage,w,password,auth);check(same(await w.get('appData'),JSON.parse(initial[0]))&&legacyValues().every(x=>x===null),'fresh authorized retry failed')}finally{w.lock();await fresh.retireConnection()}
 return {name,pass:true,observed,ownedCleanupAfterRevocation:true,sourcePreserved:true};
}
const obs52Cases=new Map([
 ['migration-two-supervised-owners',concurrentBoundaries],['migration-stale-grant-password-rotation',staleGrantPassword],['legacy-staging-password-fence',legacyPasswordFence],['legacy-first-write-revoked',legacyFirstWriteRevoked],['legacy-foreign-owner',legacyForeignOwner],['legacy-revoked-during-discard',legacyRevokedDuringDiscard]
]);
export const obs52Names=[...obs52Cases.keys()];
export const runObs52=n=>obs52Cases.has(n)?obs52Cases.get(n)(n):Promise.reject(Error('unknown OBS-52 scenario'));
