#!/usr/bin/env python3
"""Read-only SCA reproduction. Never executes dependencies or modifies Gradle."""
import argparse, collections, hashlib, json, pathlib, re, subprocess, tempfile, zipfile, xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath
ROOT=Path(__file__).resolve().parent
ARCHIVES={
 'RD-SCA-04-MAVEN-DELTA-QUARANTINE.zip':'3ac9d9a8eee0483fb2415856e6fe74d3bd50a3f3e5fc1cf457dbd5c774fe1527',
 'metadata-keys-original.zip':'57c8fc29b1573d8a341342e4976d7601f055ea0de1b1289b1d0bcfa46fc8cd94',
 'transitive-15572977558.zip':'92508764ae795f83a415cede0bc7533df46160b310ad5970b0ca06754ccb1f45',
 'correction-15573871032.zip':'a45f5280dcb53212a4db556bd20ca79805c13cbe1a773098cfa23ad76dff48f8',
 'original-source-evidence.zip':'7e26a5c41ca2eeca04e9204c4277c957399103dbed6c112a63443196e13a650e'}
REF='aab38ccec173ed8c2caa4c980d7182cd9d0ccf1a5907f916a93ba0f74f9a851c'
NS={'v':'https://schema.gradle.org/dependency-verification'}
def sha(b):return hashlib.sha256(b).hexdigest()
def need(condition,message):
 if not condition:raise ValueError(message)
def archive(p,digest):
 need(p.stat().st_size<=100_000_000 and sha(p.read_bytes())==digest,'archive hash/size '+p.name)
 with zipfile.ZipFile(p) as z:
  items=z.infolist();names=[i.filename for i in items]
  need(len(names)==len(set(names)) and len(names)<=1000,'duplicate/excess archive members')
  need(all(not i.is_dir() and not PurePosixPath(i.filename).is_absolute() and '..' not in PurePosixPath(i.filename).parts and '\\' not in i.filename and i.file_size<=100_000_000 for i in items),'unsafe member')
  need(sum(i.file_size for i in items)<=150_000_000,'archive expands beyond bound')
  data={i.filename:z.read(i) for i in items}
 lines=data.pop('SHA256SUMS').decode().splitlines(); expected={}
 for line in lines:
  h,n=line.split('  ',1); need(re.fullmatch('[0-9a-f]{64}',h) and n not in expected,'bad manifest');expected[n]=h
 need(set(expected)==set(data),'manifest inventory mismatch')
 need(all(sha(b)==expected[n] for n,b in data.items()),'inner manifest mismatch')
 return data

def verify(archives,google_dir=None):
 rows=json.loads((ROOT/'pin-proposal.json').read_text());prev=json.loads((ROOT/'local-signature-and-cache-evidence.json').read_text())
 k=lambda r:(r['coordinate'],r['artifact']); old={k(r):r for r in prev}
 need(len(rows)==len(old)==132 and len({k(r) for r in rows})==132 and set(map(k,rows))==set(old),'ledger scope')
 need(all(r['admitted'] is False for r in rows),'unexpected admission')
 original={name:archive(archives/name,h) for name,h in ARCHIVES.items()}
 source=original['original-source-evidence.zip']; ref=source['androidx-verification-metadata.xml'];need(sha(ref)==REF,'AndroidX snapshot hash')
 trust=ET.fromstring(ref); google={k(r):r for r in json.loads(source['google-corroboration.json'])}
 def scope(fp,coordinate,filename):
  g,a,v=coordinate.split(':')
  for key in trust.findall('.//v:trusted-key',NS):
   if key.get('id','').upper()!=fp:continue
   for n in list(key) or [key]:
    if n.get('regex')=='true':continue
    if n.get('group') and all(not n.get(field) or n.get(field)==value for field,value in zip(('group','name','version','file'),(g,a,v,filename))):return True
  return False
 output={'admitted':False,'archives':[{ 'file':n,'sha256':ARCHIVES[n],'members_verified':len(d)} for n,d in original.items()], 'androidx_sha256':sha(ref),'google':[],'maven':[]}
 with tempfile.TemporaryDirectory(prefix='rd-sca14-') as td:
  d=Path(td); home=d/'gnupg';home.mkdir(mode=0o700)
  cmd=['gpg','--batch','--no-auto-key-retrieve','--homedir',str(home)]
  # Only public candidate keys, never use private or global trust stores.
  for name,entries in original.items():
   for path,b in entries.items():
    if (path.startswith('public-keys/candidate-') or path.startswith('ubuntu-')) and path.endswith('.asc'):
     p=d/'key.asc';p.write_bytes(b);q=subprocess.run(cmd+['--import',str(p)],capture_output=True,timeout=15);need(q.returncode==0,'public key import failure '+path)
  q=subprocess.run(cmd+['--with-colons','--list-keys'],capture_output=True,text=True,check=True,timeout=15)
  dates={};last=None
  for l in q.stdout.splitlines():
   f=l.split(':')
   if f[0] in ('pub','sub'):last=f
   elif f[0]=='fpr' and last:dates[f[9]]={'state':last[1],'created':int(last[5]),'expires':int(last[6] or 0)};last=None
  for r in rows:
   coordinate,filename=k(r);g,a,v=coordinate.split(':');rel=g.replace('.','/')+'/'+a+'/'+v+'/'+filename
   need(all(re.fullmatch(r'[A-Za-z0-9_.-]+',part) and part not in ('.','..') for part in (g,a,v,filename)),'unsafe coordinate')
   h=r['sha256'];o=old[k(r)]
   if o['repository']=='Google':
    x=google[k(r)];need(x['sha256']==h==x['sha256_published'] and x['sha1_published']==x['sha1'],'Google receipt mismatch')
    result={'coordinate':coordinate,'artifact':filename,'sha256':h,'receipt_consistent':True,'raw_bytes_rechecked':False,'url':x['url']}
    if google_dir:
     p=google_dir/rel; need(p.is_file() and sha(p.read_bytes())==h,'Google raw bytes mismatch '+rel);result['raw_bytes_rechecked']=True
    output['google'].append(result);continue
   pairs=[(name,p,data[p],data[p+'.asc']) for name,data in original.items() for p in (rel,'maven/'+rel,'maven/central/'+rel) if p in data and p+'.asc' in data]
   need(bool(pairs),'original missing '+rel);need(all(sha(b)==h for _,_,b,_ in pairs),'Maven original digest mismatch '+rel)
   name,path,b,sig=pairs[0];target=d/'artifact';signature=d/'artifact.asc';target.write_bytes(b);signature.write_bytes(sig)
   q=subprocess.run(cmd+['--status-fd','1','--verify',str(signature),str(target)],capture_output=True,text=True,timeout=15)
   status=[x.split() for x in q.stdout.splitlines() if x.startswith('[GNUPG:] ')]; valid=[x for x in status if x[1]=='VALIDSIG'];warnings=sorted({x[1] for x in status if x[1] in ('KEYEXPIRED','EXPKEYSIG','REVKEYSIG','BADSIG','ERRSIG','EXPSIG','NO_PUBKEY')})
   need(len(valid)==1 and q.returncode==0,'invalid signature '+rel);fpr=valid[0][2];primary=valid[0][-1];timestamp=int(valid[0][4]);kd=dates[fpr]
   need(fpr==o['signer'] and primary==o['primary'],'signer mismatch '+rel);need(scope(fpr,coordinate,filename) or scope(primary,coordinate,filename),'scope mismatch '+rel)
   need(kd['created']<=timestamp and (kd['expires']==0 or timestamp<kd['expires']),'declared time outside key period '+rel)
   need(not set(warnings)&{'REVKEYSIG','BADSIG','ERRSIG','EXPSIG','NO_PUBKEY'},'unacceptable signature status '+rel)
   output['maven'].append({'coordinate':coordinate,'artifact':filename,'sha256':h,'archive':name,'member':path,'signature_sha256':sha(sig),'signer_fingerprint':fpr,'primary_fingerprint':primary,'declared_signature_time':timestamp,'openpgp_hash_algorithm':int(valid[0][9]),'weak_hash_algorithm':int(valid[0][9]) not in (8,9,10,11,12,14),'key_state':kd,'warnings':warnings,'scope_match':True,'mathematical_signature_valid':True,'admitted':False})
 need(len(output['google'])==78 and len(output['maven'])==54,'unexpected group sizes')
 output['summary']={'google_receipts':78,'google_raw_bytes_rechecked':sum(x['raw_bytes_rechecked'] for x in output['google']),'maven_original_hash_and_signature':54,'maven_expired_warnings':sum(bool(x['warnings']) for x in output['maven']),'maven_weak_hash_algorithm':sum(x['weak_hash_algorithm'] for x in output['maven']),'maven_strong_without_expiry_warning':sum(not x['weak_hash_algorithm'] and not x['warnings'] for x in output['maven']),'admitted':0,'status':'HOLD','limits':['No independent trusted timestamp or global non-revocation assertion','AndroidX scope is third-party reference, not administrative trust','Google raw evidence requires original cache or a separately acquired directory','Not a Gradle or Android qualification']}
 return output
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--archives',type=Path,required=True);p.add_argument('--google-dir',type=Path);p.add_argument('--output',type=Path,required=True);a=p.parse_args();out=verify(a.archives,a.google_dir);a.output.write_text(json.dumps(out,indent=2)+'\n');print(json.dumps(out['summary'],indent=2))
