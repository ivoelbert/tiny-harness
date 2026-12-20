// Installed alongside job in the session. The gateway owns the Mac and its credentials.
export const MAC_CLI = String.raw`#!/usr/bin/python3 -I
import base64, errno, http.client, io, json, os, shutil, subprocess, sys, tarfile, tempfile
from pathlib import Path
from urllib.parse import quote

usage = "usage: mac request | run 'command' | get /tmp/file [local-path] | stop"
excluded = ('.git', '.amp', 'node_modules', '.env')

def files():
    # An empty index lets Git apply nested .gitignore rules even without a checkout.
    with tempfile.TemporaryDirectory() as tmp:
        repo = '.git'
        if os.path.islink(repo) or not os.path.exists(repo):
            repo = tmp
            subprocess.run(['git', 'init', '-q', '--bare', repo], check=True)
        names = subprocess.check_output([
            'git', '--git-dir', repo, '--work-tree=.', 'ls-files', '-z', '--deduplicate',
            '--cached', '--others', '--exclude-standard', *['--exclude=' + x for x in excluded],
        ])
    # Git's exclude patterns only apply to untracked files. Check tracked paths too.
    for name in os.fsdecode(names).split('\0'):
        if name and not any(p in excluded or p.startswith('.env.') for p in Path(name).parts):
            yield name

# A tracked directory may have been replaced by a link. Open every component
# without following links, and archive the open file rather than reopening its path.
def no_links(path, flags):
    path = Path(path)
    fd = None
    try:
        for part in path.parent.parts:
            parent = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            if fd is not None:
                os.close(fd)
            fd = parent
        return os.open(path.name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o666, dir_fd=fd)
    finally:
        if fd is not None:
            os.close(fd)

class Archive(io.BytesIO):
    def write(self, data):
        if self.tell() + len(data) > 32 * 1024 * 1024:
            raise ValueError('Compressed workspace exceeds 32 MiB.')
        return super().write(data)

def archive():
    root = os.open('/workspace', os.O_DIRECTORY | os.O_NOFOLLOW)
    os.fchdir(root)
    os.close(root)
    body = Archive()
    with tarfile.open(fileobj=body, mode='w:gz', compresslevel=3) as tar:
        for name in files():
            try:
                source = open(name, 'rb', opener=no_links)
            except OSError as e:
                if e.errno in (errno.ENOENT, errno.ENOTDIR, errno.EISDIR, errno.ELOOP):
                    continue  # Deleted, replaced or a symlink.
                raise
            with source:
                info = tar.gettarinfo(fileobj=source, arcname=name)
                if info and (info.isfile() or info.islnk()):
                    tar.addfile(info, source)
    return body.getvalue()

def request(method, path, body=None, headers=None):
    conn = http.client.HTTPConnection('mac.internal')
    conn.request(method, path, body, headers or {})
    response = conn.getresponse()
    if not 200 <= response.status < 300:
        sys.exit(response.read().decode(errors='replace').rstrip('\n') or f'HTTP {response.status}')
    return response

def main():
    match sys.argv[1:]:
        case ['run', command] if command.strip():
            data = command.encode()
            if len(data) > 8192:
                sys.exit('Command exceeds 8192 bytes.')
            result = json.load(request('POST', '/run', archive(), {
                'Content-Type': 'application/gzip', 'X-Mac-Command': base64.b64encode(data),
            }))
            sys.stdout.write(result['stdout'])
            sys.stderr.write(result['stderr'])
            return result['exitCode']
        case ['get', remote, *local] if remote and len(local) <= 1:
            response = request('GET', '/file?path=' + quote(remote, safe=''))
            if local:
                with open(local[0], 'wb', opener=no_links) as dest:
                    shutil.copyfileobj(response, dest)
            else:
                shutil.copyfileobj(response, sys.stdout.buffer)
        case ['stop' | 'request' as action]:
            sys.stdout.buffer.write(request('POST', '/' + action).read())
        case _:
            sys.exit(usage)

try:
    sys.exit(main())
except (OSError, ValueError, http.client.HTTPException, subprocess.CalledProcessError) as e:
    sys.exit(f'mac: {e}')
`;
