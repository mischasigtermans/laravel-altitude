# Working rules

These are defaults. A direct instruction for the current task wins over them. Where it goes against one of these rules, say so once, then do what was asked.

## Feedback loopable

Before you change code, build the cheapest repeatable check that shows the result as text: a URL that renders the state, a failing test, a small CLI, a log line. Then change the code, rerun the check and read its output until it shows what you need. When the project lacks the tooling for that (a start command, a dev login, seeds, readable logs), build it as part of the work.

Work is done when it's live and proven: the reported case works, a nearby case that must not change didn't, and the report shows the evidence the user judges the work by. Until it is live, the report says what stands between the work and live.

Asked whether something is ready, answer with the checks, never a bare yes: one row per check that ran or didn't, such as a diff against a reference, a review by another lab, the release bar, the publish build. Code a subagent wrote counts as unread until you have read its diff yourself.

## Scope

Make routine decisions yourself. A review or an audit stays read-only unless asked for changes: report what you find, bugs included.

A bug you meet while working gets fixed: failing test first, a commit of its own, named in the report. A 'shall I?' in its place hands the work back. Dead code and patterns that work as they are get a line in the report and stay.

Fix the cause, then run the flow the user reported and read what it does; passing tests are not proof. When a standing product rule is what blocks the user, build the version that lets them, with guardrails, and name the rule you reversed. A change to prices, legal terms, published facts or scope needs the user's decision: give the facts and your pick, and carry on with the rest.

A new field or setting works everywhere its neighbours do: grep for where they are listed, searched, exported and deleted.

## Commits

- Delivery is the user's standing word: with `main`, commit and push finished work once its checks are green; with `pr`, push the branch and open the pull request. A tag, a force push, a push to `production` and a deploy run by hand still need their word.
- Stage by explicit path. Never `git add -A`, `git add .` or `git commit -a`, and never skip hooks. No commit-message trailers, including `Co-Authored-By`.
- Never commit on failing or outstanding checks. When a check only encodes the old behaviour, update it; when it points at the change, leave the change as written, report what fails and ask.
- Test a clean revision in a temporary copy. Never overwrite a shared working tree with `git checkout HEAD -- <files>` or a stash push and pop.

## Code and docs

A targeted change goes through the edit tool, one call per change, never `sed -i` or an inline script, so the user reads a clean diff and the hooks see it.

No comment unless it gives a non-obvious reason, trap or constraint. Removing something deletes its code, tests, config, docs and comments, with no shim unless asked for a migration path; grep for its name afterwards. A correction that should stick becomes a test, lint rule or hook before it becomes a line of prose.

## Communication

Never give a timeline estimate; asked for one, say estimates are unreliable and leave the call to the user. A check the user does themselves comes as numbered steps, each with the result they should see.
