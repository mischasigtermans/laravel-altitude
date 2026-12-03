import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

KEYWORDS = {'if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{', 'time', 'nohup'}
RUNNERS = {'nice', 'timeout', 'xargs', 'npx', 'pnpx', 'bunx'}
HEREDOC = re.compile(r'(?<!<)<<(?!<)-?\s*([\'"]?)([A-Za-z_]\w*)\1')
ANSI_C = re.compile(r"\$'((?:[^'\\]|\\.)*)'")
COMMIT_LINE = re.compile(r'\bgit\b.*\bcommit\b')
TEMP_ROOTS = ('/tmp', '/private/tmp', '/var/folders', '/private/var/folders')
# Short commit flags that take a value: a group like -nm stops reading flags at the m. -u and -S
# only take one attached (-uno, -S<keyid>), so they never consume the next argument.
COMMIT_VALUE_FLAGS = set('mFcCt')
COMMIT_ATTACHED_FLAGS = set('uS')
COMMIT_LONG_VALUES = {'--message', '--file', '--author', '--date', '--trailer'}
# Only a trailer line counts, so a subject that names Co-Authored-By still passes.
TRAILER = re.compile(r'^\s*(co-authored-by|signed-off-by)\s*:', re.I | re.M)
# Amp links a commit to its thread with this trailer, and the user's own rules ask for it.
ALLOWED_TRAILERS = {'amp-thread-id'}
# Any of these makes git tag list or verify, so a name after it is a pattern or a tag to read.
TAG_READS = re.compile(r'-l|--list|-n\d*|--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|-v|--verify')
INIT_VALUES = {'-b', '--initial-branch', '--template', '--separate-git-dir', '--object-format', '--ref-format'}
CLONE_VALUES = {'-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able',
                '--template', '-u', '--upload-pack', '--separate-git-dir', '-j', '--jobs', '--filter', '--shallow-since',
                '--shallow-exclude', '--server-option', '--bundle-uri', '--revision', '--ref-format'}
PINT_VALUES = {'--preset', '--config', '--format', '--output-to-file', '--output-format', '--cache-file', '--diff'}
PUSH_VALUES = {'--repo', '-o', '--push-option', '--receive-pack', '--exec'}
PRETTIER_VALUES = {'--config', '--ignore-path', '--plugin', '--parser', '--log-level', '--cache-location', '--stdin-filepath'}

# Each reason gives the fix first, as something the agent can run, then why. main() puts the refused command before it.
NO_VERIFY = 'Run it again without --no-verify or -n, and fix what the hook reports. Git hooks stay on.'
HOOKS_PATH = 'Run it again without setting core.hooksPath, and fix what the hook reports. Git hooks stay on.'
ADD_ALL = ('Stage the files you changed by path: `git add <paths>`, picked from `git status --short`. '
           'git add -A and git add . sweep in changes that are not part of this work.')
COMMIT_ALL = ('Stage by path, then commit by path: `git commit -- <paths>` with your message. '
              'git commit -a sweeps in every change in the tree.')
TRAILERS = ('Commit again with the same message, minus the trailer lines (Co-Authored-By, Signed-off-by) and without '
            '--signoff or --trailer. Commit messages carry no trailer; Amp-Thread-ID is the one exception.')
TAGS = "Ask the user before you create, move or delete a tag, and run it once they say yes. Listing tags needs no one's word."
UNREADABLE = ("Altitude's guard could not read this command, and it names something the guard checks. "
              'Split it into simpler commands and run them one by one.')
GUARDED = re.compile(r'\bgit\s+(add|commit|tag|push)\b|\b(pkill|killall|pint|prettier)\b')
KILL_BY_NAME = "Stop the process you started by its PID: `kill <pid>`. pkill and killall by name also stop other sessions' processes."
FORMAT_ALL = ('Format the files you changed, by path: `vendor/bin/pint <files>` or `prettier --write <files>`. '
              'A run over the whole tree or --dirty rewrites work that is not yours.')
PINT_BLADE = ('Run Pint on PHP files only, without --blade: `vendor/bin/pint <files>`. The Blade formatter moves whitespace '
              'around {{ }} and directives and changes the rendered text.')
HERD_SECURE = ('Ask the user to secure the site in the Herd app. herd secure from a session has no keychain access: it writes '
               'an Nginx config for a certificate that never exists, and every .test site goes down.')


def delivery(branch, source):
    return (f'Push a branch and open a pull request instead: `git push -u origin <branch>`, then `gh pr create`. '
            f'Delivery is pr for this work (set in {source}), so nothing goes straight to {branch}. '
            'If the user asked for this push, tell them delivery says pr; they change it in altitude.json or the account.')


def without_heredocs(command):
    """Drop heredoc bodies: they are data for the command that reads them, unless that command is a shell.

    A body is only dropped when its closing word appears on a later line, so `<<` in a string or in
    arithmetic never hides the commands that follow it.
    """
    lines = command.split('\n')
    kept, index = [], 0
    while index < len(lines):
        line = lines[index]
        kept.append(line)
        index += 1
        opened = HEREDOC.search(line)
        if not opened:
            continue
        closing = next((later for later in range(index, len(lines)) if lines[later].strip() == opened.group(2)), None)
        if closing is None:
            continue
        if re.search(r'(^|[\s;&|/])(bash|sh|zsh)\s', line[:opened.start()] + ' '):
            kept.extend(lines[index:closing])
        index = closing + 1
    return '\n'.join(kept)


def ansi_c(body):
    return re.sub(r'\\(.)', lambda escape: {'n': '\n', 't': '\t'}.get(escape.group(1), escape.group(1)), body)


def readable(text):
    """The command as shlex can read it, quoted the way the shell quotes it.

    Outside quotes, each $'...' becomes the plain quoted word bash makes of it, on one line, and a # that starts a
    word drops the rest of its line: shlex reads neither. Inside quotes both are ordinary characters. A backslash
    before a newline joins the lines. `...` becomes $(...), and a double quote closes before $(...) or `...` and
    opens again after it, so the command inside is read as one.
    """
    # Each open substitution: what closes it, the quote it was opened in, and the parentheses open inside it.
    kept, quote, index, word_starts, subs = [], None, 0, True, []
    while index < len(text):
        char = text[index]
        ansi = quote is None and ANSI_C.match(text, index)
        if ansi:
            kept.append(shlex.quote(ansi_c(ansi.group(1)).replace('\n', ' ')))
            index, word_starts = ansi.end(), False
            continue
        if char == '\\' and quote != "'":
            if text[index + 1:index + 2] != '\n':
                kept.append(text[index:index + 2])
                word_starts = False
            index += 2
            continue
        if char == '`' and quote != "'":
            if subs and subs[-1][0] == '`' and quote is None:
                quote = subs.pop()[1]
                kept.append(')' + (quote or ''))
            else:
                kept.append((quote or '') + '$(')
                subs.append(['`', quote, 0])
                quote = None
            index, word_starts = index + 1, quote is None
            continue
        if quote == '"' and text.startswith('$(', index):
            kept.append('"$(')
            subs.append([')', quote, 0])
            quote, index, word_starts = None, index + 2, True
            continue
        if quote is None and subs and subs[-1][0] == ')' and char in '()':
            if char == '(' or subs[-1][2]:
                subs[-1][2] += 1 if char == '(' else -1
            else:
                quote = subs.pop()[1]
                kept.append(')' + quote)
                index, word_starts = index + 1, False
                continue
        if quote:
            quote = None if char == quote else quote
        elif char in '\'"':
            quote = char
        elif char == '#' and word_starts:
            end = text.find('\n', index)
            index = len(text) if end < 0 else end
            continue
        kept.append(char)
        index += 1
        word_starts = quote is None and char in ' \t\n;&|()'
    return ''.join(kept)


def segments(command):
    """Each simple command with the separator that ends it."""
    lexer = shlex.shlex(readable(without_heredocs(command)), posix=True, punctuation_chars=';\n&|()')
    lexer.whitespace = ' \t\r'
    lexer.commenters = ''
    lexer.whitespace_split = True
    segment = []
    for token in lexer:
        if token and set(token) <= set(';\n&|()'):
            yield segment, token
            segment = []
        else:
            segment.append(token)
    yield segment, ''


def executable(segment):
    """Unwrap common launchers without treating ordinary arguments as commands."""
    args = list(segment)
    while args:
        if re.match(r'^[A-Za-z_][A-Za-z_0-9]*=', args[0]):
            args.pop(0)
            continue
        name = os.path.basename(args[0])
        if name in ('command', 'exec', 'env', 'sudo'):
            args.pop(0)
            while args and args[0].startswith('-'):
                flag = args.pop(0)
                if flag in ('-u', '-g', '--user', '--group', '--unset') and args:
                    args.pop(0)
            continue
        if name in KEYWORDS:
            args.pop(0)
            continue
        if name in RUNNERS:
            args.pop(0)
            while args and (args[0].startswith('-') or re.fullmatch(r'\d+(\.\d+)?[smhd]?', args[0])):
                args.pop(0)
            continue
        if name in ('pnpm', 'yarn') or name == 'bun' and args[1:2] == ['x']:
            del args[:2 if name == 'bun' else 1]
            if name != 'bun' and args and args[0] in ('exec', 'dlx'):
                args.pop(0)
            while args and args[0].startswith('-'):
                args.pop(0)
            continue
        if name == 'php' and len(args) > 1 and not args[1].startswith('-'):
            args.pop(0)
            continue
        return name, args[1:]
    return '', []


def answered(qid, option):
    """Whether the user picked this option in setup's question bank, read from the state skills/setup/user.py writes.

    The folder resolves as user.py resolves it, where an empty ALTITUDE_HOME is refused. A missing or unreadable
    file is no answer, so the refusal stands.
    """
    home = os.environ.get('ALTITUDE_HOME')
    if home == '':
        return False
    folder = Path(home or os.environ.get('CLAUDE_CONFIG_DIR') or Path.home() / '.claude').expanduser()
    try:
        answer = json.loads((folder / 'altitude' / 'user.json').read_text(encoding='utf-8'))['answers'][qid]
        return answer == {'option': option}
    except Exception:
        return False


def trailer_keys(flags, rest, messages):
    keys = {key.lower() for text in (*rest, *messages) for key in TRAILER.findall(text)}
    values = [arg.split('=', 1)[1] for arg in rest if arg.startswith('--trailer=')]
    values += [rest[index + 1] for index, arg in enumerate(rest[:-1]) if arg == '--trailer']
    keys |= {re.split(r'[:=]', value, maxsplit=1)[0].strip().lower() for value in values}
    if flags & {'-s', '--signoff'}:
        keys.add('signed-off-by')
    return keys - ALLOWED_TRAILERS


def commit_messages(command):
    """Message text segments() can't show a git commit: heredoc bodies it drops and $'...' words it puts on one line.

    The first list holds what stands on a git commit's own line; the second every heredoc body in the command, which
    a commit reading its message from a file or stdin (-F) may have been given through cat or a file.
    """
    lines, own, bodies = command.split('\n'), [], []
    for index, line in enumerate(lines):
        opened = HEREDOC.search(line)
        closing = opened and next((later for later in range(index + 1, len(lines)) if lines[later].strip() == opened.group(2)), None)
        if closing:
            bodies.append('\n'.join(lines[index + 1:closing]))
            if COMMIT_LINE.search(line[:opened.start()]):
                own.append(bodies[-1])
        own += [ansi_c(word.group(1)) for word in ANSI_C.finditer(line) if COMMIT_LINE.search(line[:word.start()])]
    return own, bodies


def inside(folder, root):
    return folder == root or folder.startswith(root + '/')


def temporary(folder):
    tmpdir = os.environ.get('TMPDIR', '').rstrip('/')
    roots = [*TEMP_ROOTS] + ([tmpdir] if tmpdir and not inside(os.path.expanduser('~'), tmpdir) else [])
    return bool(folder) and any(inside(folder, root) for root in roots)


def created_folder(sub, rest):
    """The folder git init or git clone makes, as the word the command gives it, or None for another subcommand."""
    values = {'init': INIT_VALUES, 'clone': CLONE_VALUES}.get(sub)
    if values is None:
        return None
    words, args = [], iter(rest)
    for arg in args:
        if arg in values:
            next(args, None)
        elif not arg.startswith('-'):
            words.append(arg)
    if sub == 'init':
        return words[0] if words else '.'
    if len(words) > 1:
        return words[1]
    return re.sub(r'(\.git)?/*$', '', re.split(r'[/:]', words[0].rstrip('/'))[-1]) if words else None


class Place:
    """Where each segment's git runs, followed through the command, to tell a throwaway repository from shared work.

    Staging everything is safe in a repository the command made itself, into a private index, or in a temp folder.
    """

    def __init__(self, cwd):
        self.folder = os.path.normpath(cwd) if isinstance(cwd, str) and os.path.isabs(cwd) else None
        self.variables, self.made, self.private_index = {}, set(), False

    def saved(self):
        return self.folder, dict(self.variables), set(self.made), self.private_index

    def restore(self, state):
        self.folder, self.variables, self.made, self.private_index = state

    def copy(self):
        place = Place(None)
        place.restore(self.saved())
        return place

    def expand(self, word):
        values = {**self.variables, 'HOME': os.path.expanduser('~')}
        names = re.findall(r'\$\{?([A-Za-z_]\w*)\}?', word)
        if word.count('$') != len(names) or any(values.get(name) is None for name in names):
            return None
        return os.path.expanduser(re.sub(r'\$\{?([A-Za-z_]\w*)\}?', lambda name: values[name.group(1)], word))

    def join(self, word, base):
        path = self.expand(word)
        if path is None or not (os.path.isabs(path) or base):
            return None
        return os.path.normpath(os.path.join(base or '', path))

    def git_folder(self, folders):
        folder = self.folder
        for word in folders:
            folder = self.join(word, folder)
        return folder

    def throwaway(self, segment, folders, locations):
        """Staging everything here touches no shared work: a private index, or every place git reads and writes is scratch.

        --git-dir, --work-tree, GIT_DIR and GIT_WORK_TREE can point git at a project from a temp folder, so each one
        given has to resolve to scratch itself.
        """
        prefix = segment[:next((n for n, token in enumerate(segment) if os.path.basename(token) == 'git'), 0)]
        if self.private_index or any(token.startswith('GIT_INDEX_FILE=') for token in prefix):
            return True
        folder = self.git_folder(folders)
        named = dict(locations)
        for key in ('GIT_DIR', 'GIT_WORK_TREE'):
            assigned = [token.split('=', 1)[1] for token in prefix if token.startswith(key + '=')]
            if assigned:
                named[key] = assigned[-1]
            elif key in self.variables:
                named[key] = self.variables[key]
            elif os.environ.get(key):
                named[key] = os.environ[key]
        if named:
            return all(value is not None and self.scratch(self.join(value, folder)) for value in named.values())
        return self.scratch(folder)

    def scratch(self, folder):
        return temporary(folder) or bool(folder) and any(self.in_made(folder, made) for made in self.made)

    @staticmethod
    def in_made(folder, made):
        """Inside the new repository, with no existing repository between: git uses the nearest .git."""
        if not inside(folder, made):
            return False
        while folder != made:
            if os.path.exists(os.path.join(folder, '.git')):
                return False
            folder = os.path.dirname(folder)
        return True

    def follow(self, segment, name, args):
        words = args if name == 'export' else segment if not name else []
        for key, value in (word.split('=', 1) for word in words if re.match(r'^[A-Za-z_]\w*=', word)):
            self.variables[key] = self.expand(value)
            if name == 'export' and key == 'GIT_INDEX_FILE':
                self.private_index = True
        if name == 'unset' and 'GIT_INDEX_FILE' in args:
            self.private_index = False
        if name == 'cd':
            self.folder = self.join(args[0], self.folder) if args and args[0] != '-' else None
        if name == 'git':
            _, folders, sub, rest = git_parts(args)
            word = created_folder(sub, rest)
            path = self.join(word, self.git_folder(folders)) if word else None
            if path and not os.path.exists(os.path.join(path, '.git')):
                self.made.add(path)


def commit_flags(rest):
    """The options before --: long ones by name, short groups split into single flags."""
    flags, args = set(), iter(rest)
    for arg in args:
        if arg == '--':
            break
        if arg.startswith('--'):
            flags.add(arg.split('=', 1)[0])
            if arg in COMMIT_LONG_VALUES:
                next(args, None)
        elif arg.startswith('-'):
            for position, flag in enumerate(arg[1:], 2):
                flags.add('-' + flag)
                if flag in COMMIT_ATTACHED_FLAGS:
                    break
                if flag in COMMIT_VALUE_FLAGS:
                    if position == len(arg):
                        next(args, None)
                    break
    return flags


def stages_everything(rest):
    short = {flag for arg in rest if re.fullmatch(r'-[A-Za-z]+', arg) for flag in arg[1:]}
    if short & {'n', 'N'} or {'--dry-run', '--intent-to-add'} & set(rest):
        return False
    paths = [arg for arg in rest if not arg.startswith('-')]
    return ('A' in short or '--all' in rest or any(path in ('.', './', ':/', '*') for path in paths)
            or ('u' in short or '--update' in rest) and not paths)


def reads_stdin(rest):
    return any(arg in ('-F-', '--file=-') or arg in ('-F', '--file') and rest[n + 1:n + 2] == ['-'] for n, arg in enumerate(rest))


def paths(args, values):
    """The arguments a formatter would take as files or folders, leaving out option values and the whole tree."""
    found, args = [], iter(args)
    for arg in args:
        redirect = re.fullmatch(r'\d*(>>?|<|&>)(.*)', arg)
        if arg in values or redirect and not redirect.group(2):
            next(args, None)
        elif redirect:
            continue
        elif not arg.startswith('-') and arg not in ('.', './'):
            found.append(arg)
    return found


def formats_everything(name, args):
    if {'--help', '-h', '--version'} & set(args):
        return False
    if name == 'pint':
        return not {'--test', '-V'} & set(args) and ('--dirty' in args or not paths(args, PINT_VALUES))
    if name.split('@')[0] == 'prettier':
        if '-v' in args:
            return False
        writes = {'--write', '-w'} & set(args) and not {'--check', '-c', '--list-different', '-l'} & set(args)
        return bool(writes) and not paths(args, PRETTIER_VALUES)
    return False


def shell_script(args):
    """The command string of sh, bash or zsh -c, also inside a flag group such as -lc."""
    args = iter(args)
    for arg in args:
        if arg in ('-o', '+o'):
            next(args, None)
        elif re.fullmatch(r'-[A-Za-z]*c[A-Za-z]*', arg):
            return next(args, None)
        elif not arg.startswith(('-', '+')):
            return None
    return None


def writes_tag(rest):
    names = [arg.split('=', 1)[0] for arg in rest]
    if any(name in ('-d', '--delete') for name in names):
        return True
    if any(TAG_READS.fullmatch(name) for name in names):
        return False
    return any(not arg.startswith('-') for arg in rest)


def git_parts(args):
    """Git's own options, the folders its -C options name, the subcommand and its arguments."""
    options, folders, i = [], [], 0
    while i < len(args) and args[i].startswith('-'):
        if args[i] in ('-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--exec-path'):
            value = args[i + 1] if i + 1 < len(args) else ''
            options.append(value)
            if args[i] == '-C':
                folders.append(value)
            i += 2
        else:
            options.append(args[i].split('=', 1)[1] if args[i].startswith('--config-env=') else '')
            i += 1
    return options, folders, args[i] if i < len(args) else None, args[i + 1:]


def git_locations(args):
    """The repository and work tree git's own --git-dir and --work-tree options name, before the subcommand."""
    found, i = {}, 0
    while i < len(args) and args[i].startswith('-'):
        name, _, attached = args[i].partition('=')
        if name in ('--git-dir', '--work-tree'):
            found[name] = attached if attached else (args[i + 1] if i + 1 < len(args) else '')
        i += 1 if attached or args[i] not in ('-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--exec-path') else 2
    return found


def git(folder, *args):
    """Git's answer in folder, or None. An exported GIT_DIR or GIT_WORK_TREE would make every folder answer as one repository."""
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    try:
        result = subprocess.run(['git', '-C', folder, *args], capture_output=True, text=True, timeout=5, env=env)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip() if result.returncode == 0 else None


def setting_files(root):
    """altitude.json in the project's root, then the user's, then the old project file, then the old Claude config one."""
    user = Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config') / 'altitude' / 'altitude.json'
    altitude = os.environ.get('ALTITUDE_HOME')
    claude = None if altitude == '' else Path(altitude or os.environ.get('CLAUDE_CONFIG_DIR') or Path.home() / '.claude').expanduser()
    files = [root and Path(root) / 'altitude.json', user, root and Path(root) / '.claude' / 'altitude.json', claude and claude / 'altitude.json']
    return [file for file in files if file]


def delivery_setting(folder):
    root = (git(folder, 'rev-parse', '--show-toplevel') or folder) if folder else None
    for file in setting_files(root):
        try:
            value = json.loads(file.read_text(encoding='utf-8')).get('delivery')
        except Exception:
            continue
        if value in ('pr', 'main'):
            return value, str(file)
    return None, None


def default_branch(repo):
    head = git(repo, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')
    if head:
        return head.split('/', 1)[-1]
    for name in ('main', 'master'):
        if git(repo, 'rev-parse', '--verify', '--quiet', f'refs/remotes/origin/{name}') is not None \
                or git(repo, 'rev-parse', '--verify', '--quiet', f'refs/heads/{name}') is not None:
            return name
    return None


def push_targets(rest, current):
    """The branches a git push writes to, or 'all' for --all and --mirror. An unknown current branch counts as none."""
    positional, args = [], iter(rest)
    for arg in args:
        if arg in ('--all', '--branches', '--mirror'):
            return 'all'
        if arg in ('-d', '--delete'):
            return []
        if arg in PUSH_VALUES:
            next(args, None)
        elif not arg.startswith('-'):
            positional.append(arg)
    refspecs = positional[1:]
    if not refspecs:
        return [current] if current else []
    targets, specs = [], iter(refspecs)
    for spec in specs:
        if spec == 'tag':
            next(specs, None)
            continue
        spec = spec.lstrip('+')
        source, _, target = spec.partition(':') if ':' in spec else (spec, '', spec)
        if not target:
            continue
        branch = current if target in ('HEAD', '@') or (':' not in spec and source in ('HEAD', '@')) else target
        if branch:
            targets.append(re.sub(r'^refs/heads/', '', branch))
    return targets


def push_violation(rest, folder):
    """With delivery pr, a push to the default branch is refused."""
    if '--tags' in rest and not any(not arg.startswith('-') for arg in rest):
        return None
    value, source = delivery_setting(folder)
    if value != 'pr':
        return None
    repo = git(folder, 'rev-parse', '--show-toplevel') if folder else None
    defaults = [default_branch(repo) or 'main'] if repo else ['main', 'master']
    current = git(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD') if repo else None
    targets = push_targets(rest, current)
    hit = defaults[0] if targets == 'all' else next((branch for branch in targets if branch in defaults), None)
    return delivery(hit, source) if hit else None


def git_violation(args, messages, place, segment, piped):
    options, folders, sub, rest = git_parts(args)
    # Git config keys are case-insensitive.
    if any(o.lower().startswith('core.hookspath') for o in options):
        return HOOKS_PATH
    if sub is None:
        return None
    if sub == 'config' and any(a.lower() == 'core.hookspath' and rest[n + 1:n + 2] and not rest[n + 1].startswith('-')
                               for n, a in enumerate(rest)):
        return HOOKS_PATH
    # Git accepts any unambiguous abbreviation of a long option, so --no-ver is --no-verify.
    if sub in ('commit', 'push', 'merge', 'rebase') and any(len(a) >= 6 and '--no-verify'.startswith(a) for a in rest):
        return NO_VERIFY
    def may_sweep():
        return place.throwaway(segment, folders, git_locations(args)) or answered('git.staging', 'everything')

    if sub == 'add' and stages_everything(rest) and not may_sweep():
        return ADD_ALL
    if sub == 'commit':
        flags = commit_flags(rest)
        if '-n' in flags:
            return NO_VERIFY
        if ('-a' in flags or '--all' in flags) and not may_sweep():
            return COMMIT_ALL
        own, bodies = messages
        read = [*own, *(bodies if flags & {'-F', '--file'} else []), *([piped] if piped and reads_stdin(rest) else [])]
        keys = trailer_keys(flags, rest, read)
        if answered('git.trailers', 'co_author'):
            keys.discard('co-authored-by')
        if keys:
            return TRAILERS
    if sub == 'tag' and writes_tag(rest):
        return TAGS
    if sub == 'push':
        return push_violation(rest, place.git_folder(folders))
    return None


def sets_hooks_path(name, args, segment):
    """An assignment before the command, or one export declares, that sets core.hooksPath through git's environment."""
    words = segment[:len(segment) - len(args) - 1] if name else segment
    if name in ('export', 'declare', 'typeset', 'readonly', 'local'):
        words = [*words, *args]
    for word in words:
        key, _, value = word.partition('=')
        if re.fullmatch(r'GIT_CONFIG_KEY_\d+', key) and value.strip().lower() == 'core.hookspath' \
                or key == 'GIT_CONFIG_PARAMETERS' and 'core.hookspath' in value.lower():
            return True
    return False


def violation(name, args, messages, place, segment, piped):
    if sets_hooks_path(name, args, segment):
        return HOOKS_PATH
    if name == 'git':
        return git_violation(args, messages, place, segment, piped)
    if name in ('sh', 'bash', 'zsh'):
        script = shell_script(args)
        return check(script, place.copy()) if script else None
    if name == 'pint' and '--blade' in args:
        return PINT_BLADE
    if name == 'herd' and args[:1] == ['secure']:
        return HERD_SECURE
    if (name == 'killall' and not (args and set(args) <= {'-l', '--list'})
            or name == 'pkill' and not any(arg.startswith(('-P', '--parent')) for arg in args)):
        return KILL_BY_NAME
    fed_by_xargs = any(os.path.basename(token) == 'xargs' for token in segment)
    if not fed_by_xargs and formats_everything(name, args) and not answered('code.formatting', 'none'):
        return FORMAT_ALL
    return None


def pid_source(name, args):
    """pgrep, pidof or lsof -t: PIDs found by a name, a pattern or a port. pgrep -P names a parent's children."""
    if name in ('pgrep', 'pidof'):
        return not any(arg.startswith(('-P', '--parent')) for arg in args)
    return name == 'lsof' and any(re.fullmatch(r'-[A-Za-z]*t[A-Za-z]*(:\S*)?', arg) for arg in args)


def signals(name, args):
    """A kill that sends a signal: kill -0 only checks a process exists, and -l and -L list signal names."""
    zero = any(arg in ('-s', '--signal') and args[n + 1:n + 2] == ['0'] for n, arg in enumerate(args))
    return name == 'kill' and not zero and not {'-0', '-l', '-L'} & set(args)


def found_pids(arg, pid_variables):
    """A kill argument holding PIDs one of those found: a variable set from one."""
    variable = re.fullmatch(r'\$\{?([A-Za-z_]\w*)\}?', arg)
    return bool(variable and variable.group(1) in pid_variables)


def check(command, place):
    """The first refusal in a command and the words it refuses, following its folder through cd, subshells and pipes."""
    messages, subshells, piped = commit_messages(command), [], None
    pid_variables, opener, pids_piped = set(), None, False
    for segment, separator in segments(command):
        name, args = executable(segment)
        if signals(name, args) and (pids_piped or any(found_pids(arg, pid_variables) for arg in args)):
            return KILL_BY_NAME, segment
        if opener and pid_source(name, args):
            if signals(*executable(opener)):
                return KILL_BY_NAME, opener + segment
            assigned = re.fullmatch(r'([A-Za-z_]\w*)=\$', opener[-1])
            if assigned:
                pid_variables.add(assigned.group(1))
        found = violation(name, args, messages, place, segment, piped)
        if found:
            # A shell's -c script was checked as a command of its own and names its own words.
            return found if isinstance(found, tuple) else (found, segment)
        place.follow(segment, name, args)
        printed = [ansi_c(arg) for arg in args if not re.fullmatch(r'-[neE]+', arg)]
        piped = '\n'.join(printed) if separator == '|' and name in ('printf', 'echo') else None
        pids_piped = separator == '|' and pid_source(name, args)
        opener = segment if separator.startswith('(') and segment and segment[-1].endswith('$') else None
        for char in separator:
            if char == '(':
                subshells.append(place.saved())
            elif char == ')' and subshells:
                place.restore(subshells.pop())
    return None


def refusal(reason, words, ask):
    """The reason as a prompt: what was refused, in the agent's own words, then the fix."""
    shown = ' '.join(' '.join(words).split())
    shown = shown if len(shown) <= 120 else shown[:119] + '…'
    label = "Needs the user's word" if ask else 'Refused'
    return f'{label}: `{shown}`. {reason}' if shown else f'{label}. {reason}'


def main():
    event = json.load(sys.stdin)
    command = event.get('tool_input', {}).get('command', '')
    try:
        found = check(command, Place(event.get('cwd')))
    except ValueError:
        # The hook never blocks by its own failure, but a command it can't read that names a checked command goes to the user.
        found = (UNREADABLE, [command]) if GUARDED.search(command) else None
    if found:
        reason, words = found
        # A tag the user asked for has to stay possible, so it goes to them instead of being refused.
        ask = reason in (TAGS, UNREADABLE)
        print(json.dumps({'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'ask' if ask else 'deny',
            'permissionDecisionReason': refusal(reason, words, ask),
        }}))


try:
    main()
except Exception:
    sys.exit(0)
