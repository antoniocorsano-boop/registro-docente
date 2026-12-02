import tempfile,unittest,zipfile,hashlib,copy,json
from pathlib import Path
from unittest.mock import patch
import verify_originals as v
class TestArchive(unittest.TestCase):
 def check(self,entries,expected_error=None,manifest=None,wrong_hash=False):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d)/'a.zip'
   with zipfile.ZipFile(p,'w') as z:
    for name,b in entries:z.writestr(name,b)
    z.writestr('SHA256SUMS',manifest if manifest is not None else ''.join(v.sha(b)+'  '+name+'\n' for name,b in entries))
   digest=v.sha(p.read_bytes()) if not wrong_hash else '0'*64
   if expected_error:
    with self.assertRaisesRegex(ValueError,expected_error):v.archive(p,digest)
   else:self.assertEqual(v.archive(p,digest),dict(entries))
 def test_valid(self):self.check([('x',b'one')])
 def test_outer_digest(self):self.check([('x',b'one')],'archive hash',wrong_hash=True)
 def test_inner_digest(self):self.check([('x',b'one')],'inner manifest',manifest='0'*64+'  x\n')
 def test_extra_member(self):self.check([('x',b'one'),('y',b'two')],'inventory',manifest=v.sha(b'one')+'  x\n')
 def test_traversal(self):self.check([('../x',b'one')],'unsafe member')
 def test_absolute(self):self.check([('/x',b'one')],'unsafe member')
 def test_duplicate_manifest(self):self.check([('x',b'one')],'bad manifest',manifest=(v.sha(b'one')+'  x\n')*2)
 def test_admission_not_allowed(self):
  with tempfile.TemporaryDirectory() as d:
   root=Path(d);rows=json.loads((v.ROOT/'pin-proposal.json').read_text());rows[0]['admitted']=True
   (root/'pin-proposal.json').write_text(json.dumps(rows));(root/'local-signature-and-cache-evidence.json').write_bytes((v.ROOT/'local-signature-and-cache-evidence.json').read_bytes())
   with patch.object(v,'ROOT',root):
    with self.assertRaisesRegex(ValueError,'unexpected admission'):v.verify(root)
if __name__=='__main__':unittest.main(verbosity=2)
