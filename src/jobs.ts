// Installed at launch, not baked into the image: a session can restore a much older disk.
// One detached parent per command. Only that parent ever signals processes, never a PID from disk.
export const JOBS = String.raw`
import fcntl, secrets, select, signal, time

root = Path('/var/lib/tiny-harness/jobs')

def seconds(value, maximum):
    if not re.fullmatch('[0-9]{1,9}', value):
        sys.exit('Expected whole seconds.')
    return min(int(value), maximum)

# The parent holds the directory lock from before fork until it exits. A snapshot
# keeps the last output but not the lock, even if a new process has the same PID.
def live(job):
    fd = os.open(job, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        return False
    except BlockingIOError:
        return True
    finally:
        os.close(fd)

# What finds the project's secrets in output, and the length of the longest.
def secret_mask():
    values = [os.environ[k] for k in os.getenv('TINY_INTERNAL_SECRET_NAMES', '').split(',') if os.getenv(k)]
    forms = {s.encode() for v in values for s in (v, json.dumps(v, ensure_ascii=False)[1:-1])}
    return re.compile(b'|'.join(map(re.escape, sorted(forms, key=len, reverse=True)))) if forms else None, max(map(len, forms), default=0)

def run(job, command, limit):
    tail = b''
    mask, longest = secret_mask()
    keep = 8192 + longest

    def save(state):
        # Don't publish half a value split across two reads, or truncate before masking.
        output = tail
        if mask:
            start = max(0, len(tail) - 8192)
            if state == 'running':
                output = output[:output.rfind(b'\n') + 1]
            # Don't expose an earlier partial value when replacements shrink the tail.
            for match in mask.finditer(output):
                if match.start() >= start:
                    break
                start = max(start, match.end())
            output = mask.sub(b'[redacted]', output[start:])
        tmp = job / 'tmp'
        tmp.write_bytes(state.encode() + b'\n' + output[-8192:])
        tmp.replace(job / 'output')

    end = time.monotonic() + limit
    update = 0
    published = b''
    p = subprocess.Popen(['/bin/bash', '-c', command], start_new_session=True,
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    reason = None
    try:
        # Don't reap the leader until we've killed any remaining group members.
        # This pins the group ID, and we never wait for an inherited pipe to close.
        while not os.waitid(os.P_PID, p.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT):
            now = time.monotonic()
            if (job / 'stop').exists() or now >= end:
                reason = 'timed out' if now >= end else 'cancelled'
                break
            if select.select([p.stdout], [], [], 0.1)[0]:
                chunk = p.stdout.read1(65536)
                if not chunk:
                    time.sleep(0.1)
                tail = (tail + chunk)[-keep:]
            if now >= update and tail != published:
                save('running')
                published = tail
                update = now + 0.2
    finally:
        os.killpg(p.pid, signal.SIGKILL)
    code = p.wait(timeout=2)
    os.set_blocking(p.stdout.fileno(), False)
    tail = (tail + (p.stdout.read(1 << 20) or b''))[-keep:]
    save(reason or f'exit {code if code >= 0 else 128 - code}')

def start(command, jobs):
    limit = seconds(os.getenv('JOB_TIMEOUT', '3600'), 3600)
    if len(jobs) >= 32:
        oldest = next((job for job in jobs if not live(job)), None)
        if not oldest:
            sys.exit('32 jobs already running.')
        shutil.rmtree(oldest)
    job = root / secrets.token_hex(6)
    job.mkdir()
    fd = os.open(job, os.O_RDONLY)
    fcntl.flock(fd, fcntl.LOCK_EX)
    if os.fork():
        print(job.name)
        return
    os.setsid()
    # Release the registry lock and every pipe back to Claude, including extra FDs.
    os.closerange(3, fd)
    os.closerange(fd + 1, os.sysconf('SC_OPEN_MAX'))
    null = os.open(os.devnull, os.O_RDWR)
    for stream in range(3):
        os.dup2(null, stream)
    run(job, command, limit)
    os._exit(0)

def report(job, end, show):
    while (running := live(job)) and time.monotonic() < end:
        time.sleep(0.1)
    output = job / 'output'
    data = output.read_bytes() if output.exists() else b'running'
    header, _, tail = data.partition(b'\n')
    state = header.decode()
    if state == 'running' and not running:
        state = 'lost'
    print(f'{job.name}: {state}')
    if show and tail:
        print(tail.decode(errors='replace').rstrip('\n'))
    if state.startswith('exit '):
        return int(state.split()[1])
    return {'running': 124, 'timed out': 124, 'cancelled': 130, 'lost': 125}[state]

def job_command(args):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Serialize admission, pruning and stop --all, never a command or a wait.
    registry = os.open(root, os.O_RDONLY)
    fcntl.flock(registry, fcntl.LOCK_EX)
    jobs = sorted(root.iterdir(), key=lambda job: job.stat().st_mtime)
    duration = 0
    match args:
        case ['start', command] if command.strip():
            return start(command, jobs)
        case ['wake', name]:
            # Unlike wait, this returns at once. The harness watches the job after the turn ends.
            job = next((job for job in jobs if job.name == name), None)
            if not job:
                sys.exit('Unknown job.')
            os.close(registry)
            if live(job):
                return api('threads', '/wake-job', 'POST', json.dumps({'job': name}))
            print('Already ended. Continue now.')
            return report(job, 0, True)
        case ['status'] | ['stop', '--all']:
            show = False
        case ['status' | 'stop' | 'wait', name] | ['wait', name, _]:
            jobs = [job for job in jobs if job.name == name]
            if not jobs:
                sys.exit('Unknown job.')
            show = True
            if args[0] == 'wait':
                duration = seconds(args[2] if len(args) == 3 else '60', 90)
        case _:
            usage('job')
    if args[0] == 'stop':
        for job in jobs:
            if live(job):
                (job / 'stop').touch()
        duration = 3
    os.close(registry)
    end = time.monotonic() + duration
    for job in jobs:
        code = report(job, end, show)
        if args[0] == 'wait':
            return code
`;
