#!/usr/bin/env python3
"""Fail-closed gate for the actual Android packaging Lint graphs and OSV scan."""
import argparse
import datetime as dt
import hashlib
import json
import re
import subprocess
import zipfile
from pathlib import Path
from importlib import import_module
from urllib.parse import quote

contract = import_module('build-contract')
ROOT = Path(__file__).resolve().parent
SCANNER_SHA = 'fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8'
SCANNER_VERSION = '2.7.1'
LINT = 'com.android.tools.lint:lint-gradle:31.13.2'
REF = ROOT / 'lint-graph-reference.json'
need = contract.require


def canonical_graph(data):
    root, components, edges = data['root'], data['components'], data['edges']
    need(isinstance(components, list) and len(components) == len(set(components)) and root in components, 'Missing or duplicate graph nodes')
    nodes = set(components)
    need(all(set(e) == {'from', 'requested', 'selected', 'failure'} and e['failure'] is None and e['from'] in nodes and e['selected'] in nodes and isinstance(e['requested'], str) for e in edges), 'Unresolved or invalid Lint edge')
    reached = {root}
    while True:
        expanded = reached | {e['selected'] for e in edges if e['from'] in reached}
        if expanded == reached:
            break
        reached = expanded
    need(reached == nodes, 'Disconnected Lint graph')
    return {'root': root, 'components': sorted(nodes), 'edges': sorted(edges, key=lambda e: json.dumps(e, sort_keys=True))}


def capture(directory, mode, source):
    need(re.fullmatch(r'[a-f0-9]{40}', source), 'Invalid source SHA')
    expected = contract.read_json(REF)['graphs'][mode]
    need(directory.is_dir(), 'Missing Lint observations')
    files = sorted(directory.iterdir())
    need(files and all(p.is_file() and not p.is_symlink() and re.fullmatch(r'observed-\d{6}\.json', p.name) for p in files), 'Missing or unexpected observation files')
    graphs, packages = {}, set()
    observations = []
    for file in files:
        data = contract.read_json(file)
        need(data['source_sha'] == source, 'Observation source mismatch')
        configuration = data['configuration']
        graph = canonical_graph(data)
        digest = hashlib.sha256(json.dumps(graph, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        need(expected.get(configuration) == digest, 'Unexpected graph or drift: '+configuration)
        need(configuration not in graphs, 'Duplicate observation: '+configuration)
        graphs[configuration] = digest
        observations.append({'file': file.name, 'configuration': configuration, 'sha256': contract.digest(file)})
        if LINT in graph['components']:
            packages.update(set(graph['components']) - {graph['root']})
    need(graphs == expected, 'Incomplete observed configuration set')
    need(len(packages) == 69, 'Unexpected complete Lint package set')
    components = []
    for coordinate in sorted(packages):
        g,a,v = coordinate.split(':')
        need(all(re.fullmatch(r'[A-Za-z0-9_.+\-]+', x) for x in (g,a,v)), 'Unsupported Maven coordinate')
        components.append({'type':'library','group':g,'name':a,'version':v,'purl':f'pkg:maven/{quote(g,safe="")}/{quote(a,safe="")}@{quote(v,safe="")}'})
    return observations, {'bomFormat':'CycloneDX','specVersion':'1.5','version':1,'components':components}


def osv_timestamp(value):
    # OSV's RFC3339 timestamps include up to nine fractional digits. Parse
    # explicitly rather than relying on fromisoformat's Python-version-specific
    # fraction handling. Preserve the final three digits for freshness ordering.
    need(isinstance(value, str), 'Invalid OSV modified timestamp')
    match = re.fullmatch(r'([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,9}))?(Z|[+-][0-9]{2}:[0-9]{2})', value)
    need(match is not None, 'Invalid OSV modified timestamp')
    year, month, day, hour, minute, second = map(int, match.groups()[:6])
    fraction = (match[7] or '').ljust(9, '0')
    zone = match[8]
    offset = dt.timedelta(0)
    if zone != 'Z':
        hours, minutes = int(zone[1:3]), int(zone[4:6])
        need(hours < 24 and minutes < 60, 'Invalid OSV timestamp offset')
        offset = dt.timedelta(hours=hours, minutes=minutes)
        if zone[0] == '-':
            offset = -offset
    instant = dt.datetime(year, month, day, hour, minute, second,
                          int(fraction[:6]), dt.timezone(offset)).astimezone(dt.timezone.utc)
    return instant, int(fraction[6:])


def osv_isoformat(timestamp):
    instant, nanos = timestamp
    if not nanos:
        return instant.isoformat()
    return instant.isoformat(timespec='microseconds').removesuffix('+00:00') + f'{nanos:03d}+00:00'


def database_info(db, now=None):
    # The source is the official OSV Maven snapshot, not an independent authority.
    # Fail closed on empty, corrupt, truncated or stale snapshots.
    with zipfile.ZipFile(db) as z:
        names=z.namelist()
        need(len(names)==len(set(names)) and len(names)>=7275 and z.testzip() is None, 'Incomplete or corrupt OSV Maven database')
        dates=[]
        for name in names:
            if name.endswith('.json'):
                row=json.loads(z.read(name))
                modified=row['modified']
                dates.append(osv_timestamp(modified))
        need(len(dates)>=7275, 'Insufficient OSV Maven records')
        latest=max(dates)
    now=now or dt.datetime.now(dt.timezone.utc)
    need(now.tzinfo is not None and now.utcoffset() is not None, 'Invalid OSV freshness reference time')
    need((now-dt.timedelta(days=7), 0)<=latest<=(now+dt.timedelta(days=1), 0), 'OSV Maven database stale or future-dated')
    return {'sha256':contract.digest(db),'records':len(dates),'newest_modified':osv_isoformat(latest),'source':'https://osv-vulnerabilities.storage.googleapis.com/Maven/all.zip'}


def scan(scanner, cache, bom, output):
    need(contract.digest(scanner)==SCANNER_SHA, 'Unapproved OSV scanner binary')
    db=cache/'osv-scalibr/Maven/all.zip'
    info=database_info(db)
    import os
    env={**os.environ,'OSV_SCALIBR_LOCAL_DB_CACHE_DIRECTORY':str(cache.resolve())}
    version=subprocess.check_output([str(scanner.resolve()),'--version'],text=True,env=env)
    need(re.search(r'(?<!\d)2\.7\.1(?!\d)',version), 'Unexpected scanner version')
    result=subprocess.run([str(scanner.resolve()),'scan','source','--offline','--offline-vulnerabilities','--format','json','--lockfile',str(bom.resolve())],capture_output=True,text=True,env=env,timeout=180)
    (output/'osv.json').write_text(result.stdout)
    (output/'osv.stderr').write_text(result.stderr)
    (output/'osv.exit').write_text(str(result.returncode)+'\n')
    need(result.returncode==0, 'OSV scan failed or reported findings')
    need(re.search(r'found 69 packages\b',result.stderr) and 'Loaded Maven local db from '+str(db.resolve()) in result.stderr, 'OSV did not attest package count and Maven database load')
    report=contract.read_json(output/'osv.json')
    need(report.get('results')==[], 'OSV findings or invalid report')
    return {'scanner_sha256':SCANNER_SHA,'scanner_version':SCANNER_VERSION,'database':info,'exit_code':0,'result_sha256':contract.digest(output/'osv.json'),'packages':69,'findings':0}


def main():
    p=argparse.ArgumentParser()
    for name in ('observations','apk','scanner','cache','output'):
        p.add_argument('--'+name,required=True,type=Path)
    p.add_argument('--mode',choices=('debug','release'),required=True)
    p.add_argument('--source',required=True)
    a=p.parse_args()
    a.output.mkdir(exist_ok=False)
    observations,bom=capture(a.observations,a.mode,a.source)
    need(a.apk.is_file() and a.apk.stat().st_size>0, 'Missing APK')
    with zipfile.ZipFile(a.apk) as z:
        need(z.testzip() is None,'Invalid APK CRC')
        need(any(a.source.encode() in z.read(n) for n in z.namelist() if n.startswith('assets/public/assets/') and n.endswith('.js')), 'APK source stamp mismatch')
    bom_path=a.output/'lint.cdx.json'
    bom_path.write_text(json.dumps(bom,indent=2,sort_keys=True)+'\n')
    outcome=scan(a.scanner,a.cache,bom_path,a.output)
    receipt={'schema':1,'mode':a.mode,'source_sha':a.source,'apk_sha256':contract.digest(a.apk),'reference_sha256':contract.digest(REF),'metadata_sha256':contract.digest(ROOT/'verification-metadata.xml'),'policy_sha256':contract.digest(ROOT/'lint-security.init.gradle'),'observer_sha256':contract.digest(ROOT/'lint-inventory.init.gradle'),'observations':observations,'bom_sha256':contract.digest(bom_path),'sca':outcome,'status':'PASS'}
    (a.output/'receipt.json').write_text(json.dumps(receipt,indent=2,sort_keys=True)+'\n')
    print('Lint inventory and SCA PASS',a.mode,len(observations),'configurations',outcome['packages'],'packages')

if __name__=='__main__':
    main()
