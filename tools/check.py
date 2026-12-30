"""Offline, public-only test runner. Run from any directory."""
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PY = [sys.executable, '-X', 'utf8', '-B']


def run(*args, cwd=ROOT):
    print('>', *args[1:] if args[0] == sys.executable else args, flush=True)
    subprocess.run(args, cwd=cwd, check=True)


if __name__ == '__main__':
    if not __debug__ or sys.version_info < (3, 10):
        raise SystemExit('Use Python 3.10 or newer, with assertions enabled')
    plugin = ROOT / 'obsidian'
    manifest = json.loads((plugin/'manifest.json').read_text(encoding='utf-8'))
    if manifest['version'] != json.loads((plugin/'package.json').read_text(encoding='utf-8'))['version']:
        raise SystemExit('Plugin version mismatch')
    run('node', 'build.cjs', cwd=plugin)
    tests = sorted(p.relative_to(plugin).as_posix() for p in (plugin/'tests').glob('*.test.*'))
    if not tests:
        raise SystemExit('Missing test sources')
    run('node','--test','--test-reporter=spec',*tests, cwd=plugin)
    run(*PY, '-m', 'unittest', 'discover', '-s', 'skills/research-project-log/scripts')
    run(*PY, '-m', 'unittest', 'discover', '-s', 'skills/research-spec/tests')
    run(*PY, 'skills/research-spec/tests/archive_smoke.py')
    run(*PY, 'tools/interop.py')
    print('Completed. Check individual reports for environment-specific skips.')
