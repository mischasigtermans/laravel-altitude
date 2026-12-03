import type { PluginAPI } from '@ampcode/plugin'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, relative } from 'node:path'

export const description =
	"Altitude's hooks for Amp: refuses git and shell commands that sweep in other work or skip hooks, guards lint config, hands over the UI bar before the first UI edit, runs the project's Pint and PHPStan, and loads the working rules and USER."

// One file, so `amp plugins add <url>` installs all of it. Five parts, each the Amp form of a hook in
// plugins/claude-code/hooks: guard, config-protect, ui, format and context. The guard is a port of guard.py and
// runs the same cases (plugins/tests/guard-cases.jsonl).

// ---------------------------------------------------------------------------------------------------------------
// Settings: altitude.json in the project's root, then the user's, then the old project file, then the old user file.

type Settings = Record<string, unknown>

function home() {
	return process.env.HOME || homedir()
}

function readJSON(path: string): Settings | null {
	try {
		const value = JSON.parse(readFileSync(path, 'utf8'))
		return value && typeof value === 'object' && !Array.isArray(value) ? value : null
	} catch {
		return null
	}
}

function userConfigFolder() {
	return join(process.env.XDG_CONFIG_HOME || join(home(), '.config'), 'altitude')
}

// The Claude config folder the skills and setup's user.py write to, as they resolve it.
function claudeFolder() {
	const altitude = process.env.ALTITUDE_HOME
	if (altitude === '') return null
	return expandHome(altitude || process.env.CLAUDE_CONFIG_DIR || join(home(), '.claude'))
}

export function settingFiles(root: string | null) {
	const claude = claudeFolder()
	return [
		root && join(root, 'altitude.json'),
		join(userConfigFolder(), 'altitude.json'),
		root && join(root, '.claude/altitude.json'),
		claude && join(claude, 'altitude.json'),
	].filter((path): path is string => Boolean(path))
}

// ---------------------------------------------------------------------------------------------------------------
// The guard: a port of plugins/claude-code/hooks/guard.py. Keep the two in step; both run the same cases.

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{', 'time', 'nohup'])
const RUNNERS = new Set(['nice', 'timeout', 'xargs', 'npx', 'pnpx', 'bunx'])
const HEREDOC = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_]\w*)\1/
const ANSI_C = /\$'((?:[^'\\]|\\.)*)'/y
const ANSI_C_ALL = /\$'((?:[^'\\]|\\.)*)'/g
const COMMIT_LINE = /\bgit\b.*\bcommit\b/
const TEMP_ROOTS = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
const COMMIT_VALUE_FLAGS = 'mFcCt'
const COMMIT_ATTACHED_FLAGS = 'uS'
const COMMIT_LONG_VALUES = new Set(['--message', '--file', '--author', '--date', '--trailer'])
const TRAILER = /^\s*(co-authored-by|signed-off-by)\s*:/gim
// Amp links a commit to its thread with this trailer, and the user's own rules ask for it.
const ALLOWED_TRAILERS = new Set(['amp-thread-id'])
const TAG_READS = /^(?:-l|--list|-n\d*|--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|-v|--verify)$/
const INIT_VALUES = new Set(['-b', '--initial-branch', '--template', '--separate-git-dir', '--object-format', '--ref-format'])
const CLONE_VALUES = new Set(['-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able',
	'--template', '-u', '--upload-pack', '--separate-git-dir', '-j', '--jobs', '--filter', '--shallow-since',
	'--shallow-exclude', '--server-option', '--bundle-uri', '--revision', '--ref-format'])
const PINT_VALUES = new Set(['--preset', '--config', '--format', '--output-to-file', '--output-format', '--cache-file', '--diff'])
const PRETTIER_VALUES = new Set(['--config', '--ignore-path', '--plugin', '--parser', '--log-level', '--cache-location', '--stdin-filepath'])
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--exec-path'])
const PUSH_VALUES = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec'])

// Each reason gives the fix first, as something the agent can run, then why. guardCommand puts the refused command before it.
export const NO_VERIFY = 'Run it again without --no-verify or -n, and fix what the hook reports. Git hooks stay on.'
export const HOOKS_PATH = 'Run it again without setting core.hooksPath, and fix what the hook reports. Git hooks stay on.'
export const ADD_ALL = 'Stage the files you changed by path: `git add <paths>`, picked from `git status --short`. '
	+ 'git add -A and git add . sweep in changes that are not part of this work.'
export const COMMIT_ALL = 'Stage by path, then commit by path: `git commit -- <paths>` with your message. '
	+ 'git commit -a sweeps in every change in the tree.'
export const TRAILERS = 'Commit again with the same message, minus the trailer lines (Co-Authored-By, Signed-off-by) and without '
	+ '--signoff or --trailer. Commit messages carry no trailer; Amp-Thread-ID is the one exception.'
export const TAGS = "Ask the user before you create, move or delete a tag, and run it once they say yes. Listing tags needs no one's word."
export const UNREADABLE = "Altitude's guard could not read this command, and it names something the guard checks. "
	+ 'Split it into simpler commands and run them one by one.'
const GUARDED = /\bgit\s+(add|commit|tag|push)\b|\b(pkill|killall|pint|prettier)\b/
export const KILL_BY_NAME = "Stop the process you started by its PID: `kill <pid>`. pkill and killall by name also stop other sessions' processes."
export const FORMAT_ALL = 'Format the files you changed, by path: `vendor/bin/pint <files>` or `prettier --write <files>`. '
	+ 'A run over the whole tree or --dirty rewrites work that is not yours.'
const PINT_BLADE = 'Run Pint on PHP files only, without --blade: `vendor/bin/pint <files>`. The Blade formatter moves whitespace '
	+ 'around {{ }} and directives and changes the rendered text.'
const HERD_SECURE = 'Ask the user to secure the site in the Herd app. herd secure from a session has no keychain access: it writes '
	+ 'an Nginx config for a certificate that never exists, and every .test site goes down.'

export function delivery(branch: string, source: string) {
	return 'Push a branch and open a pull request instead: `git push -u origin <branch>`, then `gh pr create`. '
		+ `Delivery is pr for this work (set in ${source}), so nothing goes straight to ${branch}. `
		+ 'If the user asked for this push, tell them delivery says pr; they change it in altitude.json or the account.'
}

class ShellSyntaxError extends Error {}

function expandHome(path: string) {
	return path === '~' || path.startsWith('~/') ? home() + path.slice(1) : path
}

function normpath(path: string) {
	const normal = normalize(path)
	return normal.length > 1 && normal.endsWith('/') ? normal.slice(0, -1) : normal
}

function joinPath(base: string, path: string) {
	return isAbsolute(path) ? path : join(base, path)
}

function exists(path: string) {
	try {
		lstatSync(path)
		return true
	} catch {
		return false
	}
}

/** A shell quoting of the word, as Python's shlex.quote makes it. */
function quote(word: string) {
	if (!word) return "''"
	if (/^[\w@%+=:,./-]+$/.test(word)) return word
	return `'${word.replace(/'/g, `'"'"'`)}'`
}

type Token = { value: string; punctuation: boolean }

/** Words the way Python's shlex reads them in POSIX mode with whitespace_split and the given punctuation characters. */
function* shellWords(text: string, punctuation: string, whitespace: string): Generator<Token> {
	let word = ''
	let inWord = false
	let i = 0
	const end = function* () {
		if (inWord) yield { value: word, punctuation: false }
		word = ''
		inWord = false
	}
	while (i < text.length) {
		const char = text[i]
		if (whitespace.includes(char)) {
			yield* end()
			i++
		} else if (punctuation.includes(char)) {
			yield* end()
			let run = ''
			while (i < text.length && punctuation.includes(text[i])) run += text[i++]
			yield { value: run, punctuation: true }
		} else if (char === "'") {
			const close = text.indexOf("'", i + 1)
			if (close < 0) throw new ShellSyntaxError('No closing quotation')
			word += text.slice(i + 1, close)
			inWord = true
			i = close + 1
		} else if (char === '"') {
			inWord = true
			i++
			for (;;) {
				if (i >= text.length) throw new ShellSyntaxError('No closing quotation')
				const inner = text[i]
				if (inner === '"') {
					i++
					break
				}
				if (inner === '\\' && (text[i + 1] === '"' || text[i + 1] === '\\')) {
					word += text[i + 1]
					i += 2
					continue
				}
				word += inner
				i++
			}
		} else if (char === '\\') {
			if (i + 1 >= text.length) throw new ShellSyntaxError('No escaped character')
			word += text[i + 1]
			inWord = true
			i += 2
		} else {
			word += char
			inWord = true
			i++
		}
	}
	yield* end()
}

/** Heredoc bodies are data for the command that reads them, unless that command is a shell. */
function withoutHeredocs(command: string) {
	const lines = command.split('\n')
	const kept: string[] = []
	let index = 0
	while (index < lines.length) {
		const line = lines[index]
		kept.push(line)
		index++
		const opened = HEREDOC.exec(line)
		if (!opened) continue
		let closing = -1
		for (let later = index; later < lines.length; later++) {
			if (lines[later].trim() === opened[2]) {
				closing = later
				break
			}
		}
		if (closing < 0) continue
		if (/(^|[\s;&|/])(bash|sh|zsh)\s/.test(line.slice(0, opened.index) + ' ')) kept.push(...lines.slice(index, closing))
		index = closing + 1
	}
	return kept.join('\n')
}

function ansiC(body: string) {
	return body.replace(/\\(.)/g, (_, char: string) => ({ n: '\n', t: '\t' } as Record<string, string>)[char] ?? char)
}

/**
 * The command as the word reader can read it: $'...' as a plain quoted word, comments dropped, a backslash before a
 * newline joining the lines, and `...` as $(...). A double quote closes before $(...) or `...` and opens again after it.
 */
function readable(text: string) {
	const kept: string[] = []
	let quoted: string | null = null
	let index = 0
	let wordStarts = true
	// Each open substitution: what closes it, the quote it was opened in, and the parentheses open inside it.
	const subs: { closer: string; quoted: string | null; depth: number }[] = []
	while (index < text.length) {
		const char = text[index]
		if (quoted === null) {
			ANSI_C.lastIndex = index
			const ansi = ANSI_C.exec(text)
			if (ansi) {
				kept.push(quote(ansiC(ansi[1]).replace(/\n/g, ' ')))
				index = ANSI_C.lastIndex
				wordStarts = false
				continue
			}
		}
		if (char === '\\' && quoted !== "'") {
			if (text[index + 1] !== '\n') {
				kept.push(text.slice(index, index + 2))
				wordStarts = false
			}
			index += 2
			continue
		}
		if (char === '`' && quoted !== "'") {
			if (subs.length && subs[subs.length - 1].closer === '`' && quoted === null) {
				quoted = subs.pop()!.quoted
				kept.push(')' + (quoted ?? ''))
			} else {
				kept.push((quoted ?? '') + '$(')
				subs.push({ closer: '`', quoted, depth: 0 })
				quoted = null
			}
			index++
			wordStarts = quoted === null
			continue
		}
		if (quoted === '"' && text.startsWith('$(', index)) {
			kept.push('"$(')
			subs.push({ closer: ')', quoted, depth: 0 })
			quoted = null
			index += 2
			wordStarts = true
			continue
		}
		const sub = subs[subs.length - 1]
		if (quoted === null && sub?.closer === ')' && (char === '(' || char === ')')) {
			if (char === '(' || sub.depth) {
				sub.depth += char === '(' ? 1 : -1
			} else {
				quoted = subs.pop()!.quoted
				kept.push(')' + quoted)
				index++
				wordStarts = false
				continue
			}
		}
		if (quoted) {
			if (char === quoted) quoted = null
		} else if (char === "'" || char === '"') {
			quoted = char
		} else if (char === '#' && wordStarts) {
			const end = text.indexOf('\n', index)
			index = end < 0 ? text.length : end
			continue
		}
		kept.push(char)
		index++
		wordStarts = quoted === null && ' \t\n;&|()'.includes(char)
	}
	return kept.join('')
}

/** Each simple command with the separator that ends it. */
function* segments(command: string): Generator<[string[], string]> {
	let segment: string[] = []
	for (const token of shellWords(readable(withoutHeredocs(command)), ';\n&|()', ' \t\r')) {
		if (token.punctuation) {
			yield [segment, token.value]
			segment = []
		} else {
			segment.push(token.value)
		}
	}
	yield [segment, '']
}

/** Unwrap common launchers without treating ordinary arguments as commands. */
function executable(segment: string[]): [string, string[]] {
	const args = [...segment]
	while (args.length) {
		if (/^[A-Za-z_][A-Za-z_0-9]*=/.test(args[0])) {
			args.shift()
			continue
		}
		const name = basename(args[0])
		if (['command', 'exec', 'env', 'sudo'].includes(name)) {
			args.shift()
			while (args.length && args[0].startsWith('-')) {
				const flag = args.shift()!
				if (['-u', '-g', '--user', '--group', '--unset'].includes(flag) && args.length) args.shift()
			}
			continue
		}
		if (KEYWORDS.has(name)) {
			args.shift()
			continue
		}
		if (RUNNERS.has(name)) {
			args.shift()
			while (args.length && (args[0].startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(args[0]))) args.shift()
			continue
		}
		if (name === 'pnpm' || name === 'yarn' || (name === 'bun' && args[1] === 'x')) {
			args.splice(0, name === 'bun' ? 2 : 1)
			if (name !== 'bun' && args.length && (args[0] === 'exec' || args[0] === 'dlx')) args.shift()
			while (args.length && args[0].startsWith('-')) args.shift()
			continue
		}
		if (name === 'php' && args.length > 1 && !args[1].startsWith('-')) {
			args.shift()
			continue
		}
		return [name, args.slice(1)]
	}
	return ['', []]
}

/** Whether the user picked this option in setup's question bank, read from the state setup's user.py writes. */
function answered(qid: string, option: string) {
	const folder = claudeFolder()
	if (!folder) return false
	try {
		const answer = JSON.parse(readFileSync(join(folder, 'altitude', 'user.json'), 'utf8')).answers[qid]
		return answer !== null && typeof answer === 'object' && !Array.isArray(answer)
			&& Object.keys(answer).length === 1 && answer.option === option
	} catch {
		return false
	}
}

function trailerKeys(flags: Set<string>, rest: string[], messages: string[]) {
	const keys = new Set<string>()
	for (const text of [...rest, ...messages]) for (const match of text.matchAll(TRAILER)) keys.add(match[1].toLowerCase())
	const values = rest.filter((arg) => arg.startsWith('--trailer=')).map((arg) => arg.split('=').slice(1).join('='))
	rest.slice(0, -1).forEach((arg, index) => arg === '--trailer' && values.push(rest[index + 1]))
	for (const value of values) keys.add(value.split(/[:=]/)[0].trim().toLowerCase())
	if (flags.has('-s') || flags.has('--signoff')) keys.add('signed-off-by')
	for (const key of ALLOWED_TRAILERS) keys.delete(key)
	return keys
}

/** Message text the word reader can't show a git commit: heredoc bodies it drops and $'...' words. */
function commitMessages(command: string): [string[], string[]] {
	const lines = command.split('\n')
	const own: string[] = []
	const bodies: string[] = []
	lines.forEach((line, index) => {
		const opened = HEREDOC.exec(line)
		let closing = -1
		if (opened) {
			for (let later = index + 1; later < lines.length; later++) {
				if (lines[later].trim() === opened[2]) {
					closing = later
					break
				}
			}
		}
		if (opened && closing > 0) {
			bodies.push(lines.slice(index + 1, closing).join('\n'))
			if (COMMIT_LINE.test(line.slice(0, opened.index))) own.push(bodies[bodies.length - 1])
		}
		for (const word of line.matchAll(ANSI_C_ALL)) {
			if (COMMIT_LINE.test(line.slice(0, word.index))) own.push(ansiC(word[1]))
		}
	})
	return [own, bodies]
}

function inside(folder: string, root: string) {
	return folder === root || folder.startsWith(root + '/')
}

function temporary(folder: string | null) {
	const tmpdir = (process.env.TMPDIR ?? '').replace(/\/+$/, '')
	const roots = [...TEMP_ROOTS, ...(tmpdir && !inside(home(), tmpdir) ? [tmpdir] : [])]
	return Boolean(folder) && roots.some((root) => inside(folder!, root))
}

/** The folder git init or git clone makes, as the word the command gives it, or null for another subcommand. */
function createdFolder(sub: string | null, rest: string[]) {
	const values = sub === 'init' ? INIT_VALUES : sub === 'clone' ? CLONE_VALUES : null
	if (!values) return null
	const words: string[] = []
	for (let i = 0; i < rest.length; i++) {
		if (values.has(rest[i])) i++
		else if (!rest[i].startsWith('-')) words.push(rest[i])
	}
	if (sub === 'init') return words[0] ?? '.'
	if (words.length > 1) return words[1]
	if (!words.length) return null
	const last = words[0].replace(/\/+$/, '').split(/[/:]/).pop()!
	return last.replace(/(\.git)?\/*$/, '')
}

type PlaceState = [string | null, Map<string, string | null>, Set<string>, boolean]

/** Where each segment's git runs, followed through the command, to tell a throwaway repository from shared work. */
class Place {
	folder: string | null
	variables = new Map<string, string | null>()
	made = new Set<string>()
	privateIndex = false

	constructor(cwd: unknown) {
		this.folder = typeof cwd === 'string' && isAbsolute(cwd) ? normpath(cwd) : null
	}

	saved(): PlaceState {
		return [this.folder, new Map(this.variables), new Set(this.made), this.privateIndex]
	}

	restore([folder, variables, made, privateIndex]: PlaceState) {
		this.folder = folder
		this.variables = variables
		this.made = made
		this.privateIndex = privateIndex
	}

	copy() {
		const place = new Place(null)
		place.restore(this.saved())
		return place
	}

	expand(word: string) {
		const values = new Map([...this.variables, ['HOME', home()]])
		const names = [...word.matchAll(/\$\{?([A-Za-z_]\w*)\}?/g)].map((match) => match[1])
		if ((word.match(/\$/g) ?? []).length !== names.length || names.some((name) => values.get(name) == null)) return null
		return expandHome(word.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (_, name: string) => values.get(name)!))
	}

	join(word: string, base: string | null) {
		const path = this.expand(word)
		if (path === null || !(isAbsolute(path) || base)) return null
		return normpath(joinPath(base ?? '', path))
	}

	gitFolder(folders: string[]) {
		let folder = this.folder
		for (const word of folders) folder = this.join(word, folder)
		return folder
	}

	/** Staging everything here touches no shared work: a private index, or every place git reads and writes is scratch. */
	throwaway(segment: string[], folders: string[], locations: Map<string, string>) {
		const at = segment.findIndex((token) => basename(token) === 'git')
		const prefix = segment.slice(0, Math.max(at, 0))
		if (this.privateIndex || prefix.some((token) => token.startsWith('GIT_INDEX_FILE='))) return true
		const folder = this.gitFolder(folders)
		const named = new Map<string, string | null>(locations)
		for (const key of ['GIT_DIR', 'GIT_WORK_TREE']) {
			const assigned = prefix.filter((token) => token.startsWith(key + '=')).map((token) => token.split('=').slice(1).join('='))
			if (assigned.length) named.set(key, assigned[assigned.length - 1])
			else if (this.variables.has(key)) named.set(key, this.variables.get(key)!)
			else if (process.env[key]) named.set(key, process.env[key]!)
		}
		if (named.size) return [...named.values()].every((value) => value !== null && this.scratch(this.join(value, folder)))
		return this.scratch(folder)
	}

	scratch(folder: string | null) {
		return temporary(folder) || (Boolean(folder) && [...this.made].some((made) => Place.inMade(folder!, made)))
	}

	/** Inside the new repository, with no existing repository between: git uses the nearest .git. */
	static inMade(folder: string, made: string) {
		if (!inside(folder, made)) return false
		while (folder !== made) {
			if (exists(join(folder, '.git'))) return false
			folder = dirname(folder)
		}
		return true
	}

	follow(segment: string[], name: string, args: string[]) {
		const words = name === 'export' ? args : !name ? segment : []
		for (const word of words) {
			if (!/^[A-Za-z_]\w*=/.test(word)) continue
			const [key, ...value] = word.split('=')
			this.variables.set(key, this.expand(value.join('=')))
			if (name === 'export' && key === 'GIT_INDEX_FILE') this.privateIndex = true
		}
		if (name === 'unset' && args.includes('GIT_INDEX_FILE')) this.privateIndex = false
		if (name === 'cd') this.folder = args.length && args[0] !== '-' ? this.join(args[0], this.folder) : null
		if (name === 'git') {
			const { folders, sub, rest } = gitParts(args)
			const word = createdFolder(sub, rest)
			const path = word ? this.join(word, this.gitFolder(folders)) : null
			if (path && !exists(join(path, '.git'))) this.made.add(path)
		}
	}
}

/** The options before --: long ones by name, short groups split into single flags. */
function commitFlags(rest: string[]) {
	const flags = new Set<string>()
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i]
		if (arg === '--') break
		if (arg.startsWith('--')) {
			flags.add(arg.split('=')[0])
			if (COMMIT_LONG_VALUES.has(arg)) i++
		} else if (arg.startsWith('-')) {
			for (let position = 1; position < arg.length; position++) {
				const flag = arg[position]
				flags.add('-' + flag)
				if (COMMIT_ATTACHED_FLAGS.includes(flag)) break
				if (COMMIT_VALUE_FLAGS.includes(flag)) {
					if (position === arg.length - 1) i++
					break
				}
			}
		}
	}
	return flags
}

function stagesEverything(rest: string[]) {
	const short = new Set(rest.filter((arg) => /^-[A-Za-z]+$/.test(arg)).flatMap((arg) => [...arg.slice(1)]))
	if (short.has('n') || short.has('N') || rest.includes('--dry-run') || rest.includes('--intent-to-add')) return false
	const paths = rest.filter((arg) => !arg.startsWith('-'))
	return short.has('A') || rest.includes('--all') || paths.some((path) => ['.', './', ':/', '*'].includes(path))
		|| ((short.has('u') || rest.includes('--update')) && !paths.length)
}

function readsStdin(rest: string[]) {
	return rest.some((arg, n) => arg === '-F-' || arg === '--file=-' || ((arg === '-F' || arg === '--file') && rest[n + 1] === '-'))
}

/** The arguments a formatter would take as files or folders, leaving out option values and the whole tree. */
function formatterPaths(args: string[], values: Set<string>) {
	const found: string[] = []
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		const redirect = /^\d*(>>?|<|&>)(.*)$/.exec(arg)
		if (values.has(arg) || (redirect && !redirect[2])) i++
		else if (redirect) continue
		else if (!arg.startsWith('-') && arg !== '.' && arg !== './') found.push(arg)
	}
	return found
}

function formatsEverything(name: string, args: string[]) {
	const has = (...flags: string[]) => flags.some((flag) => args.includes(flag))
	if (has('--help', '-h', '--version')) return false
	if (name === 'pint') return !has('--test', '-V') && (args.includes('--dirty') || !formatterPaths(args, PINT_VALUES).length)
	if (name.split('@')[0] === 'prettier') {
		if (args.includes('-v')) return false
		const writes = has('--write', '-w') && !has('--check', '-c', '--list-different', '-l')
		return writes && !formatterPaths(args, PRETTIER_VALUES).length
	}
	return false
}

/** The command string of sh, bash or zsh -c, also inside a flag group such as -lc. */
function shellScript(args: string[]) {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		if (arg === '-o' || arg === '+o') i++
		else if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) return args[i + 1] ?? null
		else if (!arg.startsWith('-') && !arg.startsWith('+')) return null
	}
	return null
}

function writesTag(rest: string[]) {
	const names = rest.map((arg) => arg.split('=')[0])
	if (names.some((name) => name === '-d' || name === '--delete')) return true
	if (names.some((name) => TAG_READS.test(name))) return false
	return rest.some((arg) => !arg.startsWith('-'))
}

/** Git's own options, the folders its -C options name, the subcommand and its arguments. */
function gitParts(args: string[]) {
	const options: string[] = []
	const folders: string[] = []
	let i = 0
	while (i < args.length && args[i].startsWith('-')) {
		if (GIT_VALUE_OPTIONS.has(args[i])) {
			const value = args[i + 1] ?? ''
			options.push(value)
			if (args[i] === '-C') folders.push(value)
			i += 2
		} else {
			options.push(args[i].startsWith('--config-env=') ? args[i].split('=').slice(1).join('=') : '')
			i++
		}
	}
	return { options, folders, sub: args[i] ?? null, rest: args.slice(i + 1) }
}

/** The repository and work tree git's own --git-dir and --work-tree options name, before the subcommand. */
function gitLocations(args: string[]) {
	const found = new Map<string, string>()
	let i = 0
	while (i < args.length && args[i].startsWith('-')) {
		const [name, ...attached] = args[i].split('=')
		const value = attached.join('=')
		if (name === '--git-dir' || name === '--work-tree') found.set(name, attached.length && value ? value : args[i + 1] ?? '')
		i += (attached.length && value) || !GIT_VALUE_OPTIONS.has(args[i]) ? 1 : 2
	}
	return found
}

function git(folder: string, ...args: string[]) {
	// An exported GIT_DIR or GIT_WORK_TREE would make every folder answer as one repository.
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
	try {
		const run = spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', timeout: 5000, env })
		return run.status === 0 ? run.stdout.trim() : null
	} catch {
		return null
	}
}

/** Where delivery is set for work in this folder, nearest first; the account comes last. */
export function deliverySetting(folder: string | null, account?: string | null) {
	const root = folder ? (git(folder, 'rev-parse', '--show-toplevel') ?? folder) : null
	for (const file of settingFiles(root)) {
		const value = readJSON(file)?.delivery
		if (value === 'pr' || value === 'main') return { value, source: file }
	}
	if (account === 'pr' || account === 'main') return { value: account, source: 'the Altitude account' }
	return null
}

function defaultBranch(repo: string) {
	const head = git(repo, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')
	if (head) return head.replace(/^[^/]+\//, '')
	for (const name of ['main', 'master']) {
		if (git(repo, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`) !== null
			|| git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`) !== null) return name
	}
	return null
}

/** The branches a git push writes to, or 'all' for --all and --mirror. An unknown current branch counts as none. */
function pushTargets(rest: string[], current: string | null): string[] | 'all' {
	const positional: string[] = []
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i]
		if (['--all', '--branches', '--mirror'].includes(arg)) return 'all'
		if (arg === '-d' || arg === '--delete') return []
		if (PUSH_VALUES.has(arg)) i++
		else if (!arg.startsWith('-')) positional.push(arg)
	}
	const refspecs = positional.slice(1)
	if (!refspecs.length) return current ? [current] : []
	const targets: string[] = []
	for (let i = 0; i < refspecs.length; i++) {
		if (refspecs[i] === 'tag') {
			i++
			continue
		}
		const spec = refspecs[i].replace(/^\+/, '')
		const [source, target] = spec.includes(':') ? [spec.slice(0, spec.indexOf(':')), spec.slice(spec.indexOf(':') + 1)] : [spec, spec]
		if (!target) continue
		const branch = target === 'HEAD' || target === '@' || (!spec.includes(':') && (source === 'HEAD' || source === '@')) ? current : target
		if (branch) targets.push(branch.replace(/^refs\/heads\//, ''))
	}
	return targets
}

/** With delivery pr, a push to the default branch is refused. */
function pushViolation(rest: string[], folder: string | null, account?: string | null) {
	if (rest.includes('--tags') && !rest.some((arg) => !arg.startsWith('-'))) return null
	const setting = deliverySetting(folder, account)
	if (setting?.value !== 'pr') return null
	const repo = folder ? git(folder, 'rev-parse', '--show-toplevel') : null
	const defaults = repo ? [defaultBranch(repo) ?? 'main'] : ['main', 'master']
	const current = repo ? git(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD') : null
	const targets = pushTargets(rest, current)
	const hit = targets === 'all' ? defaults[0] : targets.find((branch) => defaults.includes(branch))
	return hit ? delivery(hit, setting.source) : null
}

type Messages = [string[], string[]]

function gitViolation(args: string[], messages: Messages, place: Place, segment: string[], piped: string | null, account?: string | null) {
	const { options, folders, sub, rest } = gitParts(args)
	// Git config keys are case-insensitive.
	if (options.some((option) => option.toLowerCase().startsWith('core.hookspath'))) return HOOKS_PATH
	if (sub === null) return null
	if (sub === 'config' && rest.some((arg, n) => arg.toLowerCase() === 'core.hookspath' && rest[n + 1] !== undefined && !rest[n + 1].startsWith('-'))) {
		return HOOKS_PATH
	}
	// Git accepts any unambiguous abbreviation of a long option, so --no-ver is --no-verify.
	if (['commit', 'push', 'merge', 'rebase'].includes(sub) && rest.some((arg) => arg.length >= 6 && '--no-verify'.startsWith(arg))) {
		return NO_VERIFY
	}
	const maySweep = () => place.throwaway(segment, folders, gitLocations(args)) || answered('git.staging', 'everything')
	if (sub === 'add' && stagesEverything(rest) && !maySweep()) return ADD_ALL
	if (sub === 'commit') {
		const flags = commitFlags(rest)
		if (flags.has('-n')) return NO_VERIFY
		if ((flags.has('-a') || flags.has('--all')) && !maySweep()) return COMMIT_ALL
		const [own, bodies] = messages
		const read = [...own, ...(flags.has('-F') || flags.has('--file') ? bodies : []), ...(piped && readsStdin(rest) ? [piped] : [])]
		const keys = trailerKeys(flags, rest, read)
		if (answered('git.trailers', 'co_author')) keys.delete('co-authored-by')
		if (keys.size) return TRAILERS
	}
	if (sub === 'tag' && writesTag(rest)) return TAGS
	if (sub === 'push') return pushViolation(rest, place.gitFolder(folders), account)
	return null
}

type Found = [string, string[]]

/** An assignment before the command, or one export declares, that sets core.hooksPath through git's environment. */
function setsHooksPath(name: string, args: string[], segment: string[]) {
	let words = name ? segment.slice(0, segment.length - args.length - 1) : segment
	if (['export', 'declare', 'typeset', 'readonly', 'local'].includes(name)) words = [...words, ...args]
	return words.some((word) => {
		const at = word.indexOf('=')
		const key = at < 0 ? word : word.slice(0, at)
		const value = at < 0 ? '' : word.slice(at + 1)
		return (/^GIT_CONFIG_KEY_\d+$/.test(key) && value.trim().toLowerCase() === 'core.hookspath')
			|| (key === 'GIT_CONFIG_PARAMETERS' && value.toLowerCase().includes('core.hookspath'))
	})
}

function violation(name: string, args: string[], messages: Messages, place: Place, segment: string[], piped: string | null, account?: string | null): string | Found | null {
	if (setsHooksPath(name, args, segment)) return HOOKS_PATH
	if (name === 'git') return gitViolation(args, messages, place, segment, piped, account)
	if (name === 'sh' || name === 'bash' || name === 'zsh') {
		const script = shellScript(args)
		return script ? check(script, place.copy(), account) : null
	}
	if (name === 'pint' && args.includes('--blade')) return PINT_BLADE
	if (name === 'herd' && args[0] === 'secure') return HERD_SECURE
	if ((name === 'killall' && !(args.length && args.every((arg) => arg === '-l' || arg === '--list')))
		|| (name === 'pkill' && !args.some((arg) => arg.startsWith('-P') || arg.startsWith('--parent')))) return KILL_BY_NAME
	const fedByXargs = segment.some((token) => basename(token) === 'xargs')
	if (!fedByXargs && formatsEverything(name, args) && !answered('code.formatting', 'none')) return FORMAT_ALL
	return null
}

/** pgrep, pidof or lsof -t: PIDs found by a name, a pattern or a port. pgrep -P names a parent's children. */
function pidSource(name: string, args: string[]) {
	if (name === 'pgrep' || name === 'pidof') return !args.some((arg) => arg.startsWith('-P') || arg.startsWith('--parent'))
	return name === 'lsof' && args.some((arg) => /^-[A-Za-z]*t[A-Za-z]*(:\S*)?$/.test(arg))
}

/** A kill that sends a signal: kill -0 only checks a process exists, and -l and -L list signal names. */
function signals(name: string, args: string[]) {
	const zero = args.some((arg, n) => (arg === '-s' || arg === '--signal') && args[n + 1] === '0')
	return name === 'kill' && !zero && !args.some((arg) => ['-0', '-l', '-L'].includes(arg))
}

function foundPids(arg: string, pidVariables: Set<string>) {
	const variable = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(arg)
	return Boolean(variable && pidVariables.has(variable[1]))
}

/** The first refusal in a command and the words it refuses, following its folder through cd, subshells and pipes. */
function check(command: string, place: Place, account?: string | null): Found | null {
	const messages = commitMessages(command)
	const subshells: PlaceState[] = []
	let piped: string | null = null
	const pidVariables = new Set<string>()
	let opener: string[] | null = null
	let pidsPiped = false
	for (const [segment, separator] of segments(command)) {
		const [name, args] = executable(segment)
		if (signals(name, args) && (pidsPiped || args.some((arg) => foundPids(arg, pidVariables)))) return [KILL_BY_NAME, segment]
		if (opener && pidSource(name, args)) {
			if (signals(...executable(opener))) return [KILL_BY_NAME, [...opener, ...segment]]
			const assigned = /^([A-Za-z_]\w*)=\$$/.exec(opener[opener.length - 1])
			if (assigned) pidVariables.add(assigned[1])
		}
		const found = violation(name, args, messages, place, segment, piped, account)
		// A shell's -c script was checked as a command of its own and names its own words.
		if (found) return typeof found === 'string' ? [found, segment] : found
		place.follow(segment, name, args)
		const printed = args.filter((arg) => !/^-[neE]+$/.test(arg)).map(ansiC)
		piped = separator === '|' && (name === 'printf' || name === 'echo') ? printed.join('\n') : null
		pidsPiped = separator === '|' && pidSource(name, args)
		opener = separator.startsWith('(') && segment.length && segment[segment.length - 1].endsWith('$') ? segment : null
		for (const char of separator) {
			if (char === '(') subshells.push(place.saved())
			else if (char === ')' && subshells.length) place.restore(subshells.pop()!)
		}
	}
	return null
}

export type Decision = { decision: 'deny' | 'ask'; reason: string }

/** The reason as a prompt: what was refused, in the agent's own words, then the fix. */
function refusal(reason: string, words: string[], ask: boolean) {
	let shown = words.join(' ').split(/\s+/).filter(Boolean).join(' ')
	if (shown.length > 120) shown = shown.slice(0, 119) + '…'
	const label = ask ? "Needs the user's word" : 'Refused'
	return shown ? `${label}: \`${shown}\`. ${reason}` : `${label}. ${reason}`
}

/** The guard's answer to a shell command run in cwd: a refusal, a question for the user, or null to let it run. */
export function guardCommand(command: string, cwd?: string | null, account?: string | null): Decision | null {
	let found: Found | null
	try {
		found = check(command, new Place(cwd), account)
	} catch (error) {
		// The guard never blocks by its own failure, but a command it can't read that names a checked command goes to the user.
		if (!(error instanceof ShellSyntaxError)) return null
		found = GUARDED.test(command) ? [UNREADABLE, [command]] : null
	}
	if (!found) return null
	const [reason, words] = found
	// A tag the user asked for has to stay possible, so it goes to them instead of being refused.
	const ask = reason === TAGS || reason === UNREADABLE
	return { decision: ask ? 'ask' : 'deny', reason: refusal(reason, words, ask) }
}

// ---------------------------------------------------------------------------------------------------------------
// config-protect, and the files Laravel Boost writes.

const LINT_CONFIG = /(^|\/)(pint\.json|phpstan(\.dist)?\.neon(\.dist)?|\.prettierrc[^/]*|prettier\.config\.[cm]?[jt]s|eslint\.config\.[cm]?[jt]s|\.eslintrc[^/]*)$/i
const GENERATED = /^(AGENTS\.md|CLAUDE\.md|\.agents\/skills\/.+)$/

function repoRoot(path: string) {
	for (let dir = dirname(path); ; dir = dirname(dir)) {
		if (exists(join(dir, '.git'))) return dir
		if (dirname(dir) === dir) return null
	}
}

/** Why an edit to this file is refused, or null. Lint config goes through once the user's own message names the file. */
export function editViolation(path: string, prompt: string): string | null {
	const root = repoRoot(path)
	if (root && exists(join(root, 'boost.json'))) {
		const rel = relative(root, path)
		if (GENERATED.test(rel)) {
			return `Refused: an edit to \`${rel}\`, which Laravel Boost generates. Make the change in its source in .ai/guidelines, .ai/skills or a package's resources/boost, then run \`php artisan boost:update\`.`
		}
	}
	const name = basename(path)
	if (LINT_CONFIG.test(path) && !prompt.includes(name)) {
		return `Refused: an edit to \`${path}\`, which is linter or formatter config. Fix the code the check reports instead. If the config itself is wrong, ask the user; once their message names ${name}, the edit goes through.`
	}
	if (name.toLowerCase() === 'altitude.json' && !prompt.toLowerCase().includes('altitude.json')) {
		return `Refused: an edit to \`${path}\`, which holds Altitude's settings: delivery, the labs a review may use, the checkouts the format hook trusts. Ask the user; once their message names ${name}, the edit goes through.`
	}
	return null
}

// ---------------------------------------------------------------------------------------------------------------
// ui: the first UI edit of a thread is refused once and hands over the UI bar.

const EXTENSIONS = 'html|css|scss|vue|svelte|jsx|tsx|twig|blade\\.php'
const UI_FILE = new RegExp(`\\.(${EXTENSIONS})$`, 'i')
// In a shell word the extension can also sit in a brace list: src/*.{html,css}.
const UI_WORD = new RegExp(`[.{,](${EXTENSIONS})(?=[},]|$)`, 'i')
const SED = /^(--in-place(=.*)?|-[nErsuz]*[iI].*)$/
const IN_PLACE: Record<string, RegExp> = { sed: SED, gsed: SED, perl: /^-[pnalswW0-9]*i.*$/ }
const UI_LIMIT = 9000

/** The first UI file a shell command names when it runs a sed -i or perl -i, or ''. */
export function shellTarget(command: string) {
	let tokens: Token[]
	try {
		tokens = [...shellWords(command, '();<>|&', ' \t\r\n')]
	} catch {
		return ''
	}
	let program: RegExp | null = null
	for (const token of tokens) {
		if (token.punctuation) program = null
		else if (IN_PLACE[basename(token.value)]) program = IN_PLACE[basename(token.value)]
		else if (program?.test(token.value)) return tokens.find((each) => !each.punctuation && UI_WORD.test(each.value))?.value ?? ''
	}
	return ''
}

export function isUIFile(path: string) {
	return UI_FILE.test(path)
}

/** The project's bar: from the folder up to the repository root, below the home folder, never one linking out of its root. */
function projectBar(folder: string) {
	let userHome: string
	try {
		userHome = realpathSync(home())
	} catch {
		userHome = home()
	}
	const real = (path: string) => {
		try {
			return realpathSync(path)
		} catch {
			return path
		}
	}
	const folders: string[] = []
	for (let dir = normpath(folder); ; dir = dirname(dir)) {
		const resolved = real(dir)
		if (resolved !== userHome && !inside(userHome, resolved)) folders.push(dir)
		if (dirname(dir) === dir) break
	}
	if (!folders.length) return null
	const end = Math.max(folders.findIndex((dir) => exists(join(dir, '.git'))), 0)
	const root = real(folders[end])
	for (const dir of folders.slice(0, end + 1)) {
		const path = join(dir, '.ai/guidelines/ui.md')
		try {
			if (statSync(path).isFile() && inside(realpathSync(path), root)) return path
		} catch {}
	}
	return null
}

export function barFile(folder: string | null) {
	const claude = claudeFolder()
	const candidates = [folder ? projectBar(folder) : null, join(userConfigFolder(), 'ui.md'), claude && join(claude, 'altitude/ui.md')]
	return candidates.find((path): path is string => {
		try {
			return Boolean(path) && statSync(path!).isFile()
		} catch {
			return false
		}
	}) ?? null
}

function fit(text: string, path: string, room: number) {
	if (text.length < room) return text
	const notice = `The bar continues in ${path}. Read the rest there.`
	const kept: string[] = []
	for (const line of text.split('\n')) {
		if ([...kept, line].join('\n').length + 2 + notice.length >= room) break
		kept.push(line)
	}
	return [...kept, '', notice].join('\n').trim()
}

const UI_FIX = 'The bar is for the markup and styles the request has you write: a change of wording alone touches no styles, '
	+ 'and what the request does not mention stays as it is.'
const UI_SKILL = "Altitude's `ui` skill holds the essentials and the default bar: load it if it isn't loaded in this thread."

/** The refusal's opening: what was refused, then the fix the agent acts on. */
export function uiLead(target: string, bar: boolean) {
	const read = bar ? 'Read the bar below' : "Load Altitude's `ui` skill and read its bar"
	return `Refused once: \`${basename(target)}\`, the first UI edit of this thread. ${read}, then make the same edit again. ${UI_FIX}`
}

/** The refusal that hands over the bar: the project's, the user's, or the ui skill's. */
export function uiReason(folder: string | null, target: string) {
	const path = barFile(folder)
	let text = ''
	try {
		if (path) text = readFileSync(path, 'utf8').trim()
	} catch {}
	if (!path || !text) return uiLead(target, false)
	const lead = uiLead(target, true)
	return `${lead}\n\n${fit(text, path, UI_LIMIT - lead.length - UI_SKILL.length - 4)}\n\n${UI_SKILL}`
}

// ---------------------------------------------------------------------------------------------------------------
// format: the project's own Pint on each edited PHP file, and PHPStan on the turn's files when it ends.

type Tool = { binary: string; args: string[]; timeout: number; files: (root: string, files: string[]) => string[]; findings?: number }

function php(path: string) {
	return path.endsWith('.php') && !path.endsWith('.blade.php') && !path.includes('/vendor/')
}

/** PHPStan analyses any file it is handed, so narrow to the config's own `paths:` list. No config, no analysis. */
function phpstanFiles(root: string, files: string[]) {
	const config = ['phpstan.neon', 'phpstan.neon.dist', 'phpstan.dist.neon'].map((name) => join(root, name)).find(exists)
	if (!config) return []
	const paths: string[] = []
	let within = false
	for (const line of readFileSync(config, 'utf8').split('\n')) {
		const stripped = line.trim()
		if (stripped === 'paths:') within = true
		else if (within && stripped.startsWith('- ')) paths.push(normpath(join(root, stripped.slice(2).trim().replace(/^['"]|['"]$/g, ''))))
		else if (within && stripped && !stripped.startsWith('#')) break
	}
	return files.filter((file) => php(file) && (!paths.length || paths.some((path) => inside(normpath(file), path))))
}

// The only tools the hook runs: a project's config names them, never supplies a command.
const FORMATTERS: Record<string, Tool> = {
	pint: { binary: 'vendor/bin/pint', args: [], timeout: 60_000, files: (_, files) => files.filter(php) },
}
const ANALYSERS: Record<string, Tool> = {
	phpstan: { binary: 'vendor/bin/phpstan', args: ['analyse', '--no-progress', '--error-format=raw', '--memory-limit=1G'], timeout: 150_000, files: phpstanFiles, findings: 1 },
}

export type Checks = { root: string; config: string; format: Tool[]; analyse: Tool[] }

function names(value: unknown, table: Record<string, Tool>) {
	if (!Array.isArray(value)) return []
	return [...new Set(value.filter((name): name is string => typeof name === 'string'))].filter((name) => name in table).map((name) => table[name])
}

/**
 * The tools a file's project names: `checks` in its altitude.json, or else `format` and `analyse` in the old
 * .claude/altitude.json. The nearest folder above the file with either file is the project.
 */
export function checksFor(path: string): Checks | null {
	for (let dir = dirname(path); dirname(dir) !== dir; dir = dirname(dir)) {
		const current = readJSON(join(dir, 'altitude.json'))
		const checks = current?.checks
		if (checks && typeof checks === 'object') {
			const named = checks as Settings
			return { root: dir, config: 'altitude.json', format: names(named.format, FORMATTERS), analyse: names(named.analyse, ANALYSERS) }
		}
		const old = readJSON(join(dir, '.claude/altitude.json'))
		if (old) return { root: dir, config: '.claude/altitude.json', format: names(old.format, FORMATTERS), analyse: names(old.analyse, ANALYSERS) }
		if (current) return null
	}
	return null
}

/**
 * A project's tools run only when its config belongs to the thread's own repository. Inside git the config must be
 * committed (or staged) there, which no clone, submodule or unpacked archive is. Outside git, only the workspace itself.
 */
export function trusted(checks: Checks, start: string | null) {
	if (!start) return false
	let root: string
	try {
		root = realpathSync(checks.root)
		start = realpathSync(start)
	} catch {
		return false
	}
	if (!inside(root, start)) return false
	if (git(start, 'rev-parse', '--show-toplevel') === null) return root === start
	// Literal: git would otherwise read *, ? and [...] in a folder name as wildcards that match the tracked config.
	return git(start, '--literal-pathspecs', 'ls-files', '--error-unmatch', '--', join(root, checks.config)) !== null
}

/** A fresh clone passes trusted(), so a checkout's own vendor/bin runs only once the user lists it in trusted_repos. */
function userTrusts(root: string) {
	const listed = readJSON(join(userConfigFolder(), 'altitude.json'))?.trusted_repos
	if (!Array.isArray(listed)) return false
	let real: string
	try {
		real = realpathSync(root)
	} catch {
		return false
	}
	return listed.some((entry) => {
		if (typeof entry !== 'string' || !entry) return false
		try {
			return inside(real, realpathSync(expandHome(entry)).replace(/\/+$/, ''))
		} catch {
			return false
		}
	})
}

/** The projects an edit would run tools for if the user trusted them, and what to tell the agent about each. */
export function untrustedNotes(paths: string[], start: string | null) {
	const notes = new Map<string, string>()
	for (const path of paths) {
		const checks = php(path) ? checksFor(path) : null
		if (!checks || !trusted(checks, start) || userTrusts(checks.root)) continue
		const names = [...Object.entries(FORMATTERS), ...Object.entries(ANALYSERS)]
			.filter(([, tool]) => checks.format.includes(tool) || checks.analyse.includes(tool)).map(([name]) => name)
		if (!names.length) continue
		notes.set(checks.root, `Altitude didn't run this project's ${names.join(' and ')}: ${checks.root} isn't in trusted_repos in `
			+ `${join(userConfigFolder(), 'altitude.json')}, and a cloned repository's vendor/bin would run as the user. If the user `
			+ `trusts this checkout, ask them to add it: {"trusted_repos": [${JSON.stringify(checks.root)}]}, and tell them an entry covers every folder inside it, `
			+ "so trusting ~/Sites trusts every repository there. Don't run the project's tools by hand until they say yes.")
	}
	return notes
}

function run(tool: Tool, root: string, files: string[]) {
	const binary = join(root, tool.binary)
	const targets = tool.files(root, files)
	if (!targets.length || !existsSync(binary)) return null
	try {
		return spawnSync(binary, [...tool.args, ...targets], { cwd: root, encoding: 'utf8', timeout: tool.timeout })
	} catch {
		return null
	}
}

/** Pint on the edited files a trusted project names it for. Returns the files Pint changed. */
export function formatFiles(paths: string[], start: string | null) {
	const changed: string[] = []
	for (const path of paths) {
		if (!php(path) || !existsSync(path)) continue
		const checks = checksFor(path)
		if (!checks || !trusted(checks, start) || !userTrusts(checks.root)) continue
		for (const tool of checks.format) {
			const before = readFileSync(path, 'utf8')
			const result = run(tool, checks.root, [path])
			if (result?.status === 0 && readFileSync(path, 'utf8') !== before) changed.push(path)
		}
	}
	return changed
}

/** PHPStan's findings on the files a turn edited, one block per project, or [] when it passes, crashes or isn't named. */
export function analyseFiles(paths: string[], start: string | null) {
	const projects = new Map<string, { checks: Checks; files: string[] }>()
	for (const path of [...new Set(paths)].sort()) {
		if (!existsSync(path)) continue
		// Trust is checked again: the project a file belongs to can change between the edit and the end of the turn.
		const checks = checksFor(path)
		if (!checks || !trusted(checks, start) || !userTrusts(checks.root)) continue
		const project = projects.get(checks.root) ?? { checks, files: [] }
		project.files.push(path)
		projects.set(checks.root, project)
	}
	const errors: string[] = []
	for (const [root, { checks, files }] of projects) {
		for (const tool of checks.analyse) {
			const result = run(tool, root, files)
			// Only the analyser's own 'found errors' code counts; a crash or a missing PHP is not the change's fault.
			if (result && result.status === tool.findings) {
				errors.push(`${basename(root)}, ${tool.binary}:\n${(result.stdout || result.stderr || '').trim().slice(0, 3000)}`)
			}
		}
	}
	return errors
}

// ---------------------------------------------------------------------------------------------------------------
// context: the working rules and USER, through the user's own connection to Altitude's MCP server.

export const CONTEXT_MARKER = '[altitude:context]'
const WINS = 'The preferences of the person you work for. Where a line differs from the working rules above, USER.md wins.'
const CONTEXT_LIMIT = 12_000

type ToolCaller = { call(name: string, input: Record<string, unknown>): Promise<unknown> }

function text(result: unknown) {
	const content = (result as { content?: { type: string; text?: string }[] } | null)?.content
	if (!Array.isArray(content)) return typeof result === 'string' ? result : ''
	return content.filter((block) => block.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n').trim()
}

/** The delivery the account sets, read from the line whoami and the context tool open with. */
export function accountDelivery(text: string) {
	return /Delivery is `(pr|main)`/.exec(text)?.[1] ?? null
}

function localUser() {
	const claude = claudeFolder()
	for (const path of [join(userConfigFolder(), 'USER.md'), claude && join(claude, 'USER.md')]) {
		if (!path) continue
		try {
			const user = readFileSync(path, 'utf8').trim()
			if (user) return { path, user }
		} catch {}
	}
	return null
}

/**
 * What the context hook adds to a thread. The server's `context` tool returns the working rules and USER as one text.
 * Until a server has that tool, whoami's delivery line and a local USER.md stand in for it.
 */
export async function loadContext(tools: ToolCaller, server = process.env.ALTITUDE_MCP_SERVER || 'altitude') {
	let body = ''
	let fromServer = false
	try {
		body = text(await tools.call(`${server}.context`, {}))
		fromServer = Boolean(body)
	} catch {}
	if (!fromServer) {
		try {
			body = text(await tools.call(`${server}.whoami`, {}))
		} catch {}
		const local = localUser()
		if (local) {
			const user = body.length + local.user.length > CONTEXT_LIMIT ? `It is too long to load here. Read it at ${local.path} before you start.` : local.user
			body = `${body}\n\n# USER.md\n\n${WINS}\n\n${user}`.trim()
		}
	}
	if (body.length > CONTEXT_LIMIT) body = `${body.slice(0, CONTEXT_LIMIT)}\n\n(Cut at ${CONTEXT_LIMIT} characters.)`
	return { text: body, delivery: accountDelivery(body) }
}

function mentions(messages: unknown, marker: string) {
	return JSON.stringify(messages ?? []).includes(marker)
}

// ---------------------------------------------------------------------------------------------------------------
// Wiring.

const FORMAT_MARKER = '[altitude:analyse]'

export default function (amp: PluginAPI) {
	const prompts = new Map<string, string>()
	const shownBar = new Set<string>()
	const edited = new Map<string, Set<string>>()
	const toldUntrusted = new Map<string, Set<string>>()
	let account: string | null = null
	const start = () => {
		const root = amp.system.workspaceRoot
		return root ? amp.helpers.filePathFromURI(root) : process.env.AMP_WORKING_DIRECTORY ?? null
	}

	const loadAccount = async (tools: ToolCaller) => {
		const context = await loadContext(tools)
		if (context.delivery) account = context.delivery
		return context
	}

	amp.on('agent.start', async (event, ctx) => {
		const thread = String(event.thread.id)
		// The analysis turn this plugin starts quotes PHPStan, which may name phpstan.neon; only the user's own message counts.
		if (!event.message.startsWith(FORMAT_MARKER)) prompts.set(thread, event.message)
		// Once per thread, and again after a compaction drops it: the messages are read as the next turn will see them.
		let seen = false
		try {
			seen = mentions(await ctx.thread.messages(), CONTEXT_MARKER)
		} catch {}
		if (seen) return {}
		const context = await loadAccount(ctx.tools)
		if (!context.text) return {}
		return { message: { content: `${CONTEXT_MARKER} Altitude's working rules and the user's preferences for this thread:\n\n${context.text}`, display: false } }
	})

	amp.on('tool.call', async (event, ctx) => {
		const thread = String(event.thread.id)
		const shell = amp.helpers.shellCommandFromToolCall(event)
		if (shell) {
			// Until a lookup answers, each push asks again: a server that wasn't connected yet may be now.
			if (account === null && /\bgit\b[\s\S]*\bpush\b/.test(shell.command)) {
				try {
					await loadAccount(ctx.tools)
				} catch {}
			}
			const decision = guardCommand(shell.command, shell.dir ?? start(), account)
			if (decision?.decision === 'deny') return { action: 'reject-and-continue', message: decision.reason }
			if (decision?.decision === 'ask') {
				try {
					const allowed = await ctx.ui.confirm({ title: 'Altitude asks first', message: `${decision.reason}\n\n${shell.command}`, confirmButtonText: 'Run it', requireHuman: true } as Parameters<typeof ctx.ui.confirm>[0])
					if (!allowed) return { action: 'reject-and-continue', message: `${decision.reason} The user said no.` }
				} catch {
					return { action: 'reject-and-continue', message: `${decision.reason} Ask the user, and run it once they say yes.` }
				}
			}
		}
		const files = (amp.helpers.filesModifiedByToolCall(event) ?? []).map((uri) => amp.helpers.filePathFromURI(uri))
		for (const path of files) {
			const reason = editViolation(path, prompts.get(thread) ?? '')
			if (reason) return { action: 'reject-and-continue', message: reason }
		}
		const ui = files.find(isUIFile) ?? (shell ? shellTarget(shell.command) : '')
		if (ui && !shownBar.has(thread)) {
			shownBar.add(thread)
			const folder = files.includes(ui) ? dirname(ui) : shell?.dir ?? start()
			return { action: 'reject-and-continue', message: uiReason(folder, ui) }
		}
		return { action: 'allow' }
	})

	amp.on('tool.result', (event) => {
		if (event.status !== 'done') return
		const files = (amp.helpers.filesModifiedByToolCall(event) ?? []).map((uri) => amp.helpers.filePathFromURI(uri)).filter(php)
		if (!files.length) return
		const thread = String(event.thread.id)
		const pending = edited.get(thread) ?? new Set<string>()
		for (const path of files) pending.add(path)
		edited.set(thread, pending)
		const formatted = formatFiles(files, start())
		const told = toldUntrusted.get(thread) ?? new Set<string>()
		toldUntrusted.set(thread, told)
		const notes = [...untrustedNotes(files, start())].filter(([root]) => !told.has(root)).map(([root, note]) => (told.add(root), note))
		if (formatted.length) notes.unshift(`Altitude ran the project's Pint on ${formatted.join(', ')} and it reformatted the file. Read it again before the next edit to it.`)
		if (!notes.length) return
		const note = notes.join('\n\n')
		const output = event.output
		return {
			status: 'done',
			output: typeof output === 'string'
				? `${output}\n\n${note}`
				: output && typeof output === 'object' && !Array.isArray(output) ? { ...output, altitude: note } : note,
		}
	})

	amp.on('agent.end', (event) => {
		const thread = String(event.thread.id)
		const pending = edited.get(thread)
		if (event.status !== 'done' || !pending?.size) return
		edited.delete(thread)
		const errors = analyseFiles([...pending], start())
		// A turn this hook started never starts another, as Claude Code's stop_hook_active.
		if (!errors.length || event.message.includes(FORMAT_MARKER)) return
		return {
			action: 'continue',
			userMessage: `${FORMAT_MARKER} Analysis fails on files you changed. Fix these before you finish:\n\n${errors.join('\n\n')}`,
			maxContinuations: 1,
		}
	})
}
