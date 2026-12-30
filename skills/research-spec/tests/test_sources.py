"""Only temporary files. Verify provenance across the supported evidence formats."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
from validate_spec import EvidenceCache, digest, evaluate


class Evidence(unittest.TestCase):
    def test_bind_source_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            files = {'a': b'1', 'b': b'1', 'v.json': b'{"v":1}'}
            checksum = hashlib.sha256(files['a']).hexdigest()
            files['manifest.json'] = json.dumps({'a': checksum}).encode()
            files['sub/list.txt'] = (checksum+'  target').encode()
            files['sub/target'] = b'1'
            for name, value in files.items():
                p = root/name
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(value)
            cache = EvidenceCache()
            for row in (dict(source='v.json', path='v', operator='eq', expected=1),
                        dict(source='a', operator='sha256', expected='@b'),
                        dict(source='manifest.json', operator='manifest', expected=True),
                        dict(source='sub/list.txt', operator='manifest', expected=True)):
                self.assertEqual(evaluate(root, row, cache)['status'], 'PASS')
            self.assertEqual(cache.sources,{name:digest(root/name) for name in files})
            (root/'sub/target').write_bytes(b'2')
            self.assertEqual(evaluate(root, row, cache)['status'], 'UNKNOWN')
