"""Local preflight unit tests. All private-looking test values are synthetic."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import check_release as check


class Preflight(unittest.TestCase):
    def test_sensitive_categories_without_values(self):
        fixtures = [
            ('local path', b'/' + b'Users' + b'/visitor/file'),
            ('local path', b'C:\\' + b'users' + b'\\Somebody\\file'),
            ('local path', b'/' + b'home' + b'/visitor/file'),
            ('private address', b'secret' + b'.sprites.app'),
            ('private address', b'conn_' + b'X'*18),
            ('possible credential', b'sk-' + b'or-v1-' + b'A'*36),
            ('possible credential', b'fm2_' + b'A'*32),
            ('possible credential', b'ghp_' + b'X'*32),
            ('possible credential', b'-----BEGIN ' + b'PRIVATE KEY-----'),
            ('possible credential', b'API_KEY=' + b'"' + b'X'*32 + b'"'),
            ('email', b'person' + b'@example.com'),
            ('private term', 'ÉxAmPle PRIVATE USER'.encode()),
        ]
        for kind, data in fixtures:
            findings = check.inspect('README.md',data,['éxample private user'])
            self.assertIn(kind,' '.join(findings))
            self.assertNotIn(data.decode(),' '.join(findings))
        self.assertFalse(check.inspect('README.md',b'http://sprite.internal/v1/gateway/'))

    def test_licenses_and_vendor_virtual_paths_are_byte_pinned(self):
        for key in check.BUILD_PATHS | {check.CONTACT_NOTICE}:
            self.assertIn(key,check.PINNED)
        key=check.CONTACT_NOTICE
        data=(check.ROOT/key).read_bytes()
        self.assertFalse(check.inspect(key,data))
        self.assertIn('email',check.inspect('README.md',data))
        self.assertIn('email',check.inspect(key,data+b' '))
        self.assertIn('asset checksum changed',check.inspect(key,data+b' '))

    def test_reject_unknown_entries_symlinks_and_size_limit(self):
        with TemporaryDirectory() as directory, patch.object(check,'MAX_SIZE',9):
            root=Path(directory)
            (root/'README.md').write_bytes(b'123456789')
            (root/'agent.py').symlink_to('README.md')
            for name in ('.git','.runtime','personal-folder'):
                (root/name).mkdir()
            (root/'personal-file.txt').write_text('private')
            found, errors=check.check(root)
            self.assertFalse(found)
            self.assertEqual(sum('unexpected entry' in s for s in errors),4)
            self.assertIn('symbolic link',' '.join(errors))
            self.assertIn('smaller than 50 MB',' '.join(errors))
            self.assertNotIn('personal',' '.join(errors))

    def test_source_check_is_self_consistent(self):
        for key in ('check_release.py','tests/test_release.py'):
            self.assertEqual(check.inspect(key,(check.ROOT/key).read_bytes()),[])
        self.assertNotIn('RESULTS.md',check.ALLOWED-check.OPTIONAL)


if __name__=='__main__':
    unittest.main()
