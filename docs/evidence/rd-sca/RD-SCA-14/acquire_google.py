#!/usr/bin/env python3
"""Reacquire Google Maven bytes without executing them. HTTPS only, exact ledger."""
import argparse, concurrent.futures, hashlib, json, ssl, tempfile, urllib.request
from pathlib import Path
from urllib.parse import urlparse
from verify_originals import archive, ARCHIVES, ROOT, need
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*a,**kw): return None

def acquire(archives,dest):
 source=archive(archives/'original-source-evidence.zip',ARCHIVES['original-source-evidence.zip']); rows=json.loads(source['google-corroboration.json']);ledger=json.loads((ROOT/'pin-proposal.json').read_text());pins={(r['coordinate'],r['artifact']):r['sha256'] for r in ledger}
 need(len(rows)==78 and len({(r['coordinate'],r['artifact']) for r in rows})==78,'unexpected Google inventory')
 need(not dest.exists(),'destination must be new')
 dest.mkdir(parents=True)
 def one(r):
  g,a,v=r['coordinate'].split(':');n=r['artifact'];rel=g.replace('.','/')+'/'+a+'/'+v+'/'+n
  import re
  need(all(re.fullmatch(r'[A-Za-z0-9_.-]+',part) and part not in ('.','..') for part in (g,a,v,n)),'unsafe coordinate')
  expected='https://dl.google.com/dl/android/maven2/'+rel;need(r['url']==expected,'source mismatch');h=pins[(r['coordinate'],n)];need(h==r['sha256'] and 0<r['size']<=100000000,'receipt mismatch')
  target=dest/rel;target.parent.mkdir(parents=True,exist_ok=True);hashobj=hashlib.sha256();count=0
  op=urllib.request.build_opener(NoRedirect(),urllib.request.HTTPSHandler(context=ssl.create_default_context()))
  with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as f:
   tmp=Path(f.name)
   try:
    with op.open(expected,timeout=20) as res:
     need(res.status==200,'HTTP status')
     while True:
      b=res.read(65536)
      if not b:break
      count+=len(b);need(count<=r['size'],'size exceeded');hashobj.update(b);f.write(b)
    need(count==r['size'] and hashobj.hexdigest()==h,'digest mismatch')
   except BaseException:tmp.unlink(missing_ok=True);raise
  tmp.rename(target);return {'coordinate':r['coordinate'],'artifact':n,'sha256':h,'bytes':count}
 with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:out=list(ex.map(one,rows))
 return {'verified':len(out),'total_bytes':sum(r['bytes'] for r in out),'admitted':False,'files':out}
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--archives',required=True,type=Path);p.add_argument('--destination',required=True,type=Path);p.add_argument('--output',required=True,type=Path);a=p.parse_args();a.output.write_text(json.dumps(acquire(a.archives,a.destination),indent=2)+'\n')
