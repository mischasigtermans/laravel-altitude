# Altitude

**Altitude 1.0 starts a new era.** Up to 0.2, Altitude was a Composer package that copied Claude Code agents and commands into Laravel apps. 1.0 is a hosted MCP server: one address gives your coding agent Altitude's skills and working rules, in Claude Code, Amp and any client that speaks MCP. This repository now holds the plugins that go with it. On 0.2? See [Coming from 0.2](#coming-from-02).

Altitude gives your coding agent one way of working: build a way to check each change, run that check, and call the work done only after it passes. The skills come over MCP from one address behind a free login. Your account holds the personal layer: USER (how you work), VOICE (how you write) and settings such as how your work ships.

This repository is Altitude's plugin marketplace. A server can't refuse a command or run a check on your machine, so each client also gets a small plugin with the hooks.

## Connect the skills

```bash
claude mcp add --transport http altitude https://altitude.laravel.cloud/mcp   # Claude Code
amp mcp add altitude https://altitude.laravel.cloud/mcp                       # Amp
```

The first time, your client opens a browser so you can log in. An account is free. [altitude.laravel.cloud](https://altitude.laravel.cloud) lists the skills and says where each client stands.

## Install the hooks

**Claude Code**

```bash
claude plugin marketplace add mischasigtermans/altitude-marketplace
claude plugin install altitude@altitude
```

On Claude Code 2.1.275 or later you can do it in one step from a session: `/plugin install altitude --marketplace mischasigtermans/altitude-marketplace`. Claude Code doesn't update a plugin from a third-party marketplace by itself. Turn on auto-update for `altitude` under **Marketplaces** in `/plugin`, or run `claude plugin update altitude@altitude`.

**Amp**

```bash
mkdir -p ~/.config/amp/plugins
curl -fsSL https://raw.githubusercontent.com/mischasigtermans/altitude-marketplace/main/plugins/amp/altitude.ts -o ~/.config/amp/plugins/altitude.ts
```

The plugin is one file, so installing it means putting that file where Amp loads plugins. The commands above install it on this machine; run them again to update. To get it in every thread, including orbs, commit `altitude.ts` to your personal or workspace plugins repository (`amp plugins repositories` lists them). Amp's `amp plugins add` only takes plugins hosted on ampcode.com for now.

## What the hooks do

| Hook | What it does |
| --- | --- |
| guard | Refuses commands that pull in work that isn't yours or skip git hooks: `git add -A`, `git commit -a`, `--no-verify`, `pint --dirty`, `pkill` by name. Asks you before a tag is created, moved or deleted. With `delivery: pr` it refuses a push to the default branch. |
| config-protect | Refuses edits to linter and formatter config, so the agent fixes the code instead of the rule. In Amp it also refuses edits to files Laravel Boost generates, and lets a config edit through once your message names the file. |
| ui | Before the first UI edit of a session, gives the agent the UI bar, the standard every UI change has to meet. |
| format | Runs your project's own Pint after each PHP edit, and PHPStan before the agent stops. |
| context | Loads the working rules and your USER into every session. |

Every refusal names what it refused and gives the agent a command it can run instead, for example ``Refused: `git add -A`. Stage the files you changed by path: `git add <paths>` …``.

The Claude Code plugin also brings three review agents: `architect`, `security` and `simplifier`.

## Settings

The hooks read `altitude.json` in the repository root first, then `~/.config/altitude/altitude.json`, then your account.

```json
{
  "delivery": "main",
  "checks": { "format": ["pint"], "analyse": ["phpstan"] }
}
```

`delivery` is `main` or `pr`. `checks` takes tool names, never commands, so a cloned repository's file can't make the hooks run anything else.

## Layout

```
.claude-plugin/marketplace.json   the Claude Code marketplace
plugins/claude-code/              the Claude Code plugin: hooks and agents
plugins/amp/altitude.ts           the Amp plugin, one file
```

Plugins for more clients go under `plugins/<client>/`. The files are published from Altitude's main repository, where the tests run, so changes go there and not into this repository.

## Coming from 0.2

Up to 0.2, this repository was the Composer package `mischasigtermans/laravel-altitude`: Claude Code agents and commands for the TALL stack, copied into your app by Laravel Boost. That package is abandoned, and there is no 1.0 of it: Altitude 1.0 is the MCP server and the plugins above, and Boost and the packages themselves (Livewire, Flux, Filament, Pest) now ship skills that match the version you use.

Tags `v0.1.0` to `v0.2.0` stay installable, so nothing breaks. To move over:

```bash
composer remove --dev mischasigtermans/laravel-altitude
```

Then delete the files 0.2 published, unless you edited them and want to keep them: `.claude/agents/{alpine,architect,database,docs,filament,flux,livewire,pest,realtime,security}.md`, `.claude/commands/{catchup,debug,pint,review,ship,test}.md`, `.ai/guidelines/tall-stack.md` and `config/altitude.php`. Run `php artisan boost:update` once they're gone, then connect the skills and install the hooks as described above.

## Licence

MIT. See [LICENSE](LICENSE).
