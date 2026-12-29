// The web preview's commands for tiny. The app's servers are on this machine, so what can be checked here is checked here.
// `start` is for any project: it runs the command it is given, and learns from the system which ports that opened.
export const WEB_CLI = String.raw`
import html, signal, socket
from urllib.parse import urlsplit

WEB_HOME = Path('/var/lib/tiny-harness/web')
# Every process that a started server starts has this in its environment, whatever it does with groups and sessions.
WEB_MARK = b'TINY_WEB_SERVER=1'

# A command here may take 110 seconds. The server keeps running if this one is cut short, but nobody would hear why.
WEB_END = time.monotonic() + 100

def web_left(seconds):
    return max(1, min(seconds, WEB_END - time.monotonic()))

def web_port(text):
    if not re.fullmatch('[0-9]{1,5}', text) or not 0 < int(text) < 65536:
        sys.exit(f'Not a port: {text}')
    return int(text)

def web_path(text):
    url = urlsplit(text if text.startswith('/') else '/' + text)
    return quote(url.path or '/', safe="/%:@!$&'()*+,;=~") + ('?' + url.query if url.query else '') + ('#' + url.fragment if url.fragment else '')

def web_address(text):
    text = re.sub('^:?([0-9]+)(?=$|/|[?])', r'localhost:\1', text)
    url = urlsplit(text if '://' in text else 'http://' + text)
    if url.scheme != 'http' or url.hostname not in ('localhost', '127.0.0.1', '0.0.0.0', '::1'):
        sys.exit('Name a port or an http address on this machine, such as 3000 or http://localhost:3000/admin. A server with https of its own has to run without it here: the preview adds it.')
    rest = text.split('://')[-1]
    return url.port or 80, web_path(rest[re.search('[/?#]|$', rest).start():])

def web_connect(port):
    for host in ('127.0.0.1', '::1'):
        try:
            socket.create_connection((host, port), 2).close()
            return host
        except OSError:
            pass

def web_server(port, seconds):
    end = time.monotonic() + seconds
    while not (host := web_connect(port)):
        if time.monotonic() >= end:
            sys.exit(f"Nothing answers on port {port}. Let tiny start the server: tiny web start 'COMMAND'")
        time.sleep(0.3)
    return host

# The first request can take a while, because many dev servers build the page then. It is also done before the user looks.
def web_page(host, port, path, seconds=45):
    conn = http.client.HTTPConnection(host, port, timeout=web_left(seconds))
    try:
        conn.request('GET', path.split('#')[0], headers={'Host': f'localhost:{port}', 'Accept': 'text/html,*/*', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate'})
        response = conn.getresponse()
        page = response.read(262144).decode(errors='replace') if response.headers.get_content_type() == 'text/html' else None
        title = re.search('<title[^>]*>([^<]*)</title>', page or '', re.I)
        return response.status, page is not None, ' '.join(html.unescape(title[1]).split())[:200] if title else ''
    except (OSError, http.client.HTTPException):
        return None, False, ''
    finally:
        conn.close()

# Some programs write over their environment, so what those processes started and what shares their session counts too.
def web_processes():
    found, rest = {}, {}
    for entry in Path('/proc').glob('[0-9]*'):
        try:
            state, parent, _, session = (entry / 'stat').read_text().rsplit(')', 1)[1].split()[:4]
            if state != 'Z':
                marked = WEB_MARK in (entry / 'environ').read_bytes().split(b'\0')
                (found if marked else rest)[entry.name] = parent, session
        except OSError:
            pass
    more = found
    while more:
        sessions = {session for _, session in found.values()}
        more = {pid: (parent, session) for pid, (parent, session) in rest.items() if pid not in found and (parent in found or session in sessions)}
        found.update(more)
    return [Path('/proc', pid) for pid in found]

def web_kill():
    for sent in (signal.SIGTERM, signal.SIGKILL):
        end = time.monotonic() + 4
        for process in web_processes():
            try:
                os.kill(int(process.name), sent)
            except OSError:
                pass
        while web_processes() and time.monotonic() < end:
            time.sleep(0.1)

# The ports those processes listen on, on addresses that this machine can reach itself at.
def web_listening():
    sockets = set()
    for process in web_processes():
        try:
            sockets.update(os.readlink(fd) for fd in (process / 'fd').iterdir())
        except OSError:
            pass
    ports = set()
    for table in ('/proc/net/tcp', '/proc/net/tcp6'):
        for row in Path(table).read_text().splitlines()[1:] if Path(table).exists() else []:
            row = row.split()
            if row[3] == '0A' and f'socket:[{row[9]}]' in sockets:
                ports.add(int(row[1].rsplit(':', 1)[1], 16))
    return sorted(ports)

def web_run(command, folder):
    WEB_HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Some tools that watch files stop once their input ends, so it never does. The server holds the other end itself.
    end, kept = os.pipe()
    env = {name: value for name, value in os.environ.items() if name != 'TINY_INTERNAL_TURN'}
    server = subprocess.Popen(['/bin/bash', '-c', command], cwd=folder, stdin=end, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              start_new_session=True, pass_fds=(kept,), env={**env, 'TINY_WEB_SERVER': '1'})
    log = os.open(WEB_HOME / 'log', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    if os.fork():
        return
    # Another process writes the log for as long as the server runs, so that no secret it prints gets to the disk.
    os.setsid()
    os.dup2(server.stdout.fileno(), 0)
    os.dup2(log, 1)
    os.dup2(os.open(os.devnull, os.O_WRONLY), 2)
    os.closerange(3, os.sysconf('SC_OPEN_MAX'))
    mask, longest = secret_mask()
    rest = b''
    while chunk := os.read(0, 65536):
        rest += chunk
        # A value may go on in the next piece.
        cut = len(rest) if not mask else rest.rfind(b'\n') + 1 or (len(rest) - longest if len(rest) > 65536 + longest else 0)
        for match in mask.finditer(rest) if mask else ():
            if match.start() < cut < match.end():
                cut = match.start()
        os.write(1, mask.sub(b'[redacted]', rest[:cut]) if mask else rest)
        rest = rest[cut:]
    os.write(1, mask.sub(b'[redacted]', rest) if mask else rest)
    os._exit(0)

def web_log():
    text = (WEB_HOME / 'log').read_bytes()[-4000:].decode(errors='replace')
    return '\n'.join(re.sub(r'\x1b\[[0-9;?]*[A-Za-z]', '', text).strip().splitlines()[-25:]) or 'It printed nothing.'

# Which port has the page. A server may take a moment to open all of its ports, so an answer counts once they rest.
def web_find(port, path, also):
    end, quiet, last = time.monotonic() + 70, 0, None
    while time.monotonic() < end:
        ports = [each for each in web_listening() if each not in also]
        if not web_processes():
            sys.exit(f'The command ended before a server answered. Its output:\n\n{web_log()}')
        if port:
            if web_connect(port):
                return port, ports
        elif ports != last:
            last, quiet = ports, time.monotonic() + 2
        elif ports and time.monotonic() >= quiet:
            pages = {each: web_page(web_connect(each) or '127.0.0.1', each, path, 20) for each in ports}
            good = [each for each, (status, page, _) in pages.items() if page and status < 400 or status and 300 <= status < 400]
            if len(good) == 1 or len(ports) == 1 and pages[ports[0]][0]:
                return (good or ports)[0], ports
            if good:
                sys.exit('The server runs, and more than one port has a page: ' + ', '.join(f'{each} ({pages[each][2] or "no title"})' for each in good)
                         + f'.\nShow the one the user should see: tiny web preview {good[0]}\nIf its page calls the other, add --also {good[1]}')
            quiet = time.monotonic() + 2
        time.sleep(0.3)
    opened = web_listening()
    sys.exit(f'The command still runs, but {"nothing answers on port " + str(port) if port else "none of its ports has a page"} after 70 seconds.'
             + (' It listens on ' + ', '.join(map(str, opened)) + '.' if opened else '')
             + f' If it only needs longer, run tiny web preview PORT later.\nIts output:\n\n{web_log()}')

# Opens the page as the user's browser will, and says what would not work there.
WEB_VISIT = r'''
const { chromium } = require('playwright');
const [address, ...open] = process.argv.slice(1);
(async () => {
	const browser = await chromium.launch(), page = await browser.newPage({ ignoreHTTPSErrors: true });
	const ports = new Set(), errors = new Set();
	const ask = (text) => {
		const url = new URL(text), port = url.port || (/s:$/.test(url.protocol) ? '443' : '80');
		if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])$/.test(url.hostname) && /^(http|ws)/.test(url.protocol) && !open.includes(port)) ports.add(Number(port));
	};
	page.on('request', request => ask(request.url()));
	page.on('websocket', socket => ask(socket.url()));
	page.on('pageerror', error => errors.add(String(error.message).slice(0, 300)));
	await page.goto(address, { waitUntil: 'load', timeout: 12000 }).catch(() => {});
	await page.waitForTimeout(1500);
	const away = /^http:\/\/[^/]+\.localhost(?=[:/])/.test(page.url()) ? new URL(page.url()).origin : '';
	console.log(JSON.stringify({ title: await page.title().catch(() => ''), ports: [...ports], errors: [...errors].slice(0, 3), away }));
	await browser.close();
})().catch(() => process.exit(1));
'''

def web_visit(ports, path):
    try:
        seen = subprocess.run(['node', '-e', WEB_VISIT, f'http://localhost:{ports[0]}{path}', *map(str, ports)], timeout=web_left(25), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        return json.loads(seen.stdout)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return {'title': '', 'ports': [], 'errors': []}

# Only what the agent runs holds this turn's key. A request that a server here was talked into making does not, so it
# can't change what is shown or what starts again.
def web_tell(path, value=None):
    return request('web', 'POST', path, json.dumps(value).encode(), {'x-tiny-turn': os.getenv('TINY_INTERNAL_TURN', '')})

def web_show(port, path, choice, others=(), started=False):
    also = choice.pop('also', [])
    ports = list(dict.fromkeys([port, *also]))
    for each in ports[1:]:
        web_server(each, 30)
    status, _, title = web_page(web_server(port, 30), port, path, 75)
    if status is None:
        sys.exit(f'Port {port} is open but gave no answer over http. If the server uses https of its own, run it without: the preview adds it.')
    seen = web_visit(ports, path)
    choice = {'name': seen['title'].strip()[:200] or title or f'localhost:{port}', **choice, 'ports': ports, 'path': path}
    if started:
        choice['returns'] = True
    result = json.load(web_tell('/preview', choice))
    print(f"{result['name']} (port {port}) is live beside the conversation, and the user can use it there. It is the real\n"
          'page in their browser, so what the server reloads shows at once. There is no need to run this again.')
    if started:
        print('The server keeps running after this turn. ' + ('It starts again when the workspace wakes.' if result.get('returns') else
              'After the workspace has slept, run the same command again.') + f' Its log: {WEB_HOME}/log')
    if status >= 400:
        print(f'\nCheck {path} first: it answers {status}.')
    if seen.get('away'):
        print(f"\nThe page moves to {seen['away']}, so the user sees nothing: in their browser that name is their own computer.\nMake the app stay on localhost, then run this again.")
    if seen['errors']:
        print('\nErrors in the page: ' + ' | '.join(seen['errors']))
    missing = [each for each in seen['ports'] if each not in ports]
    again = f'tiny web preview {port}{path if path != "/" else ""}' + ''.join(f' --also {each}' for each in [*ports[1:], *missing])
    if missing:
        print(f'\nThe page also calls port {", ".join(map(str, missing))}, which the preview does not include, so that part fails for the user.\n'
              f'If those servers belong to the app, make sure they run and add them:\n{again}')
    elif rest := [each for each in others if each not in ports]:
        print(f'\nThe command also listens on {", ".join(map(str, rest))}. If the page calls one of these later, add it with --also PORT.')

def web_status():
    shown = json.load(request('web', 'GET', '/status'))
    if shown.get('ports'):
        main, *also = shown['ports']
        print(f"Shown: {shown['name']}, port {main}" + (f" with {', '.join(map(str, also))}" if also else ''))
        for port in shown['ports']:
            print(f'  {port} ' + ('answers' if web_connect(port) else 'does not answer'))
        if shown.get('missed'):
            print(f"  {shown['missed']} was asked for by the page but is not included. Add it: tiny web preview {main} "
                  + ' '.join(f'--also {port}' for port in [*also, shown['missed']]))
    else:
        print('No web preview is open.')
    if kept := shown.get('start'):
        print(f"Server: {'runs' if web_processes() else 'has stopped'}. {kept['command']} (in {kept['folder']})")
        if shown.get('gone'):
            print('It started again without ' + ', '.join(shown['gone']) + ', which this session no longer has.')
        if (WEB_HOME / 'log').exists():
            print(f'Log: {WEB_HOME}/log\n\n{web_log()}')

def web_command(args):
    match args:
        case ['start' | 'preview' as action, target, *options] if target.strip() and not target.startswith('--'):
            choice, port, path = {}, None, None
            while options:
                match options:
                    case ['--phone', *options]:
                        choice['phone'] = True
                    case ['--title', title, *options] if title.strip():
                        choice['name'] = title.strip()[:200]
                    case ['--also', other, *options]:
                        choice.setdefault('also', []).append(web_port(other))
                    case ['--port', text, *options] if action == 'start':
                        port = web_port(text)
                    case ['--path', text, *options]:
                        path = web_path(text)
                    case _:
                        usage('web')
            if action == 'preview':
                port, given = web_address(target)
                return web_show(port, path or given, choice, started=port in web_listening())
            if re.fullmatch('[0-9]+', target):
                sys.exit(f"Give the command that starts the server. If it already runs: tiny web preview {target}")
            folder, (mask, _) = os.getcwd(), secret_mask()
            if mask and mask.search('\0'.join([target, folder, path or '']).encode()):
                sys.exit("The command holds the value of a secret, and it is kept to start the server again. In single quotes the server reads it by itself: tiny web start 'KEY=$NAME COMMAND'")
            web_kill()
            for each in [port, *choice.get('also', [])]:
                if each and web_connect(each):
                    sys.exit(f'Something else already listens on port {each}. Stop it first, or show it as it is: tiny web preview {port or each}')
            web_tell('/start', {'command': target, 'folder': folder})
            web_run(target, folder)
            port, ports = web_find(port, path or '/', choice.get('also', []))
            web_show(port, path or '/', choice, ports, True)
        case ['status']:
            web_status()
        case ['stop']:
            web_tell('/stop').read()
            if started := bool(web_processes()):
                web_kill()
            print('The preview is closed' + (' and its server stopped.' if started else '. The server still runs.'))
        # The harness runs this when the workspace has woken up, and says what to start.
        case ['wake']:
            kept = json.load(sys.stdin)
            if not web_processes() and not web_connect(kept['port']):
                web_run(kept['command'], kept['folder'])
        case _:
            usage('web')
`;
