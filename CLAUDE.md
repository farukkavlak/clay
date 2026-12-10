# Clay

An infrastructure-as-code engine in TypeScript. It aims to do what Terraform does, differ
where it can do better, and add what Terraform lacks. Clean code and clean history matter
as much as features. Terraform is the reference for problems it has already solved well,
not a specification to copy.

## Now

Work through `docs/TASKS.md` in order, and tick an item in the same change that finishes
it. A bug found on the way is fixed first, in its own change.

## How we work

The owner makes the decisions and has to understand every line that lands.

- Before writing code, explain the problem, the options and your pick, then wait.
- Keep each change small enough to review in one sitting.
- After a change, explain what changed and why.
- Nothing lands that the owner hasn't seen and understood.

## Commands

Try the CLI in a temp directory, never in the repo: `node packages/cli/bin/clay.js plan`.

## Commits

- Never commit, push or open a PR. Suggest the command and the owner runs it.
- Give commit and PR commands as one plain code block to copy and paste, with
  `npx lint-staged` first.
- Format: `type: what changed`, lowercase, no period, under 72 characters. Types: `feat`,
  `fix`, `refactor`, `test`, `docs`, `chore`, `ci`.
- Say what the change does, in plain words: `fix: keep a replaced resource in state`.
- Small changes go straight to `main`. Larger ones get a branch (`fix/replace-state`) and
  a PR, squash-merged. The PR title is the whole commit message and says the change in
  one sentence; the PR description stays empty.
- One change per commit. Don't mix a fix with a refactor.
- Build, type check, lint and the tests that cover the change pass before a commit. CI
  runs the full test suite on each push to `main` and each pull request.
- Before giving the PR commands, run the `pr-reviewer` agent on the branch, fix what it
  finds, and tell the owner what it found.
- Before a tag, review the whole tree, not only the diff. A diff review never sees what
  was already there.

## Dependencies

- A package lists every `@clay/*` package it imports.
- Shared dev tools live in the root `package.json` only.
- If Node or a few lines of our own can do it, don't add a package. Ask before adding
  a runtime dependency. The CLI's `commander` is the one there is: `util.parseArgs` reads
  flags, but subcommands, help and argument checks would be a hundred lines of our own.
- Remove a dependency in the same change that stops using it.
- Commit the lockfile with any dependency change.

## Code

- Strict TypeScript, no `any`. No `eslint-disable` or `@ts-ignore` without a reason.
- Small functions; the complexity limit is 10.
- Pass collaborators in through the constructor.
- AST values (`{ type, value }`) and resolved values are different things. Don't compare
  one with the other.
- Comments only where the code can't say why. One short line; no comment that restates the
  code.
- Code and comments never point to docs, issues or plans (`see TASKS.md`, `TODO(PR 2)`).
- A `catch` names the error it expects and rethrows the rest. The one exception is code that
  reads what outside code threw: reading it runs that code again, which can throw anything.
- A name or value from the configuration is checked where it enters. A wrong one is
  refused with its position, never carried on.

## Bugs

A bug is a class, not a line. Before the fix is done, search for every other place the
same mistake could be, and fix them in the same change.

## Tests

- A bug fix starts with a failing test.
- Anything that crosses packages also gets an end-to-end test with real files in a temp
  directory. Mocks hid the bugs the audit had to find.
- Tests never write into the repo.
- Nothing lives in `src` only because a test needs it. A helper a test needs sits next to
  the tests.
- Every test can fail, and the change says which line breaks it. `toBeDefined`,
  `not.toThrow` and a count alone pin nothing.
- A failure path gets a test that takes it.

## Docs

- Short, plain English that a reader can skim. Short sentences, concrete facts.
- No filler, no marketing words, no emoji, no restating what the heading says.
