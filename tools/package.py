"""Package only reviewed sources. Never copy a vault or an existing plugin installation."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FILES = ('main.js','manifest.json','styles.css')
DENY = {'.obsidian','.git','.env','private','research_log','research_specs','data.json',
        'node_modules','__pycache__','dist','output','examples','demo'}
ALLOW = {'.md','.py','.html','.cjs','.mjs','.js','.ts','.css','.svg','.yaml','.json','.txt'}
sha = lambda data: hashlib.sha256(data).hexdigest()


def checked(root, rel):
    parts = PurePosixPath(rel).parts
    if (not parts or any(p.lower() in DENY or p in ('.','..') for p in parts)
            or any(ch in rel for ch in '\\:\0') or rel.startswith('/') or '/'.join(parts) != rel):
        raise ValueError('Prohibited package path: '+rel)
    p = root
    for part in parts:
        p = p/part
        info = p.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info,'st_file_attributes',0)&stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError('Links cannot be distributed: '+rel)
    if not stat.S_ISREG(info.st_mode) or info.st_size > 4*1024*1024:
        raise ValueError('Invalid source: '+rel)
    if p.suffix not in ALLOW and p.name not in {'.gitignore','.gitattributes','LICENSE'}:
        raise ValueError('Unreviewed type: '+rel)
    data = p.read_bytes()
    text = data.decode('utf-8')
    if '\x00' in text or '\r' in text:
        raise ValueError('Expected UTF-8 with LF: '+rel)
    if re.search(r'-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:ghp_|github_pat_|sk-)[0-9a-zA-Z_-]{24,}', text):
        raise ValueError('Potential secret: '+rel)
    return data


def write_zip(file, entries):
    with zipfile.ZipFile(file, 'x') as out:
        for name, data in sorted(entries.items()):
            entry = zipfile.ZipInfo(name, (2020,1,1,0,0,0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            out.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(file) as z:
        if z.testzip() or z.namelist() != sorted(entries) or any(z.read(n)!=v for n,v in entries.items()):
            raise ValueError('Archive verification failed')
    print(file.name, len(entries), 'files')


def package(destination):
    names = checked(ROOT, 'tools/source-files.txt').decode().splitlines()
    if names != sorted(set(names)) or len(set(p.casefold() for p in names))!=len(names):
        raise ValueError('Expected sorted, unique source list')
    src = {p:checked(ROOT,p) for p in names}
    code = src['skills/research-spec/scripts/archive.py'].decode()
    pinned = re.search(r"^TOOL_SHA = '([0-9a-f]{64})'$", code, re.M)
    if not pinned or pinned[1] != sha(src['skills/research-project-log/scripts/project_log.py']):
        raise ValueError('Companion log script does not match reviewed release')
    meta = json.loads(src['obsidian/manifest.json'])
    version = meta['version']
    if (not re.fullmatch(r'\d+\.\d+\.\d+',version) or meta['id'] != 'research-workbench'
            or json.loads(src['obsidian/package.json'])['version'] != version
            or json.loads(src['obsidian/versions.json'])[version] != meta['minAppVersion']):
        raise ValueError('Version mismatch')
    dest = destination or ROOT/'output'/version
    if dest.exists():
        raise FileExistsError('Choose a new --out destination')
    with tempfile.TemporaryDirectory() as tmp:
        clean = Path(tmp).resolve()
        for name,data in src.items():
            p = clean/name
            p.parent.mkdir(parents=True,exist_ok=True)
            p.write_bytes(data)
        subprocess.run(['node','obsidian/build.cjs'],cwd=clean,check=True)
        binaries = {meta['id']+'/'+p:checked(clean/'obsidian/dist'/meta['id'],p) for p in FILES}
    docs = {name:src[name] for name in ('INSTALL.md','LICENSE','NOTICE.md','SECURITY.md','CHANGELOG.md')}
    skills = {name:data for name,data in src.items() if name.startswith('skills/')
              and '/tests/' not in name and not PurePosixPath(name).name.startswith('test_')}
    helpfiles = {name:src[name] for name in ('obsidian/README.md','obsidian/profiles.md','docs/workflow.md')}
    prefix = meta['id']+'-'+version
    groups = {
        prefix+'.zip':{**docs,**skills,**binaries,**helpfiles},
        prefix+'-obsidian.zip':binaries,
        prefix+'-skills.zip':{**skills,**{k:docs[k] for k in ('LICENSE','NOTICE.md','SECURITY.md')}},
        prefix+'-source.zip':{prefix+'/'+name:blob for name,blob in src.items()},
    }
    dest.mkdir(parents=True, exist_ok=False)
    sums = []
    for name,entries in sorted(groups.items()):
        write_zip(dest/name, entries)
        sums.append(sha((dest/name).read_bytes())+'  '+name+'\n')
    with (dest/'SHA256SUMS.txt').open('xb') as stream:
        stream.write(''.join(sums).encode('ascii'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out',type=Path)
    package(parser.parse_args().out)
