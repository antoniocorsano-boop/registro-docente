import copy
import json
import tempfile
import unittest
from unittest.mock import patch
from importlib import import_module
from pathlib import Path

v=import_module('verify-lint-inventory')
SHA='3f809102b660aa4e7f1d7084fbe205e395105dbf'
FIX=v.contract.read_json(v.ROOT/'lint-graph-fixture.json')


def observations(mode):
    rows=copy.deepcopy(FIX['small'][mode])
    for config,root in FIX['full_config'][mode]:
        data=copy.deepcopy(FIX['full']); old=data['root']; data['root']=root; data['configuration']=config
        data['components']=[root if x==old else x for x in data['components']]
        for e in data['edges']:
            for k in ('from','selected'):
                if e[k]==old: e[k]=root
        rows.append(data)
    return [{**x,'source_sha':SHA} for x in rows]


class LintInventory(unittest.TestCase):
    def run_graph(self,mode,mutator=lambda x:None):
        rows=observations(mode); mutator(rows)
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)
            for i,row in enumerate(rows):
                (p/f'observed-{i+1:06}.json').write_text(json.dumps(row))
            return v.capture(p,mode,SHA)

    def test_debug(self):
        a,b=self.run_graph('debug');self.assertEqual((len(a),len(b['components'])),(7,69))

    def test_release(self):
        a,b=self.run_graph('release');self.assertEqual((len(a),len(b['components'])),(14,69))

    def test_missing(self):
        with self.assertRaises(ValueError):self.run_graph('release',lambda x:x.pop())

    def test_duplicate(self):
        with self.assertRaises(ValueError):self.run_graph('release',lambda x:x.append(x[-1]))

    def test_source_mismatch(self):
        with self.assertRaises(ValueError):self.run_graph('release',lambda x:x[0].update(source_sha='0'*40))

    def test_unresolved(self):
        with self.assertRaises(ValueError):self.run_graph('release',lambda x:x[-1]['edges'][0].update(failure='unresolved',selected=None))

    def test_drift_edge(self):
        with self.assertRaises(ValueError):self.run_graph('release',lambda x:x[-1]['edges'][0].update(requested='different'))

    def test_drift_version(self):
        def mutate(x):
            d=x[-1];a='com.google.guava:guava:33.7.2-jre';b='com.google.guava:guava:33.3.1-jre'
            d['components']=[b if c==a else c for c in d['components']]
            for e in d['edges']:
                for k in ('from','selected'):
                    if e[k]==a:e[k]=b
        with self.assertRaises(ValueError):self.run_graph('release',mutate)

    def test_unexpected_configuration(self):
        with self.assertRaises(ValueError):self.run_graph('debug',lambda x:x[0].update(configuration=':app:unexpected'))

    def test_order_independent(self):
        def mutate(x):
            x.reverse()
            for d in x:d['edges'].reverse();d['components'].reverse()
        self.assertEqual(self.run_graph('release',mutate)[1],self.run_graph('release')[1])

    def test_missing_database(self):
        with self.assertRaises(FileNotFoundError):v.database_info(Path('/nonexistent/rd-sca31.zip'))

    def test_corrupt_database(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)/'db.zip';p.write_bytes(b'bad')
            with self.assertRaises(Exception):v.database_info(p)

    def test_scanner_nonzero_and_empty_report(self):
        # Simulated scanner result tests: actual binary is independently run in local qualification.
        import subprocess
        with tempfile.TemporaryDirectory() as td:
            out=Path(td); scanner=out/'scanner'; scanner.write_text('fixture')
            bom=out/'bom.json'; bom.write_text('{}')
            with patch.object(v.contract,'digest',return_value=v.SCANNER_SHA), patch.object(v,'database_info',return_value={}), patch.object(v.subprocess,'check_output',return_value='osv-scanner 2.7.1'), patch.object(v.subprocess,'run',return_value=subprocess.CompletedProcess([],1,'{"results":[]}','')):
                with self.assertRaisesRegex(ValueError,'scan failed'):v.scan(scanner,out,bom,out)
                self.assertEqual((out/'osv.exit').read_text(),'1\n')

    def test_scanner_skipped_db(self):
        import subprocess
        with tempfile.TemporaryDirectory() as td:
            out=Path(td); scanner=out/'scanner'; scanner.write_text('fixture')
            bom=out/'bom.json'; bom.write_text('{}')
            with patch.object(v.contract,'digest',return_value=v.SCANNER_SHA), patch.object(v,'database_info',return_value={}), patch.object(v.subprocess,'check_output',return_value='osv-scanner 2.7.1'), patch.object(v.subprocess,'run',return_value=subprocess.CompletedProcess([],0,'{"results":[]}','found 69 packages')):
                with self.assertRaisesRegex(ValueError,'database load'):v.scan(scanner,out,bom,out)

    def test_scanner_wrong_binary(self):
        with tempfile.TemporaryDirectory() as td:
            out=Path(td); scanner=out/'scanner'; scanner.write_text('fixture')
            with self.assertRaisesRegex(ValueError,'Unapproved'):v.scan(scanner,out,out/'bom.json',out)

if __name__=='__main__':unittest.main(verbosity=2)
