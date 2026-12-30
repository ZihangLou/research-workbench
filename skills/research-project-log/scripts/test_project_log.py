import hashlib
import importlib.util
import json
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('project_log',Path(__file__).with_name('project_log.py'))
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

class JournalTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.root=Path(self.tmp.name)/'journal'
        m.initialize(self.root,'Journal test')
    def tearDown(self): self.tmp.cleanup()
    def event(self,id='one',**kw):
        e=dict(id=id,type='note',status='reported',title='test',summary='fixture',timestamp='2026-01-01T00:00:00+00:00');e.update(kw);return e
    def test_duplicate_keeps_original(self):
        m.append(self.root,self.event());p=self.root/'events/one.json';before=p.read_bytes()
        with self.assertRaises(FileExistsError):m.append(self.root,self.event(summary='overwrite'))
        self.assertEqual(before,p.read_bytes())
    def test_correction_links_without_change(self):
        m.append(self.root,self.event());before=(self.root/'events/one.json').read_bytes()
        m.append(self.root,self.event('two',type='correction',corrects='one',summary='new interpretation'))
        m.render(self.root)
        self.assertEqual(before,(self.root/'events/one.json').read_bytes())
        self.assertIn('href="#two"',(self.root/'index.html').read_text(encoding='utf-8'))
    def test_missing_reference_rejected(self):
        with self.assertRaises(ValueError): m.append(self.root,self.event(type='correction',corrects='missing'))
    def test_verified_requires_scope_and_evidence(self):
        with self.assertRaises(ValueError): m.append(self.root,self.event(status='verified'))
        m.append(self.root,self.event(status='verified',verification='Checked fixture.',evidence=[{'locator':'fixture.txt'}]))
    def test_id_traversal_rejected(self):
        with self.assertRaises(ValueError):m.append(self.root,self.event('../outside'))
    def test_html_payload_escaped(self):
        m.append(self.root,self.event(title='<script>alert(1)</script>'))
        m.render(self.root);s=(self.root/'index.html').read_text(encoding='utf-8')
        self.assertNotIn('<script>alert(1)</script>',s)
        self.assertIn('&lt;script&gt;',s)
    def test_task_updates_retain_both(self):
        m.append(self.root,self.event(type='task',task={'key':'analysis','state':'active','start':'2026-01-01','end':'2026-01-02'}))
        m.append(self.root,self.event('two',type='task',timestamp='2026-01-02T00:00:00+00:00',task={'key':'analysis','state':'done'}))
        m.render(self.root)
        self.assertEqual(2,len(m.load_events(self.root)))
        self.assertIn('analysis | done',(self.root/'CURRENT.md').read_text(encoding='utf-8'))
    def test_lock_conflict_no_mutation(self):
        (self.root/'.write.lock').write_text('123')
        with self.assertRaises(FileExistsError):m.append(self.root,self.event())
        self.assertEqual(0,len(list((self.root/'events').glob('*.json'))))
    def test_render_is_idempotent(self):
        m.append(self.root,self.event());m.render(self.root);before=(self.root/'index.html').read_bytes()
        m.render(self.root);self.assertEqual(before,(self.root/'index.html').read_bytes());self.assertEqual(1,len(m.load_events(self.root)))
    def test_reinit_refuses(self):
        with self.assertRaises(FileExistsError):m.initialize(self.root,'other')
    def test_bad_timezone_rejected(self):
        with self.assertRaises(ValueError):m.append(self.root,self.event(timestamp='2026-01-01T00:00:00'))

    def test_legacy_metadata_remains_unchanged(self):
        meta = self.root/'project.json'
        before = meta.read_bytes()
        self.assertNotIn('project_id', m.read_config(self.root))
        m.append(self.root, self.event())
        m.render(self.root)
        self.assertEqual(1, len(m.load_events(self.root)))
        self.assertEqual(before, meta.read_bytes())

    def test_cli_optional_project_id_and_utf8_stdin(self):
        root = Path(self.tmp.name)/'日志'
        cli = [sys.executable, '-X', 'utf8', '-B', spec.origin, '--log', str(root)]
        subprocess.run([*cli, 'init', '--project', '测试', '--project-id', '标识'], check=True)
        meta = json.loads((root/'project.json').read_text(encoding='utf-8'))
        self.assertEqual('标识', meta['project_id'])
        data = json.dumps(self.event(title='测试字符'), ensure_ascii=False).encode('utf-8')
        head = hashlib.sha256(b'[]').hexdigest()
        added = subprocess.run(
            [*cli, 'add', '--expect-head', head], input=data, capture_output=True, check=True,
        )
        self.assertEqual('one', added.stdout.decode().strip())
        subprocess.run([*cli, 'render'], capture_output=True, check=True)
        result = subprocess.run([*cli, 'validate'], capture_output=True, check=True)
        self.assertEqual('Validated 1 events', result.stdout.decode().strip())
        self.assertIn('测试字符', (root/'index.html').read_text(encoding='utf-8'))

    def test_invalid_project_id_no_creation(self):
        root = Path(self.tmp.name)/'invalid'
        for invalid in ('', '  ', ' padded', 'two\nlines'):
            with self.subTest(project_id=invalid), self.assertRaises(ValueError):
                m.initialize(root, 'Fixture', invalid)
        self.assertFalse(root.exists())

    def test_expected_head_matches_canonical_event_set(self):
        m.append(self.root, self.event('z', title='先记录'))
        m.append(self.root, self.event('a', timestamp='2026-01-02T00:00:00Z'))
        events = m.load_events(self.root)
        canonical = json.dumps(
            [events[1], events[0]], sort_keys=True, ensure_ascii=False, separators=(',', ':'),
        ).encode('utf-8')
        head = hashlib.sha256(canonical).hexdigest()
        m.append(self.root, self.event('next'), expect_head=head)
        with self.assertRaisesRegex(ValueError, 'journal head changed'):
            m.append(self.root, self.event('stale'), expect_head=head)
        self.assertEqual({'a', 'z', 'next'}, {e['id'] for e in m.load_events(self.root)})

    def test_append_rejects_conflicting_context_project_id(self):
        root = Path(self.tmp.name)/'bound'
        m.initialize(root, 'Fixture', 'bound-id')
        with self.assertRaisesRegex(ValueError, 'context.project_id'):
            m.append(root, self.event('bad', context={'project_id': 'other-id'}))
        m.append(root, self.event('match', context={'project_id': 'bound-id'}))
        m.append(root, self.event('without-id'))
        self.assertEqual({'match', 'without-id'}, {e['id'] for e in m.load_events(root)})

    def test_append_strict_timestamp_preserves_legacy_event_reading(self):
        legacy = self.event('legacy', timestamp='2026-01-01 00:00:00+00:00')
        historic = self.root/'events/legacy.json'
        historic.write_text(json.dumps(legacy), encoding='utf-8')
        before = historic.read_bytes()
        for bad_time in (
            '2026-01-01 00:00:00+00:00',
            '2026-01-01T00:00Z',
            '2026-01-01T00:00:00+05:90',
            '2026-01-01T00:00:00.1234567Z',
        ):
            with self.subTest(timestamp=bad_time), self.assertRaisesRegex(ValueError, 'timestamp'):
                m.append(self.root, self.event('bad', timestamp=bad_time))
        m.append(self.root, self.event('fraction', timestamp='2026-01-01T00:00:00.1Z'))
        m.append(self.root, self.event('offset', timestamp='2026-01-01T00:00:00.123456-07:30'))
        self.assertEqual(3, len(m.load_events(self.root)))
        self.assertEqual(before, historic.read_bytes())

    def test_missing_event_directory_is_invalid(self):
        (self.root/'events').rmdir()
        with self.assertRaises(FileNotFoundError):
            m.load_events(self.root)

    def test_reparse_point_directory_attributes_are_rejected(self):
        for mode, attrs in ((stat.S_IFLNK, 0), (stat.S_IFDIR, stat.FILE_ATTRIBUTE_REPARSE_POINT)):
            info = SimpleNamespace(st_mode=mode, st_file_attributes=attrs)
            with self.subTest(mode=mode, attrs=attrs), patch.object(Path, 'lstat', return_value=info):
                with self.assertRaisesRegex(ValueError, 'linked journal path'):
                    m.checked_path(self.root/'events', directory=True)

    def test_events_directory_rejects_linked_target(self):
        events = self.root/'events'
        events.rmdir()
        external = Path(self.tmp.name)/'external'
        external.mkdir()
        try:
            events.symlink_to(external, target_is_directory=True)
        except OSError:
            if sys.platform != 'win32':
                raise
            result = subprocess.run(
                ['powershell', '-NoProfile', '-Command',
                 "New-Item -ItemType Junction -Path '" + str(events).replace("'", "''") +
                 "' -Target '" + str(external).replace("'", "''") + "' -ErrorAction Stop"],
                capture_output=True,
            )
            if result.returncode:
                self.skipTest('environment disallows directory links')
        with self.assertRaisesRegex(ValueError, 'linked journal path'):
            m.append(self.root, self.event())
        self.assertEqual([], list(external.iterdir()))

if __name__=='__main__':unittest.main()
