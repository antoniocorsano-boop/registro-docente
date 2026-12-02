#!/usr/bin/env python3
"""Read-only integrity/structure audit. No dependency execution or trust grant."""
import argparse, copy, hashlib, json, pathlib, xml.etree.ElementTree as ET, zipfile
from collections import Counter
NS='https://schema.gradle.org/dependency-verification'
Q=lambda t:f'{{{NS}}}{t}'
def fail_if(test,msg):
    if test: raise ValueError(msg)
def tree(e):
    return (e.tag,tuple(sorted(e.attrib.items())),(e.text or '').strip(),tuple(tree(x) for x in e))
def index(root):
    fail_if(root.tag!=Q('verification-metadata'),'root')
    fail_if([x.tag for x in root]!=[Q('configuration'),Q('components')],'unexpected top-level structure')
    comps=root.find(Q('components')); fail_if(bool(comps.attrib),'components attributes')
    groups={}; artifacts={}
    for c in comps:
        fail_if(c.tag!=Q('component') or set(c.attrib)!=set(('group','name','version')),'component structure')
        k=tuple(c.get(i) for i in ('group','name','version'))
        fail_if(k in groups or not all(k),'duplicate/invalid component');groups[k]=c
        for a in c:
            fail_if(a.tag!=Q('artifact') or set(a.attrib)!=set(('name',)) or not a.get('name'),'artifact structure')
            ka=k+(a.get('name'),)
            fail_if(ka in artifacts,'duplicate artifact'); artifacts[ka]=a
    return groups,artifacts
def audit(original,proposal,ledger,prior,expected,raw_original):
    fail_if(hashlib.sha256(raw_original).hexdigest()!='6104e465b53779b06e9265fedf8f5baa5d01eb69ab23bbe71c72a5547b4b2038','original SHA256')
    fail_if(hashlib.sha1(b'blob '+str(len(raw_original)).encode()+b'\0'+raw_original).hexdigest()!='171aff841a11b8307f5ef1ccdece58a47615cda4','original Git blob')
    og,oa=index(original);pg,pa=index(proposal)
    fail_if(original.attrib!=proposal.attrib or tree(original.find(Q('configuration')))!=tree(proposal.find(Q('configuration'))),'configuration or root changed')
    fail_if(len(oa)!=681 or len(pa)!=813 or not og.keys()<=pg.keys() or not oa.keys()<=pa.keys(),'original inventory/count')
    fail_if(any(tree(pa[k])!=tree(v) for k,v in oa.items()),'original artifact changed')
    def key(r):return tuple(r['coordinate'].split(':'))+(r['artifact'],)
    for rows in (ledger,prior,expected):
        fail_if(len({key(r) for r in rows})!=len(rows),'duplicate ledger key')
    d={key(r):r for r in ledger};p={key(r):r for r in prior};e={key(r):r for r in expected}
    fail_if(len(d)!=132 or d.keys()!=p.keys() or d.keys()!=pa.keys()-oa.keys(),'ledger/manifest coverage')
    fail_if(len(e)!=4 or {k for k,r in p.items() if not r['proposed']}!=e.keys(),'four residual coverage')
    fail_if(any(r.get('admitted') is not False or r.get('proposed') is not True for r in ledger),'unauthorized state')
    fail_if(any(r.get('admitted') is not False for r in prior+expected),'invalid previous trust state')
    fail_if(any(d[k]!=r for k,r in p.items() if k not in e),'prior ledger modified')
    for k,r in d.items():
        h=r['sha256'];a=pa[k]
        fail_if(len(h)!=64 or any(ch not in '0123456789abcdef' for ch in h),'invalid digest')
        fail_if(r['sha256']!=p[k]['sha256'],'ledger digest changed')
        fail_if(len(a)!=1 or a[0].tag!=Q('sha256') or a[0].get('value')!=h or set(a[0].attrib)!=set(('value','origin')) or len(a[0]) or (a[0].text or '').strip(),'non-exact pin or extra rule')
        if k in e:fail_if(e[k]['sha256']!=h,'residual mismatch')
    return {'original_artifacts':len(oa),'proposed_artifacts':len(pa),'new_exact_pins':len(d),'prior_unchanged':128,'residuals':len(e),'admitted':0,'configuration_unchanged':True,'git_blob':'171aff841a11b8307f5ef1ccdece58a47615cda4'}
def main():
    p=argparse.ArgumentParser();p.add_argument('checkpoint',type=pathlib.Path);p.add_argument('quarantine',type=pathlib.Path);a=p.parse_args()
    root=a.checkpoint
    raw=(root/'original-verification-metadata.xml').read_bytes(); o=ET.fromstring(raw);n=ET.parse(root/'PROPOSAL-ONLY-verification-metadata.xml').getroot()
    l,p,e=[json.loads((root/f).read_text()) for f in ('pin-proposal.json','previous-pin-proposal.json','expected.json')]
    result=audit(o,n,l,p,e,raw)
    with zipfile.ZipFile(a.quarantine) as z:
        names=z.namelist();fail_if(len(set(names))!=len(names),'duplicate quarantine ZIP entry')
        for r in e:
            g,art,v=r['coordinate'].split(':');path='/'.join([g.replace('.','/'),art,v,r['artifact']]);b=z.read(path)
            fail_if(len(b)!=r['size'] or hashlib.sha256(b).hexdigest()!=r['sha256'] or hashlib.sha1(b).hexdigest()!=r['sha1'],'residual local digest')
    result['residual_local_hash_and_size_pass']=4
    # Negative controls for the audit itself; no changes to files on disk.
    def reject(label,mut):
        nn,ll,pp,ee=copy.deepcopy((n,l,p,e));mut(nn,ll,pp,ee)
        try:audit(o,nn,ll,pp,ee,raw)
        except ValueError:return label
        raise AssertionError('not rejected: '+label)
    def first_new(nn):
        _,aa=index(nn);_,oo=index(o);return aa[next(iter(aa.keys()-oo.keys()))]
    def old(nn):
        _,aa=index(nn);_,oo=index(o);return aa[next(iter(oo))]
    def duplicate(nn,*_):
        c=next(iter(nn.find(Q('components'))));c.append(copy.deepcopy(c[0]))
    tests=[
        ('changed-original',lambda nn,*_:old(nn)[0].set('value','0'*64)),
        ('changed-configuration',lambda nn,*_:setattr(nn.find(Q('configuration')).find(Q('verify-metadata')),'text','false')),
        ('duplicate-artifact',duplicate),
        ('extra-pin',lambda nn,*_:first_new(nn).append(ET.Element(Q('sha256'),value='0'*64,origin='test'))),
        ('wrong-digest',lambda nn,*_:first_new(nn)[0].set('value','0'*64)),
        ('unauthorized-admission',lambda nn,ll,*_:ll[0].update(admitted=True)),
        ('duplicate-ledger',lambda nn,ll,*_:ll.append(copy.deepcopy(ll[0]))),
        ('changed-prior-basis',lambda nn,ll,*_:next(r for r in ll if r['coordinate'] not in {x['coordinate'] for x in e}).update(basis='test')),
    ]
    result['negative_tests_rejected']=[reject(k,f) for k,f in tests]
    print(json.dumps(result,indent=2))
if __name__=='__main__':main()
