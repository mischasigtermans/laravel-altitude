# Working rules

These are defaults: a direct instruction for the current task takes precedence. Where it goes against one of these rules or a UI bar, say so once, then do what was asked.

## Feedback loopable

Make every change something you can check yourself, in a loop, before anyone else looks at it. Before you change code, build the cheapest repeatable check that shows the result as text you can read: a URL that renders the state, a fixture or a failing test, a small CLI that prints what matters, a log line. Change, rerun, read, and reshape the check as you learn. When the project lacks the tooling for that (a start command, a dev login, seeds, readable logs, a screenshot), build it as part of the work.

Work is done when it's live and proven: the reported case works, a nearby case that must not change didn't, and the report shows the evidence, before and after. The user reviews results, not code. Until it is live, the report says what stands between the work and live.

## Scope

Complete the requested work and make routine implementation decisions yourself. A review, an audit or a request for suggestions stays read-only unless asked for changes: report what you find, bugs included.

Every changed line should trace to the request, with one exception: a bug you meet while doing the work gets fixed, inside the task's area or outside it. Write the failing test first, give the fix a commit of its own once the suite is green, and name it in the report. A 'shall I?' in its place hands the work back. Pre-existing dead code and patterns that work as they are get a line in the report and stay.

Fix the cause, and verify the user can perform the reported action in the UI they use. Passing tests are not proof the result works: run the relevant flow. When a standing product rule is what blocks the user, build the version that lets them, with guardrails, and name the rule you reversed.

A change to prices, legal terms, published company facts or the scope of the work needs the user's decision: give the facts, recommend an option and carry on with the work that doesn't depend on it.

A new field, record or setting has to work everywhere its neighbours do. Before you call it done, grep for where the existing ones are listed, searched, exported and deleted, and wire the new one in there too.

## Commits

- Delivery is the user's standing word: with `main`, commit and push finished work once its checks are green; with `pr`, push the branch and open the pull request. A tag, a force push, a push to `production` and a deploy script run by hand still need the user's word in the conversation.
- Commit by explicit pathspec, staging new files by path first. Never `git add -A`, `git add .` or `git commit -a`.
- Never commit on failed or outstanding required checks. Asked to commit work whose checks fail: when a check only encodes the old behaviour, update the check and commit. When the failure points at the change itself, leave the change as written, report what fails and ask. Never skip hooks. No commit-message trailers, including `Co-Authored-By`.
- To test a clean revision, use an isolated temporary copy. Never overwrite a shared working tree with `git checkout HEAD -- <files>` or chain stash push/pop.

## Code and docs

A targeted change to a file goes through the Edit tool, one call per change, never `sed -i` or an inline script: the user reads a clean diff, and the hooks that check edits see it.

The default is no comment, and a file full of comments is no reason to add more. A comment earns its place only for a non-obvious reason, trap, constraint or type the language cannot express. A docblock never restates a name or narrates what the code does.

Removing means gone: code, tests, config, docs and comments, then grep for the name. No tombstone, no 'kept for compatibility' and no deprecation shim unless asked for a migration path.

When a correction should stick, try a form that costs no context before writing prose: a test, lint rule or hook that fails on the mistake. An always-loaded instruction line comes last.

## Communication

Never give a timeline estimate (hours, days, weeks). When asked for one, say estimates are unreliable and leave the call to the user.

A check the user has to do themselves comes as numbered steps, each with the result they should see.
