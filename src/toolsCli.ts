import { INSTALL_TOOL } from "./tools.ts";

// The project's tools for tiny. The gateway owns the list, and a clean machine tests what this proposes.
export const TOOLS_CLI = String.raw`
import time

INSTALL_TOOL = ${JSON.stringify(INSTALL_TOOL)}
FOLDER = '/usr/local/share/tiny-tools'

def tool_label(tool):
    return tool['name'] + ' ' + tool['version']

def tool_here(tool):
    return os.path.exists(FOLDER + '/' + tool['id'])

def project_tools():
    return json.load(request('tools', 'GET', '/'))

def install_tool(tool):
    label = tool_label(tool)
    done = subprocess.run(['bash', '-c', INSTALL_TOOL, 'tiny', tool['id'], label, tool['check'], '300', ''],
        input=tool['script'], text=True, capture_output=True)
    if done.returncode:
        sys.exit(f'{label} did not install. {done.stdout.strip()}')
    print(f'Installed {label}.')

def wait_for_test():
    for _ in range(45):
        test = json.load(request('tools', 'GET', '/test'))
        if test['state'] != 'testing':
            break
        time.sleep(2)
    if test['state'] == 'none':
        sys.exit('Nothing is being tested.')
    if test['state'] == 'testing':
        print(f"Still testing {test['name']}. Run tiny tools wait.")
        return 124
    if test['state'] == 'failed':
        sys.exit(f"{test['name']} failed on a clean machine, so no card was shown. Fix the script and propose it again. {test['error']}")
    # It works here too, so this machine already has what the card would add.
    os.makedirs(FOLDER, exist_ok=True)
    Path(FOLDER, test['request']).write_text(test['name'] + '\n')
    print(f"{test['name']} works on a clean machine. The user now has a card to add it to the project. Carry on without waiting for the answer.")

def tools_command(args):
    match args:
        case ['list']:
            found = project_tools()
            for tool in found['tools']:
                tool['onThisMachine'] = tool_here(tool)
            print(json.dumps(found, ensure_ascii=False, indent=2))
        case ['install', *names] if len(names) <= 1:
            tools = project_tools()['tools']
            if names:
                tools = [t for t in tools if t['name'].lower() == names[0].lower()]
                if not tools:
                    sys.exit(f'The project has no tool named {names[0]}. Run tiny tools list.')
            else:
                tools = [t for t in tools if not tool_here(t)]
                if not tools:
                    print('This machine has all the tools of the project.')
            for tool in tools:
                install_tool(tool)
        case ['propose', name, version, check]:
            script = '' if sys.stdin.isatty() else sys.stdin.read()
            if not script.strip():
                usage('tools')
            clean = {key: value for key, value in os.environ.items() if key in ('HOME', 'PATH', 'NODE_EXTRA_CA_CERTS', 'IS_SANDBOX')}
            here = subprocess.run(['bash', '-c', check], env=clean, cwd='/', stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
            if here.returncode:
                sys.exit(f'Install {name} here first. The check does not pass on this machine yet.')
            body = json.dumps(dict(name=name, version=version, check=check, script=script))
            answer = json.load(request('tools', 'POST', '/', body.encode()))
            print(answer['message'], flush=True)
            if answer.get('request'):
                return wait_for_test()
        case ['wait']:
            return wait_for_test()
        case _:
            usage('tools')
`;
