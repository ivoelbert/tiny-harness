import { OPEN } from "./macPreview.ts";

// The Mac commands for tiny. The gateway owns the Mac and its credentials.
export const MAC_CLI = String.raw`
import base64, errno, gzip, io, shlex, tarfile, tempfile

open_app = ${JSON.stringify(OPEN)}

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

def mac_run(command):
    data = command.encode()
    if len(data) > 8192:
        sys.exit('Command exceeds 8192 bytes.')
    result = json.load(request('mac', 'POST', '/run', archive(), {
        'Content-Type': 'application/gzip', 'X-Mac-Command': base64.b64encode(data),
    }))
    # The command runs on the Mac by itself, so a lost answer costs nothing and asking again is
    # safe. Give up when the harness refuses, or after two minutes without an answer.
    heard = time.monotonic()
    while name := result.get('running'):
        try:
            result = json.load(request('mac', 'GET', '/run/' + name))
            heard = time.monotonic()
        except (OSError, http.client.HTTPException, ValueError) as e:
            if getattr(e, 'status', 500) < 500 or time.monotonic() - heard > 120:
                raise
            time.sleep(2)
    return result

# Installs and launches a built app on the Mac. Returns what the preview should show, or nothing if it already does.
def mac_open(path, device):
    script = base64.b64encode(gzip.compress(open_app.encode())).decode()
    result = mac_run(f'echo {script} | base64 -D | gunzip | node --input-type=module - {shlex.join([path, *device])}')
    if result['exitCode']:
        sys.exit(result['stderr'].strip() or 'The app did not start.')
    *said, last = result['stdout'].strip().split('\n')
    print('\n'.join(said), flush=True)
    opened = json.loads(last)
    if opened['shown']:
        try:
            if json.load(request('mac', 'GET', '/preview'))['state'] == 'live':
                return
        except Refused:
            pass
    return opened['choice']

def mac_show(choice):
    result = json.load(request('mac', 'POST', '/preview', json.dumps(choice).encode()))
    end = time.monotonic() + 120
    while result['state'] == 'starting' and time.monotonic() < end:
        result = json.load(request('mac', 'GET', '/preview'))
    if result['state'] != 'live':
        sys.exit('The preview did not start.\n' + (result.get('log') or ''))
    print(result['name'] + ' is live beside the conversation, and the user can use it there.')

def mac_command(args):
    match args:
        case ['run', command] if command.strip():
            result = mac_run(command)
            sys.stdout.write(result['stdout'])
            sys.stderr.write(result['stderr'])
            return result['exitCode']
        case ['get', remote, *local] if remote and len(local) <= 1:
            response = request('mac', 'GET', '/file?path=' + quote(remote, safe=''))
            if local:
                with open(local[0], 'wb', opener=no_links) as dest:
                    shutil.copyfileobj(response, dest)
            else:
                shutil.copyfileobj(response, sys.stdout.buffer)
        case ['preview'] | ['preview', '--app' | '--device', _]:
            mac_show({args[1][2:]: args[2]} if args[1:] else {})
        case ['preview', path] | ['preview', path, '--device', _] if path and not path.startswith('-'):
            choice = mac_open(path, args[3:])
            if choice:
                mac_show(choice)
            else:
                print('The preview beside the conversation shows it now.')
        case ['stop' | 'request' as action]:
            sys.stdout.buffer.write(request('mac', 'POST', '/' + action).read())
        case _:
            usage('mac')
`;
