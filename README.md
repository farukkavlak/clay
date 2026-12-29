# Clay

An infrastructure-as-code engine in TypeScript. You describe resources in `.clay` files;
Clay compares them with what it created last time, shows what would change, and applies
it. Terraform is the reference for the problems it has solved well, not a
specification to copy.

It ships with one provider, `local`, whose resources live on the machine that runs it.

## Try it

Node 22.15 or newer, which reads the CAs the system trusts.

```sh
npm ci
npm run build
```

In an empty directory somewhere else, write a `main.clay`:

```
variable "name" { default = "world" }

resource "random_string" "suffix" { length = 6 }

resource "local_file" "greeting" {
  path = "./hello-${random_string.suffix.id}.txt"
  content = "Hello, ${var.name}!"
}

output "file" { value = "${local_file.greeting.path}" }
```

Then, with `clay` standing for `node <path-to-clay>/packages/cli/bin/clay.js`:

```sh
clay init        # writes an empty clay.state.json
clay plan        # shows the two resources it would create
clay apply       # creates them, after a yes
clay output      # file = "./hello-abc123.txt"
```

Keep `clay.state.json*`, `clay.workspaces/` and `.clay/` out of version control. A state
can hold secrets, and `.clay/` belongs to one checkout.

Edit `content`, run `plan` again, and it shows an update to the one file. Change `path`
and it shows a replacement, since the provider marks `path` as a value that cannot change
in place.

## The language

A file is a list of blocks. Values are strings, numbers, booleans, lists, maps and `null`,
each with a type. A string reads other values with `${...}`.

| Block                            | Does                                                             |
| -------------------------------- | ---------------------------------------------------------------- |
| `resource "type" "name" { ... }` | Something the provider creates, updates and destroys             |
| `data "type" "name" { ... }`     | Something that already exists, read by the provider              |
| `variable "name" { default = }`  | A value the file takes; a module gets it from its caller         |
| `locals { name = }`              | Values the file works out once and reads by name                 |
| `output "name" { value = }`      | A value the file gives back; a module's caller reads it          |
| `module "name" { source = }`     | Another directory with its own `.clay` files, called with inputs |
| `provider "name" { ... }`        | What a provider is configured with, in the root module           |
| `clay { ... }`                   | The state backend and the provider packages, in the root module  |

On top of these:

- `count` and `for_each` make many instances of a resource, a data source or a module.
- Types: `type = set(string)`, objects with `optional(number, 80)` attributes.
- Functions `length`, `tolist`, `toset`, `sensitive`, `nonsensitive`, `issensitive`,
  `upper`, `lower`, `join`, `alltrue`, `anytrue`, `lookup`, `merge`, `format`, `file`.
- `for` expressions that make a list or an object, with `if` to keep some items.
- `==`, `!=`, `&&`, `||`, `!`, the conditional `cond ? a : b`, `+`, `-`, `*`, `/`, `%` and
  `<`, `<=`, `>`, `>=`.
- Sensitive values, followed part by part and hidden wherever they would be printed.
- `lifecycle` with `prevent_destroy`, `create_before_destroy` and `ignore_changes`.
- `provisioner "local-exec"`, run once a resource's object is made, or before it is destroyed.
- `depends_on` in a resource, a data source, a module call or an output, for an order no
  reference shows.

`docs/LANGUAGE.md` says what each of these does, and `docs/GRAMMAR.md` how it is written.

## Commands

| Command                                                         | Does                                                                                                                                                                                                                         |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clay init [-y]`                                                | Takes the backend the configuration names; moves a state left at the old place, or creates an empty one; `-y` skips the question                                                                                             |
| `clay validate`                                                 | Resolves references and checks values with the schema and the provider; reads no state and no data source, and configures no provider                                                                                        |
| `clay plan [--destroy] [--var n=v] [--var-file f] [--out file]` | Shows what `apply` would do; `--destroy` plans to destroy every object in state; `--var`, `--var-file`, `clay.clayvars` or `CLAY_VAR_n` give root variables values; `--out` saves the plan with its configuration and values |
| `clay apply [plan] [--var n=v] [--var-file f] [-y]`             | Runs the plan it shows, or a saved one with the values it was made with; `-y` skips the question                                                                                                                             |
| `clay destroy [--var n=v] [--var-file f] [-y]`                  | Destroys every object in state, each before what it reads; of the configuration it works out only the `clay` block, the provider blocks and what they read                                                                   |
| `clay output [--json]`                                          | Prints the root outputs from the last apply; `--json` gives each with its type, a sensitive one too                                                                                                                          |
| `clay state list`                                               | Lists the resources in state, and `<addr> (deposed)` for an address that holds deposed objects                                                                                                                               |
| `clay state show <addr>`                                        | Prints one resource as it is in state, and each deposed object under it                                                                                                                                                      |
| `clay state pull`                                               | Prints the state as JSON, for a script or a backup; with no state, prints nothing and exits 0                                                                                                                                |
| `clay state push <file>`                                        | Writes a state from a file, as `state pull` prints it, over the one here; refuses one older than the state here, or of another state unless this one holds no resource                                                       |
| `clay state mv <a> <b>`                                         | Renames a resource in state, so the next plan does not recreate it                                                                                                                                                           |
| `clay state rm <addr>...`                                       | Forgets each resource named, and its deposed objects, without destroying them; removes none where the state does not hold them all                                                                                           |
| `clay force-unlock <id>`                                        | Releases the lock of a run that died, by its id; a lock with another id stays                                                                                                                                                |
| `clay workspace new <name>`                                     | Makes a workspace with an empty state, and selects it                                                                                                                                                                        |
| `clay workspace select <name>`                                  | Runs the commands that follow on a workspace that exists                                                                                                                                                                     |
| `clay workspace show`                                           | Prints the selected workspace                                                                                                                                                                                                |
| `clay workspace list`                                           | Lists the workspaces, with `*` before the selected one                                                                                                                                                                       |
| `clay workspace delete <name> [-f]`                             | Deletes a workspace that has no resources in its state; `-f` deletes it anyway                                                                                                                                               |

`CLAY_WORKSPACE=<name>` runs one command on a workspace, over the selected one.

`clay plan --detailed-exitcode` tells a script what the plan found. It exits 0 when an
apply would do nothing, 2 when an apply would do something, and 1 on an error. Without the
flag, a plan that works exits 0.

`init`, `plan`, `apply`, `destroy`, `state mv`, `state rm`, `state push`, `workspace new` and
`workspace delete` take the state lock, and stop at once when another run holds it.
`--lock-timeout <seconds>` makes them wait: the command says who holds the lock and tries
again, 1 second later, then twice as long each time up to 16, until the time is gone.
Ctrl-C while it waits exits at once. Once the lock is held, the first Ctrl-C stops a
command that has written nothing yet, or lets what was started finish, and the lock is
released. Once Clay says that another one exits at once, it does, and may leave the lock.
SIGTERM, and the SIGHUP of a closed terminal, act as the first Ctrl-C does, and do not
make a command that is finishing exit at once. The same signal twice within half a second
counts once. A command that a signal stopped exits 130 for Ctrl-C, 143 for SIGTERM and 129
for SIGHUP; one that went on to its end exits as it would have without the signal. A
terminal closed at a question also closes the input, and the command may exit 1 for that.
A run that dies keeps the lock. The error names its id, and the workspace as
`CLAY_WORKSPACE=<name>` where the backend keeps workspaces. `clay force-unlock <id>` with
that variable set releases it.

A saved plan carries the configuration it was made from and the state it was planned
against. `apply` runs that configuration, not the one on disk now, and refuses the plan
if the state has changed since, or if another workspace is in use.

## Resources

| Type            | Attributes                                                                                                                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local_file`    | `path` (replaces when it names another file); `content`, the text, or `content_base64`, the bytes in base64. Give one of the two. The `http` and `local_file` data sources give base64 too                                                                                                                    |
| `random_string` | `length`, `special` (`false` if left out), both replace on change; the string is its `id` and its `result`                                                                                                                                                                                                    |
| `null_resource` | `triggers`, a map; a change replaces it, so it gets a new `id` and its provisioners run again                                                                                                                                                                                                                 |
| `command_exec`  | `command`, `cwd`; runs on create and on every update, and keeps what it printed in `stdout`, null where it is not UTF-8                                                                                                                                                                                       |
| `rest_object`   | `path`, which replaces on change; `data`, an object sent as JSON; `update_method`, `PUT` or `PATCH`; `id`, given where the client picks it, which puts the object at `path/id` and replaces on change; `id_key`, the keys that lead to the id in what the POST answers, `["id"]` by default; gives `response` |

Each has an `id` the provider makes and keeps until the resource is replaced: the file's
path as written, the string, a random UUID, or the id the server gave. A relative `path`
or `cwd` is read from the root module's directory, so a copy of the project with its
state names its own files. Only the provider makes `id`, `result`, `stdout` and
`response`, so setting one in the configuration is refused; `null` sets none. A value made from a sensitive one is sensitive too:
`local_file.id` where `path` is, `stdout` where `command` or `cwd` is, `response` as a
whole where a part of `data` is.

`rest_object` comes from `@clay/provider-http`, and a `provider "http"` block gives `url`,
where the API is. A create sends `data` in a POST to `url` and `path`, and takes `id` from
the answer's `id` key. The object is then at `path/id`, and `response` holds it as the last
GET read it. A change to `data` sends it in a PUT to `path/id`, so the object keeps its
`id`; `update_method = "PATCH"` sends it in a PATCH, whole, for an API that takes no PUT.

A refresh compares the keys `data` sets with what the GET reads, so a value changed
outside Clay shows, and the next apply puts it back. A key the server adds is left out, in
an object and in each item of an array as long as the one set. A key it does not give
back, such as a password, or gives as null counts as unchanged. A key set to null takes
the server's value.

A GET that answers 404 means the object is gone, and so does a DELETE that answers
404 or 410. Any other answer outside 2xx fails, with the start of what the server said,
or with the status alone where a value the request may carry is sensitive.
Where the POST made an object but the GET after it fails, the object stays in state,
tainted, and the next plan replaces it. Where the PUT is done but the GET after it fails,
the next refresh reads what the PUT left.

The `provider "http"` block also says how a `rest_object` request is tried, with the names and defaults
of the `http` backend: `retry_max` (2), `retry_wait_min` (1) and `retry_wait_max` (30)
seconds, and `timeout` (30) seconds for one try. A GET, PUT or DELETE that gets no answer,
a 429 or a 5xx other than 501 is tried again. A POST is tried again only after a 429: one
with no answer, or a 5xx, may have made the object, and another would make a second.

The block sends credentials with every `rest_object` request. `headers` is a map sent as
it is, such as `Authorization = "Bearer ${var.token}"`, and takes the place of the
`Accept` or `Content-Type` Clay would send. `username` and `password` send basic auth; a
username alone goes with an empty password. A password with no username, a username with a
colon, a username beside an `Authorization` header, a header set twice in two cases, or
`Content-Length` is refused. `password` is sensitive; mark a token in `headers` sensitive
where it comes from, such as a `sensitive` variable. `query` is a map added to the address
of every request, for an API that takes its key there; `url` takes no `?`. Clay names the
query in no message, but a server may repeat it in its answer, so mark a key in it
sensitive too. While a credential or a query value is not
known until apply, no request is sent, as one without it would be answered as for no one.

An API that signs in with OAuth2 takes `oauth_token_url`, `oauth_client_id` and
`oauth_client_secret`, with `oauth_scopes` and `oauth_params` where it asks for them. Clay
asks the token URL for a token with the client credentials grant, and sends it as
`Authorization: Bearer` with each request. The id and secret go in a basic auth header,
or in the body where the server refuses the header. A token is asked for once a run, and
again 30 seconds before the `expires_in` it came with. `oauth_client_secret` is sensitive,
and a message about the token names only a standard error code, such as
`invalid_client`. OAuth2 beside
`username` or an `Authorization` header is refused.

For an API whose certificate a company CA signed, `ca_certificate_pem` holds the PEM text
of the CAs to trust, in place of the ones Node and the system trust.
`client_certificate_pem` and `client_key_pem` hold the PEM text of a certificate shown to
a server that asks who the client is, and are given together. `client_key_pem` is
sensitive. Read a file with `file("certs/ca.pem")`, or pass the text in a variable from
CI. The text is read as the provider is configured, so a wrong one is refused at the block
before any request; a file name given in place of the text is refused too. An encrypted
key, or a key that is not the certificate's, is refused, and so is any of the three where
neither `url` nor `oauth_token_url` is https. They serve the token request too. There is
no setting that turns the check of the server's certificate off.

An `import` block takes over an object the API already has. Its `id` is the server's id
for the object, and the block's `path`, which must be known at plan, says where it is. The
import reads the object as a refresh does, so only the keys `data` sets count. Where `data`
holds a value not known until apply, the import takes the server's value.

## Data sources

| Type         | Attributes                                                                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local_file` | `path`; gives the file's `content`, null where it is not UTF-8, and `content_base64`                                                                                                                           |
| `http`       | `url`, `method`, `request_headers`, `request_body`, the retry and certificate settings; gives `status_code`, `response_body` (null where the body is not UTF-8), `response_body_base64` and `response_headers` |

`http` comes from `@clay/provider-http`, which comes with Clay: name it in
`clay { providers = { http = "@clay/provider-http" } }` and install nothing. `method` is
`GET`, `HEAD` or `POST`, and `GET` where it is left out. An answer outside 2xx fails the
read, so an error page never stands for the value. An `http` data source takes
the retry settings of `provider "http"`, with the same names and defaults: `retry_max`
(2), `retry_wait_min` (1) and `retry_wait_max` (30) seconds, and `timeout` (30) seconds
for one try. A GET or HEAD that gets no answer, a 429 or a 5xx other than 501 is tried
again; a POST only after a 429. It takes `ca_certificate_pem`,
`client_certificate_pem` and `client_key_pem` too, with the rules they have in
`provider "http"`, where its own `url` is https. It reads none of them from the block, so
give them to each data source that needs them. A header sent more than once is joined
with `, `. A `url` with a username or password in it is refused, here and in
`provider "http"`, since every message that names the address would print them.

A GET or HEAD follows a redirect, up to 10 in a row, and each address gets its own tries.
A POST follows none, and neither does any read from `https` to `http`. The same server is
the same protocol, name and port, and `https` in place of `http` where both use their
default port. Only that server gets the client certificate, `request_body` and every one
of `request_headers`. Another server gets `Accept`, `Accept-Language` and `User-Agent`
alone, since any other header may hold a secret, and a read with a `request_body` stops
there. An address after that gets no more, on the first server either. A read that fails
past that point says what was no longer sent; where a server needs it, name its address in
`url`. `ca_certificate_pem` counts for every address. `rest_object` follows no redirect.

## How a run goes

1. The parser turns the `.clay` files of the directory and of every module they name
   into a tree, with the file, line and column on every node.
2. The graph builder links each resource, variable, local and output to what it reads,
   and sorts them so nothing runs before what it needs. A cycle, a reference to nothing
   or an attribute the schema does not have stops here, before any provider reads.
3. During planning, as each resource is reached, its objects in state are read back
   from its provider, so a change made by hand shows up. One the configuration dropped is read
   once planning is done. A resource found gone is made again, or forgotten if the
   configuration dropped it. `plan` and `apply` take `--refresh=false` to skip this and
   plan against the state alone. An apply writes what was read, even when nothing else
   changes. A saved plan is applied as it was made, so `apply <plan>` reads nothing and
   refuses the flag. A read that returns a value not known, or a name the schema does
   not have, stops the run as a bug in the provider.
4. Each value is resolved once what it reads is, so blocks that do not read each other
   are planned together, ten provider calls at once or as many as `--parallelism` says.
   Each is held to the type its schema names. The provider checks it and plans what the
   resource will hold: a value it computes is known after apply once anything changes,
   unless it can work it out sooner, as `local_file` does its id from its path.
   It also says which changes replace the resource. A plan that changes a value the configuration sets is refused. The
   planner compares each plan with the state and lists the actions: create, update,
   replace, delete, or nothing.
5. `apply` runs each action once what it reads is done, ten provider calls at once or as
   many as `--parallelism` says, which a saved plan takes too. It deletes in reverse
   order. It writes the state whole before the first action and after the last, and in
   between adds a line for each action to `clay.state.json.journal`, so a failure, or a
   run that is killed, leaves everything done before it on disk; the state is read with
   the journal's lines over it. When one fails, nothing that reads it starts, the rest
   goes on, and every failure is reported at the end. Each root output is set in the
   state as it resolves, so one that reads what failed keeps its old value, and one no
   longer declared goes. Before each create, update or replace, the provider plans it
   again with what is known by then. A value the plan showed that comes out different,
   or a replace where the plan showed an update, stops the run before it changes. What
   the provider returns is held to that plan. The state is written to a temporary file
   and renamed, and `clay.state.json.bak` keeps the state from before the run. Where that
   state and its journal are too large to join, about 512 MB, the journal is kept beside
   it as `clay.state.json.bak.journal`: to go back, copy both, to `clay.state.json` and
   `clay.state.json.journal`. A lock file stops two runs at once. The first Ctrl-C starts
   nothing new, waits for what runs, saves it and unlocks; a second exits at once. SIGTERM
   and SIGHUP act as the first Ctrl-C does. A terminal sends Ctrl-C, and SIGHUP when it
   closes, to a `command_exec` command too, which then fails.

An error says where it was written:

```
Planning failed: var.tags is a tuple and cannot be joined into a string

  on modules/app/main.clay line 4, in resource "local_file" "a":

  4:   content = "tags: ${var.tags}"
                          ^

  in module.app
```

A control character in an error, from the configuration, a path or a provider, prints as
a character of its own, `␛` for an escape, so it cannot move the cursor or start a terminal
sequence.

`plan`, `apply`, `state` and `output` write a control character or direction mark in a
quoted value, key or address as JSON does, `"a\u007f"`, so `output --json` reads back as
the same value.

## Packages

| Package          | Does                                                           |
| ---------------- | -------------------------------------------------------------- |
| `parser`         | Turns `.clay` files into an AST                                |
| `graph`          | Dependency graph, sorted into layers                           |
| `provider`       | What a provider implements: `Provider`, `Schema`, `Type`       |
| `core`           | Types the engine packages share: addresses, state, marks       |
| `http`           | Sends an HTTP request, with a timeout and the system's CAs     |
| `state`          | Reads and writes state, with a lock and a backup               |
| `planner`        | Compares config with state and lists the actions               |
| `orchestrator`   | Loads modules, resolves references and runs the plan           |
| `cli`            | The `clay` command                                             |
| `provider-aws`   | The `s3` state store                                           |
| `provider-azure` | The `blob` state store                                         |
| `provider-http`  | The `http` data source and `rest_object`                       |
| `provider-local` | `local_file`, `random_string`, `null_resource`, `command_exec` |

Inside `orchestrator/src`, a folder imports only from the folders above it.
`Orchestrator.ts` holds the engine and `index.ts` names what the package gives; the other
files beside the folders are shared by all:

| Folder        | Does                                                         |
| ------------- | ------------------------------------------------------------ |
| `values`      | Holds a value with its type and sensitive marks, converts it |
| `config`      | Reads the files, loads the module tree, holds each scope     |
| `instances`   | Expands `count` and `for_each` into instances                |
| `providers`   | Calls a provider and checks what it returns                  |
| `expressions` | Evaluates expressions, functions and operators               |
| `graph`       | Builds the dependency graph from the blocks                  |
| `walk`        | Reads what a check, a plan and an apply all read of a block  |
| `plan`        | Plans each resource and orders the apply                     |
| `checks`      | Refuses a configuration or a plan before anything runs       |
| `run`         | Wires one run together, loads it and applies the plan        |

The main files in `state/src`:

| File              | Does                                                                      |
| ----------------- | ------------------------------------------------------------------------- |
| `StateManager.ts` | Locks the state, reads it and writes it                                   |
| `StateBackend.ts` | The interface every backend implements                                    |
| `stateFile.ts`    | Parses, checks and serializes a state                                     |
| `journal.ts`      | Writes journal lines and replays them over the state                      |
| `entries.ts`      | Moves resources and cleans up dependencies, for `state mv` and `state rm` |
| `pushedState.ts`  | Decides whether `state push` writes a file over the state                 |
| `lockInfo.ts`     | Who holds a lock, and the lock errors                                     |
| `lockWait.ts`     | The wait for a held lock: timeout and retry delays                        |
| `backends`        | The backends, built from the `backend` block or from `.clay/backend.json` |

The main files in `parser/src`. A file is parsed in two steps: first the syntax, then what
each block means.

| File                  | Does                                                                             |
| --------------------- | -------------------------------------------------------------------------------- |
| `Lexer.ts`            | Turns source text into tokens                                                    |
| `tokens.ts`           | The token types                                                                  |
| `TokenStream.ts`      | Steps through the tokens                                                         |
| `BodyParser.ts`       | Parses attributes and blocks, without knowing the block types                    |
| `body.ts`             | The types `BodyParser` returns                                                   |
| `ExpressionParser.ts` | Parses expressions                                                               |
| `blocks`              | Checks and decodes each block type: `resource`, `variable`, `moved` and the rest |
| `ast.ts`              | The AST types                                                                    |
| `reference.ts`        | Parses references like `var.name` and prints them back                           |
| `Parser.ts`           | Runs both steps, and checks what must hold across a module's files               |

## Adding to Clay

### A backend

A place that keeps texts by key, writes one only where none exists, and deletes one only
if it is unchanged is a state store, which a provider package gives. Any other place is a
backend of Clay's own:

1. Write a class in `packages/state/src/backends` that implements `StateBackend`. `lock`
   throws `StateLocked` when another run holds the lock. `unlock(id)` releases only the
   lock with that id that this run took, and `forceUnlock(id)` the lock with that id
   whatever run took it. `choice.settings` lists every setting, defaults included, because
   `init` saves it and builds the backend again from it.
2. Write a function `(settings, workingDir, env)` that returns the backend. Check the
   setting names with `checkNames`, and reject a bad value with
   `settings.refuse(problem, name)` so the error shows its line. Read secrets from `env`,
   not from the block: the block is copied into `.clay/backend.json` and into saved plans.
3. Add the function to `BACKENDS` in `build.ts`.
4. Add unit tests in `packages/state/tests` and end-to-end tests in
   `packages/cli/tests/e2e/state`. Document the settings under Backend in
   `docs/LANGUAGE.md`.

### A state store

1. Export a function `stores` from a provider package, a `StoresPackage` from
   `@clay/provider`. It is given the same kit as a provider and returns each store by its
   name. Import only types from `@clay/provider`, as a provider does. The package may give no provider. `providers/aws` is an example.
2. A store lists its `settings`, each a `text`, a `url` or a `flag`. Clay checks the block
   against them. `key` is Clay's own. `secrets` names the credentials a block must not
   hold, and where each is read instead.
3. `place` names where a key is, and Clay tells places apart by it: two places never give
   one text. `open` returns a `TextStore` and sends no request. It refuses a bad value with
   `refuse(name, problem)`, so the error shows its line. It reads credentials from `env`.
4. A request with no answer throws the kit's `NoAnswer`: the text may be written all the
   same, and Clay says how to free a lock that may be held. `version` changes with each
   write. `get` gives the bytes the store holds, and Clay refuses a state that is not
   UTF-8. Clay refuses an answer the contract does not allow, as a lock with no version.

### A resource

1. Write a class in `providers/local/src/resources` that implements `ResourceHandler`. A
   data source implements `DataSourceHandler` and goes in `dataSources`.
2. Add it to the `handlers` map in `providers/local/src/index.ts`, or to `dataHandlers`
   for a data source. The provider's type list comes from these maps.
3. Add tests in `providers/local/tests` and end-to-end tests in `packages/cli/tests/e2e`.
   Add a row to the Resources table above.

### A provider

1. Write a package that implements `Provider` from `@clay/provider`, and depends on that
   package only. Its default export is a `ProviderPackage`: a function that makes a
   provider from the `ProviderKit` Clay gives it and a `RunPlace`, whose `root` is the
   root module's directory. Read a relative path from `root`: providers share Clay's
   process, so a package that calls `process.chdir` fails. Take values such as
   `UNKNOWN`, `ExactNumber` and `types` from the kit and import only types from
   `@clay/provider`, since another copy of that package has an `UNKNOWN` and an
   `ExactNumber` the engine does not know. Its `name`
   is what a configuration calls it, such as `local`. Its `resources` and `dataSources`
   list the types it handles. `getConfigSchema` names what a `provider` block for it may
   set, and `configure` is given those values. `validateConfig` checks them first, in
   `clay validate` too, where a value may not be known yet. Clay hides why a call failed
   where a sensitive value was sent, so throw the kit's `Refusal` for a reason Clay may
   show. `new Refusal(message, { quotes: ['url'] })` says the message quotes the value of
   `url` and no other; with no `quotes` it names settings alone. Clay shows it where none
   of those settings was sent sensitive and the message holds no sensitive value. A call
   on a resource or a data source counts the provider block's values as sent too, and
   `quotesConfig` names the settings of the block the message quotes. A server can
   put any value it was sent in its answer. So a message with the server's text must name
   every setting sent, and Clay often hides it. Give a second `Refusal` without that text
   in `shorter`; Clay shows it where it hides the first.
2. Install the package in a project with npm and name it in the root module:
   `clay { providers = { cloud = "clay-provider-cloud" } }`. The key is the provider's
   `name`. CommonJS and ESM both work; a package with `exports` gives its entry under
   `default` or `require`, not `import` alone. If two providers have the same name or list
   the same type, Clay stops with an error. Each plan and apply makes its own instance and calls its
   `configure`, where it has one, before it asks it anything. The instance made at
   registration is never configured: it gives the name, the types and the schemas, and
   checks every block with `validate`. `clay validate` asks only that one, so it needs no
   credentials.
3. Await all the work of a call before it ends. Clay exits when the command is done and
   does not wait for a timer, a connection or other work a package left running.
4. Where a create takes more than one step, give the object to `made` as soon as it
   exists, with what `read` and `delete` need to find it. If a later step fails, Clay
   keeps that object, tainted, and the next plan replaces it.

## Develop

```sh
npm ci
npm run build
npm test
npm run test:s3
npm run test:azure
npm run lint
npm run type:check
npm run format
```

A commit runs eslint and a prettier check on the staged files; CI runs the format check,
lint, type check, build and tests on every push and pull request. `npm run test:s3` runs
the tests that need a real S3 server, at `CLAY_S3_ENDPOINT` with the keys in
`CLAY_S3_ACCESS_KEY` and `CLAY_S3_SECRET_KEY`. CI starts RustFS for them; locally:

```sh
docker run -d -p 9000:9000 -e RUSTFS_ACCESS_KEY=clay-test -e RUSTFS_SECRET_KEY=clay-test-secret rustfs/rustfs:1.0.0
CLAY_S3_ENDPOINT=http://127.0.0.1:9000 CLAY_S3_ACCESS_KEY=clay-test CLAY_S3_SECRET_KEY=clay-test-secret npm run test:s3
```

`npm run test:azure` runs the tests that need a real Azure Blob server, at
`CLAY_AZURE_ENDPOINT` with the account in `CLAY_AZURE_ACCOUNT` and its key in
`CLAY_AZURE_KEY`. CI starts Azurite for them; locally, with Azurite's own account and key:

```sh
docker run -d -p 10000:10000 mcr.microsoft.com/azure-storage/azurite:3.37.0 azurite-blob --blobHost 0.0.0.0 --skipApiVersionCheck
CLAY_AZURE_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1 CLAY_AZURE_ACCOUNT=devstoreaccount1 CLAY_AZURE_KEY=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw== npm run test:azure
```

`docs/TASKS.md` lists what comes next.

## License

ISC
