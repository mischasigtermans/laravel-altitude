import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

CONFIG = Path('.claude/altitude.json')
STATE = Path(tempfile.gettempdir()) / 'altitude-format'


def php(path):
    return path.endswith('.php') and not path.endswith('.blade.php') and '/vendor/' not in path


def phpstan_scope(root):
    """PHPStan analyses any file it is handed, so narrow to the config's own `paths:` list. No config, no analysis."""
    configs = [root / name for name in ('phpstan.neon', 'phpstan.neon.dist', 'phpstan.dist.neon') if (root / name).exists()]
    if not configs:
        return None
    paths, inside = [], False
    for line in configs[0].read_text().splitlines():
        stripped = line.strip()
        if stripped == 'paths:':
            inside = True
        elif inside and stripped.startswith('- '):
            paths.append((configs[0].parent / stripped[2:].strip().strip('\'"')).resolve())
        elif inside and stripped and not stripped.startswith('#'):
            break
    return paths


def phpstan_files(root, files):
    paths = phpstan_scope(root)
    if paths is None:
        return []
    return [f for f in files if php(f) and (not paths or any(p == Path(f).resolve() or p in Path(f).resolve().parents for p in paths))]


# The only tools a hook runs: a project's config names them, never supplies a command.
FORMATTERS = {
    'pint': {'binary': 'vendor/bin/pint', 'args': [], 'files': lambda root, files: [f for f in files if php(f)], 'timeout': 60},
}
ANALYSERS = {
    'phpstan': {'binary': 'vendor/bin/phpstan', 'args': ['analyse', '--no-progress', '--error-format=raw', '--memory-limit=1G'], 'files': phpstan_files, 'timeout': 150, 'findings': 1},
}


def project_root(path):
    for parent in Path(path).parents:
        if (parent / CONFIG).is_file():
            return parent
    return None


def tools(root, key, table):
    try:
        names = json.loads((root / CONFIG).read_text()).get(key, [])
    except (OSError, ValueError, AttributeError):
        return []
    if not isinstance(names, list):
        return []
    return [table[name] for name in dict.fromkeys(n for n in names if isinstance(n, str)) if name in table]


def state_file(event):
    return STATE / (re.sub(r'[^A-Za-z0-9_-]', '', str(event.get('session_id', ''))) or 'session')


def git(path, *args):
    # An exported GIT_DIR or GIT_WORK_TREE would make every folder answer as one repository.
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    try:
        return subprocess.run(['git', '-C', str(path), *args], capture_output=True, text=True, timeout=5, env=env).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def trusted(root):
    """A project's tools run only when its config belongs to the session's own repository.

    Claude Code sets CLAUDE_PROJECT_DIR to the folder the session started in; the payload's cwd follows every cd.
    Inside git the config must be committed (or staged) there, which no clone, submodule or unpacked archive is.
    Outside git, only the session folder itself counts.
    """
    start = os.environ.get('CLAUDE_PROJECT_DIR')
    if not start:
        return False
    root, start = root.resolve(), Path(start).resolve()
    if not root.is_relative_to(start):
        return False
    if not git(start, 'rev-parse', '--show-toplevel'):
        return root == start
    # Literal: git would otherwise read *, ? and [...] in a folder name as wildcards that match the tracked config.
    return git(start, '--literal-pathspecs', 'ls-files', '--error-unmatch', '--', str(root / CONFIG))


def user_settings():
    return Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config') / 'altitude' / 'altitude.json'


def user_trusts(root):
    """A fresh clone passes trusted(), so a checkout's own vendor/bin runs only once the user lists it in trusted_repos."""
    try:
        listed = json.loads(user_settings().read_text(encoding='utf-8')).get('trusted_repos', [])
    except (OSError, ValueError, AttributeError):
        return False
    real = os.path.realpath(root)
    for entry in listed if isinstance(listed, list) else []:
        if isinstance(entry, str) and entry:
            folder = os.path.realpath(os.path.expanduser(entry))
            if real == folder or real.startswith(folder.rstrip('/') + '/'):
                return True
    return False


def named(root):
    return [name for key, table in (('format', FORMATTERS), ('analyse', ANALYSERS))
            for name, tool in table.items() if tool in tools(root, key, table)]


def untrusted_note(root):
    names = ' and '.join(named(root))
    return (f"Altitude didn't run this project's {names}: {root} isn't in trusted_repos in {user_settings()}, and a "
            "cloned repository's vendor/bin would run as the user. If the user trusts this checkout, ask them to add it: "
            f'{{"trusted_repos": [{json.dumps(str(root))}]}}, and tell them an entry covers every folder inside it, so '
            "trusting ~/Sites trusts every repository there. Don't run the project's tools by hand until they say yes.")


def state_dir():
    """The state folder, created private; one that is a symlink or someone else's is never used."""
    STATE.mkdir(mode=0o700, exist_ok=True)
    info = STATE.lstat()
    return stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()


def record(event):
    path = event.get('tool_input', {}).get('file_path', '')
    root = project_root(path) if path else None
    if not (root and php(path) and trusted(root) and named(root) and state_dir()):
        return
    if user_trusts(root):
        with open(state_file(event), 'a') as f:
            f.write(path + '\n')
        return
    told = state_file(event).with_suffix('.told')
    if str(root) not in (told.read_text().splitlines() if told.exists() else []):
        with open(told, 'a') as f:
            f.write(f'{root}\n')
        print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PostToolUse', 'additionalContext': untrusted_note(root)}}))


def run(tool, root, files):
    binary = root / tool['binary']
    targets = tool['files'](root, files)
    if not targets or not binary.is_file():
        return None
    try:
        return subprocess.run([str(binary), *tool['args'], *targets], cwd=root, capture_output=True, text=True, timeout=tool['timeout'])
    except (OSError, subprocess.SubprocessError):
        return None


def verify(event):
    pending = state_file(event)
    if not pending.exists() or not state_dir():
        return
    paths = sorted({p for p in pending.read_text().splitlines() if p and os.path.exists(p)})
    pending.unlink()

    # Trust is checked again: the project a file belongs to can change between the edit and Stop.
    projects = {}
    for path in paths:
        root = project_root(path)
        if root and trusted(root) and user_trusts(root):
            projects.setdefault(root, []).append(path)

    errors = []
    for root, files in projects.items():
        for tool in tools(root, 'format', FORMATTERS):
            run(tool, root, files)
        for tool in tools(root, 'analyse', ANALYSERS):
            result = run(tool, root, files)
            # Only the analyser's own 'found errors' code blocks; a crash or a missing PHP is not the change's fault.
            if result and result.returncode == tool['findings']:
                errors.append(f'{root.name}, {tool["binary"]}:\n{(result.stdout or result.stderr).strip()[:3000]}')

    if errors and not event.get('stop_hook_active'):
        print(json.dumps({
            'decision': 'block',
            'reason': 'Analysis fails on files you changed. Fix these before you finish:\n\n' + '\n\n'.join(errors),
        }))


try:
    event = json.load(sys.stdin)
    if event.get('hook_event_name') == 'PostToolUse':
        record(event)
    elif event.get('hook_event_name') == 'Stop':
        verify(event)
except Exception:
    sys.exit(0)
