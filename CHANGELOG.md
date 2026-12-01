# Changelog

What changed in each release, newest first. Versions follow
[semantic versioning](https://semver.org): until 1.0.0, a minor version may change what
a configuration means or how the state file is written.

## Unreleased

### Added

- `count` and `for_each` on resources, modules and data sources, with addresses that name
  one instance, `local_file.a[0]` and `module.web["eu"]`. Adding `count` to a resource or
  a module that exists moves it to `[0]`.
- Types: a variable and an output may name one, objects may mark an attribute optional
  with a default, and every value carries its type through the engine. Sets hold one
  order, so reordering one is no change.
- Functions `length`, `tolist`, `toset`, `sensitive`, `nonsensitive`, `issensitive`,
  `upper`, `lower`, `join`, `lookup`, `merge` and `format`
- `for` expressions that make a list or an object, with `...` to group by key and `if`
  to keep some items
- `==`, `!=`, `&&`, `||`, `!` and the conditional `cond ? a : b`. A known condition reads
  only the result it picks
- `+`, `-`, `*`, `/`, `%` and `<`, `<=`, `>`, `>=` on numbers, which stay exact; a
  quotient keeps 34 significant digits
- A resource, a data source, a module or all their instances read as an object, a list
  or a map, and `.key`, `["key"]` and `[0]` into any value
- `locals` blocks, `path.module`, heredoc strings, string escapes, negative and decimal
  numbers, `/* ... */` comments, `description` on a variable and an output, and
  references that index with a reference or a call
- `validation` blocks on a variable, checked at plan, or at apply where the value is not
  known until then. A rule may read other variables, locals, resources and data sources
  of its module
- Provider schemas: resource and data source configuration is checked and converted to
  the type the schema names, and what a provider returns is checked too
- The provider plans what a resource will hold, and an apply plans each resource again
  and stops at a value that differs from the plan
- A refresh before each plan reads every resource back and shows what changed outside
  Clay; `--refresh=false` skips it
- Data sources, `local_file` the first, read at plan, or at apply when a resource they
  read changes. A saved plan carries what they read.
- Sensitive values, followed part by part through variables, locals, modules, `for`,
  resources and data sources, and hidden in plan, apply, `output` and `state show`
- `lifecycle` with `prevent_destroy`, `create_before_destroy` and `ignore_changes`, and
  deposed objects that a later plan destroys
- `provisioner "local-exec"` in a resource, run after its object is made, reading it
  through `self`. One that fails leaves the object tainted, and the next plan replaces it.
  Apply prints the command and each line it prints as it runs; `quiet = true` leaves out
  the command. `working_dir` sets the directory it runs in and `environment` its variables.
  `on_failure = continue` goes on past a command that fails. `when = destroy` runs one
  before the object is destroyed, even once its block is gone or a
  `create_before_destroy` replace has left it deposed
- A `clay { backend "local" { path = "..." } }` block names where the state lives.
  `clay init` remembers it, and a command refuses a configuration that names another place
- `backend "http"` keeps the state on a server, read and written over HTTP with a lock
  the server holds
- `backend "http"` sends basic auth from `CLAY_HTTP_USERNAME` and `CLAY_HTTP_PASSWORD`,
  never from the configuration
- `backend "http"` tries a request again after no answer, a 429 or a 5xx other than 501, and gives up on
  a try that takes longer than `timeout`. A failed TLS handshake is not tried again.
- `backend "http"` trusts the CAs of the system store over `https`, beside the ones Node
  brings and `NODE_EXTRA_CA_CERTS`
- `backend "http"` trusts the CAs in the file `ca_certificate` names in place of Node's and the system's, and
  shows a server the client certificate in `CLAY_HTTP_CLIENT_CERTIFICATE` and
  `CLAY_HTTP_CLIENT_KEY`
- A provider package may give state stores, named by a backend with two labels,
  `backend "cloud" "bucket"`. Clay keeps the lock and the workspaces in every one
- `backend "aws" "s3"` keeps the state in an S3 bucket, or on a server that speaks S3, with a
  lock object beside it. Credentials come from the environment, a profile or a role,
  never from the block.
- `backend "azure" "blob"` keeps the state in an Azure Storage container, or on a server that
  speaks the Blob API, with a lock blob beside it. An account key or a SAS token comes
  from the environment, never from the block. Without either, Clay signs in with Entra ID:
  a service principal, a managed identity or `az login`.
- `clay init` takes the state lock while it writes the first state, on every backend, so
  a lock left behind stops it
- `--lock-timeout <seconds>` on `init`, `plan`, `apply`, `destroy`, `state mv` and
  `state rm` waits for a lock another run holds, on every backend, and says who holds it
- `clay force-unlock <id>` releases the lock of a run that died, by its id, on every
  backend. The locked error names the id. A lock with another id is left in place
- `clay destroy` destroys every object in state, each before what it reads, and
  `plan --destroy` plans it, to save and apply later. Of the configuration it reads only
  the backend block, so a variable with no value or a wrong value in a block does not
  stop it
- `clay state pull` prints the state as JSON, with what a stopped run left in the
  journal, for a script or a backup. With no state it prints nothing and exits 0. The
  state file escapes control characters in a value, so printing it cannot drive a terminal
- `import` blocks take over an object that exists but is not in state, as a file by its
  path, or by any value known at plan, and one for each item of a `for_each`, to a
  resource in the root module or inside a module. The plan shows the import and any change
  it brings, and the apply makes both. `local_file` is the one type that can be imported
- `clay init` moves the state to the place the block names, once asked or with `--yes`,
  and leaves the old one as it was
- `apply --parallelism`: each action runs once what it reads is done, with ten provider
  calls at once by default. A failure stops only what reads it, and every failure of a
  run is reported. `plan` takes it too, for the refresh, schemas, block checks, what
  each object is, the plan of each resource and each data source read. A plan walks the
  graph, so a block starts once what it reads is planned
- `validate` takes a root variable with no value as unknown, of the type it names, so it
  checks a configuration that needs values from outside
- `plan --var name=value` and `apply --var` give a root variable a value. A string, number
  or bool, or a variable with no type, reads the text as it is; other types read it as a constant. A saved plan keeps
  the values, and `apply plan.json` refuses `--var`
- An environment variable `CLAY_VAR_<name>` gives a root variable a value, read as `--var`
  reads it. `--var` wins over it, and one for a name the root does not declare is not read
- Variables files of `name = value` lines: `clay.clayvars` in the root is read on its own,
  and `--var-file` reads another. Values are read in this order, a later one winning:
  `CLAY_VAR_`, `clay.clayvars`, then `--var` and `--var-file` as given
- Workspaces with the `local` backend: `clay workspace` with `new`, `select`, `show`,
  `list` and `delete`. Each keeps a state of its own in `clay.workspaces/<name>/`, and
  `.clay/workspace` selects one. `plan`, `apply` and `destroy` name a workspace other
  than `default`. `clay init` moves every workspace to the new backend, and refuses a
  backend that keeps a single state while other workspaces exist. `delete` refuses a
  workspace whose state still holds resources, unless given `--force`
- `plan --detailed-exitcode` exits 0 when an apply would do nothing, 2 when it would do
  something, and 1 on an error
- `CLAY_WORKSPACE` runs one command on a workspace, over `.clay/workspace`, and leaves the
  selection as it is

### Fixed

- Numbers stay exact from the configuration to the state and providers
- A saved plan is refused when it does not match its configuration: an action, an
  output or a data source missing or extra, an index `count` no longer gives
- State writes are queued so two never overlap, and each run has its own scopes
- The state file holds its resources in address order, not in the order an apply
  finished them, so which one an error names never depends on timing
- A state or plan file that is not valid is refused and says what is wrong
- A local state, its journal, its backup, its lock and the record of the backend are
  flushed to disk, so a power loss leaves none of them empty and loses no journal line
- Ctrl-C during an apply starts nothing new, waits for what runs, saves it and releases
  the lock; a second Ctrl-C exits at once
- A run the lock stops names the command, user, machine, pid and time of the run that
  holds it, and says that run looks gone when it was on this machine and its pid runs no more
- The lock file and a first state file are filled before they appear. A second run no
  longer finds an empty lock and calls a live run gone
- A run releases only the lock it took. One whose lock was removed while it ran leaves the
  lock another run has taken since, and says so
- A run that fails and then cannot release its lock reports both errors, not the lock's
  alone
- `plan` holds the state lock while it reads, so it never reads a state an apply is
  writing; Ctrl-C during a plan releases the lock and exits at once
- Ctrl-C at the apply question on a terminal is an interrupt, not an apply that failed
  with "Aborted with Ctrl+C"
- `apply` holds the state lock from its plan through the question to the end of the run,
  so a second apply or plan is refused before it asks anything. Answering no, or Ctrl-C
  at the question, releases the lock
- A command whose work is done but whose lock cannot be released says what it did, then
  "The lock could not be released: <reason>", and exits 1. `apply` printed "Apply complete" and then "Apply
  failed"; a saved plan's apply, `plan` and `init` hid what they did
- A failed apply leaves only the outputs that read what failed at their old value and
  drops those no longer declared; `state mv` and `state rm` leave the outputs as they are
- `clay apply` exits 1 when it is not approved, and names `--yes` when its input is
  closed; `state rm` of an address the state does not hold exits 1
- Errors name what they are about by its address, point at where it is written, and
  quote no sensitive value
- `command_exec` refuses an empty `cwd` and names one that is not a directory, instead of
  running in Clay's directory or failing with `spawn /bin/sh ENOENT`
- A saved plan is applied only to the state it was made against. Each state gets a
  lineage at its first write and keeps it. Before, a plan made in another directory was
  applied to any state with the same serial
- A plan reads each resource back as it reaches it, after the configuration is loaded and
  checked. A mistake in the configuration was reported only after every read, and a
  failed read hid it. A `moved` block is now judged by the state as written, so a move
  to an address the state holds is refused even when the object it moves is gone

## 0.1.0 - 2026-09-21

The engine runs end to end: a configuration is parsed, planned against a state file and
applied by a provider.

### Added

- The `.clay` language: `resource`, `variable`, `output` and `module` blocks, strings,
  integers, booleans, lists, maps, references and `${...}` interpolation. A `data` block
  parses and is scoped, but every provider reads nothing back yet.
- A dependency graph that sorts resources, variables and outputs into layers and names a
  cycle or a reference to nothing
- A planner that produces create, update, replace, delete and no-op from the
  configuration and the state, with `forceNew` deciding a replacement
- Modules, loaded from a directory and nestable, with inputs from the caller and outputs
  back to it
- A state file with a serial, an atomic write, a backup and a lock, written after every
  change and holding what each resource reads from, so deletes run in reverse order
- Saved plans: `plan --out` writes the plan with the configuration it was made from, and
  `apply <file>` runs that and refuses it if the state has moved on
- The `clay` command: `init`, `validate`, `plan`, `apply`, `output` and
  `state list | show | mv | rm`
- The `local` provider: `local_file`, `random_string`, `null_resource` and `command_exec`
- Errors that name the file, line and column they came from, the block that holds them
  and the module instance, printed with the source line and a caret
