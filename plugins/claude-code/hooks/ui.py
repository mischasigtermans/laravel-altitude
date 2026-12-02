import json
import os
import re
import shlex
import stat
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXTENSIONS = r'html|css|scss|vue|svelte|jsx|tsx|twig|blade\.php'
UI_FILE = re.compile(rf'\.({EXTENSIONS})$', re.IGNORECASE)
# In a shell word the extension can also sit in a brace list: src/*.{html,css}.
UI_WORD = re.compile(rf'[.{{,]({EXTENSIONS})(?=[}},]|$)', re.IGNORECASE)
# The option that makes sed or perl rewrite a file in place, alone or after other one-letter options, with or without a backup suffix.
SED = re.compile(r'--in-place(=.*)?|-[nErsuz]*[iI].*')
IN_PLACE = {'sed': SED, 'gsed': SED, 'perl': re.compile(r'-[pnalswW0-9]*i.*')}
STATE = Path(tempfile.gettempdir()) / 'altitude-ui'


def lead(target):
    """The refusal's opening: what was refused, then the fix the agent acts on."""
    return (f'Refused once: `{os.path.basename(target)}`, the first UI edit of this session. Read the bar below, then make the same '
            'edit again. The bar is for the markup and styles the request has you write: a change of wording alone touches no '
            'styles, and what the request does not mention stays as it is.')


# Clear of the 10.000 characters past which Claude Code moves hook context into a file; a reason this long reaches the session whole.
LIMIT = 9_000


def config_folder():
    return Path(os.environ.get('ALTITUDE_HOME') or os.environ.get('CLAUDE_CONFIG_DIR') or Path.home() / '.claude').expanduser()


def project_bar(cwd):
    """From cwd up to the repository root, below the home folder; outside a repository, cwd alone.

    Home is left out because a dotfiles repository there would make it every folder's root. A bar that links out of
    its root is never read: a cloned repository could point it at any file the user can read.
    """
    home = Path.home().resolve()
    folders = [f for f in [cwd, *cwd.parents] if f.resolve() != home and f.resolve() not in home.parents]
    if not folders:
        return None
    end = next((i for i, folder in enumerate(folders) if (folder / '.git').exists()), 0)
    root = folders[end].resolve()
    return next((p for p in (f / '.ai/guidelines/ui.md' for f in folders[:end + 1]) if p.is_file() and p.resolve().is_relative_to(root)), None)


def bar_file(cwd):
    # The skills come over MCP now, so the plugin carries its own copy of the ui skill's bar and essentials.
    user = Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config') / 'altitude/ui.md'
    candidates = [project_bar(Path(cwd)) if cwd else None, user, config_folder() / 'altitude/ui.md', HERE / 'ui/bar.md']
    return next(path for path in candidates if path and path.is_file())


def fit(bar, path, room):
    if len(bar) < room:
        return bar
    notice = f'The bar continues in {path}. Read the rest there.'
    kept = []
    for line in bar.splitlines():
        if len('\n'.join([*kept, line])) + 2 + len(notice) >= room:
            break
        kept.append(line)
    return '\n'.join([*kept, '', notice]).strip()


def first_time(marker):
    """One marker per agent in a session, in a private state folder; one that is a symlink or someone else's is never used."""
    STATE.mkdir(mode=0o700, exist_ok=True)
    info = STATE.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        return False
    try:
        (STATE / marker).touch(exist_ok=False)
    except FileExistsError:
        return False
    return True


def clean(value):
    return re.sub(r'[^A-Za-z0-9_-]', '', str(value or ''))


def shell_target(command):
    """The first UI file a shell command names when it runs a sed -i or perl -i, or ''. A command that can't be split names none.

    Any UI file in the command counts, so the files that find, grep or a for loop hand to sed are seen too.
    """
    lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    lexer.commenters = ''
    try:
        tokens = list(lexer)
    except ValueError:
        return ''
    program = None
    for token in tokens:
        if token and not token.strip('();<>|&'):
            program = None
        elif os.path.basename(token) in IN_PLACE:
            program = IN_PLACE[os.path.basename(token)]
        elif program and program.fullmatch(token):
            return next((token for token in tokens if UI_WORD.search(token)), '')
    return ''


def main():
    event = json.load(sys.stdin)
    session = clean(event.get('session_id'))
    edit = event.get('tool_input', {})
    path = edit.get('file_path') or ''
    target = path if UI_FILE.search(path) else shell_target(edit.get('command') or '')
    if not session or not target:
        return
    opening = lead(target)
    path = bar_file(event.get('cwd'))
    essentials = (HERE / 'ui/essentials.md').read_text(encoding='utf-8').strip()
    bar = fit(path.read_text(encoding='utf-8', errors='replace').strip(), path, LIMIT - len(opening) - len(essentials) - 4)
    # The reason before the marker, the marker before the deny: a failed read never uses up the session's one refusal, and a deny without a marker would refuse every later edit.
    # A subagent shares its parent's session id and has a context of its own, so its agent id gets it a refusal of its own. The dot never survives clean(), so two ids can't join into a third.
    if first_time('.'.join(filter(None, [session, clean(event.get('agent_id'))]))):
        print(json.dumps({'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'deny',
            'permissionDecisionReason': f'{opening}\n\n{bar}\n\n{essentials}',
        }}))


try:
    main()
except Exception:
    sys.exit(0)
