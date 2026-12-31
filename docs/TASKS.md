# Tasks

What Clay does today is in the README and `LANGUAGE.md`. This is what comes next, in the
order it is worth doing. Terraform is named where it has solved the same problem.

## Bugs

Wrong behaviour, each seen and reproduced. These come before everything below, one
change each.

- [x] A module that names itself, or two that name each other, overflow the stack.
      `ModuleLoader` keeps no record of the directories on the path it is loading, so a
      `source` cycle recurses until Node dies. The graph refuses a reference cycle by
      name; a module cycle should be refused the same way
- [x] A module input the module never declares is accepted, and a misspelled one falls
      back to the default in silence. `declareInputs` sets every attribute of the
      `module` block as a variable, and nothing checks the module has a `variable` of
      that name; `contnet = "x"` applies the default and says nothing. Terraform: "An
      argument named "contnet" is not expected here"
- [x] A reference that reads deeper than what it names drops the parts in between in
      silence: `var.v.bogus` gives the variable, and `local_file.a.tags.content` reads the
      `content` attribute as if `tags` were never written. Both were seen in a plan that
      said nothing. Every part is read or refused, never dropped
- [x] An attribute a `variable` block does not use is accepted in silence.
      `declareVariables` reads `default` and nothing else, so `descriptoin = "x"` is
      dropped and `defualt = "x"` is reported as `variable "v" has no value`, which names
      the wrong problem. `type` and `description` are read by nobody either, so what a
      `variable` block may hold is the call the fix makes
- [x] A module that declares `variable "source"` can never be given one. `declareInputs`
      skips the key, because the caller's `source` is the module's path, so a declaration
      with a default falls back to it in silence and one without fails with
      `module.m: variable "source" has no value`, which names the caller's input as
      missing when it was written. Terraform reserves the name and refuses the
      declaration
- [x] A resource named `a.b` is created and can never be addressed again. The parser
      takes any string as a name, `Address.toString` joins with dots and `Address.parse`
      splits on them, so `state show`, `state rm` and a reference all fail on the key an
      apply wrote. The same for a type or name spelled `module`. A name is an identifier,
      as in Terraform
- [x] `LocalBackend.write` swallows every backup failure, not only "nothing to back up".
      The `catch` around `access` and `copyFile` is bare, so when the backup cannot be
      written the old state is replaced anyway, with no backup and no message. Only
      `ENOENT` on `access` means a first write
- [x] A map key can impersonate the unknown value. `UNKNOWN` is a plain object with the
      key `@@clay/unknown`, so `triggers = { "@@clay/unknown" = true }` is unknown to the
      planner and plans an update forever. A sentinel is something a configuration cannot
      spell
- [x] An integer above 2^53 is rounded in silence: `12345678901234567890` plans as
      `12345678901234567000`. A number is kept exactly from the configuration to state,
      a plan file and a provider, as Terraform keeps it
- [x] A reference in a `variable` default that a module call gives a value in place of
      is never checked. `default = var.nope` in a module called with `x = "given"` is
      valid to `clay validate` and plans, while the same module called without `x` is
      refused with `variable "nope" is not defined`. The graph keeps the caller's input
      under the variable's key and drops the default, so nothing reads it. A default is
      a constant now, as in Terraform: a reference or a function call in it is refused
      where it is written
- [x] A block that makes no instance is never read. `tolist([1, true])` in a resource
      with `count = 0`, in an output of a module called with `count = 0`, or given to its
      untyped variable is valid to `clay validate`; with `count = 1` it is refused. A
      template also stopped at its first part not known yet, so a mistake after it passed
      the plan. Every value is read once now, as written, and held to the type of the
      attribute or variable it is given to: a reference is not known yet, of the type its
      variable or schema names, and a for over a collection not known yet reads its body
      once. Terraform reads each block once the same way
- [x] A saved plan made an instance its `count` no longer gave. With
      `count = length(data.local_file.size.content)` and the file shorter by the apply, the
      plan's last index was still created. An apply read `for_each` again and never
      `count`; it reads both now and refuses an index or a key they do not give
- [x] A saved plan was held to the instances the apply reads in one direction only. With
      `count = length(data.local_file.size.content)` and the file longer by the apply, the
      new index was skipped in silence; with the plan deleting the last index and the file
      longer again, it was deleted though the count gave it. `for_each` did the same. A
      plan carries what its data sources gave now, so an apply reads the count its plan read
- [x] A data source forgot what it was given. With `data "local_file" "f" { path = "x" }`,
      `data.local_file.f.path` read as `null`: an output showed nothing for it, and
      `"${data.local_file.f.path}"` was refused as null. The read returned only `content`,
      and an attribute it left out became null, the one the block set among them.
      Terraform's provider returns the arguments with what it read. Clay keeps what the
      configuration gave, and refuses a read that changes it as a provider bug
- [x] A plain `clay apply` read module files twice: once for the plan, and again after
      the confirmation. With `count = 2` in `m/main.clay` changed to `count = 3` in
      between, the output said 3 though the plan showed 2; with the plan deleting index 2
      and the file back at `count = 3`, the same. An error in the run quoted the changed
      file. Terraform holds the configuration it planned in memory. Now a plain apply
      runs the files its plan read, as `apply <plan>` does
- [x] A name after a dot was read as a `for_each` key, so a reference with its key left
      out was read as another instance and refused for the wrong reason. With `for_each`
      on `local_file.f`, `content = local_file.f.content` in another resource gave
      `content is an object, where local_file takes a string`; with `for_each` on
      `module.web`, `module.web.path.x` gave `module "web" has no output "x"`. Terraform
      reads a key only in brackets. Now a key is written in brackets, as in
      `local_file.f["key"]`, and a name after a dot there is refused as a missing key
- [x] An object a provider gave back with an optional attribute as `null` was refused as
      a provider bug. With an object type whose `b` is optional, a configuration that set
      `{ a = "1" }` and a provider that returned `{ a = "1", b = null }` failed, for a
      resource at apply and for a data source at read, since the two objects had
      different keys. Now an object of a schema's type holds every attribute, and an
      optional one left out is `null`, from the configuration and from a provider alike,
      as in Terraform and as a variable's type already did. A provider that gives it a
      value the configuration did not is still refused, by the attribute's name
- [x] One plan could read a module file twice. Two `module` blocks with the same `source`
      each read it, so a file changed between the two reads was planned from two versions,
      and `plan --out` saved only the second. Now a load reads each file once
- [x] An error's source line is read off the disk again. `plan`, `validate` and a plain
      `apply` that fails to plan described a positioned error from `DiskFiles`, so a file
      changed after it was parsed showed the caret under a line of the new version. Now
      each command reads a file once and quotes what it read
- [x] A default of the wrong type was reported at the value that left it to the default,
      not at the default. With `type = object({ port = optional(number, "eighty") })` and
      `{}` given, the caret was under `{}`, for a variable, an output, and a variable a
      data source read at load. Now every default is checked as the configuration loads,
      before anything reads it
- [x] A plan that named a data source the run never read was accepted in silence. Run
      with a configuration that has no such block, or whose module makes fewer instances,
      the value the plan carried was dropped and one it left for the apply was never read.
      Now it is refused as a resource action with no block is: before anything runs when
      the block is gone, and before the block is read when only the instance is
- [x] A plan and a configuration that differed in their outputs ran in silence. With an
      output the plan showed and the configuration lacked, the run ended with no such
      output; with one the configuration had and the plan never showed, the run wrote it
      to state. Now the names are checked before anything runs. Terraform works an output
      out again at apply and compares nothing
- [x] An output whose value at apply was not the one the plan showed was written in
      silence. The names were checked, the values were not: a plan that showed
      `url = "http://x"` run with a configuration that gave `"http://y"` ended complete.
      Now each root output is held to the plan as the run reaches it, as a resource's
      values are, so one that reads nothing stops the run before anything is made.
      Terraform works an output out again at apply and compares nothing
- [x] A resource the configuration declares and the plan had no action for was skipped
      in silence: with `resource "local_file" "b"` added to the `config` in a plan file,
      `apply` said it was complete and `b` was never made. Now it is refused, as a data
      source there is, before any instance of the block runs. Terraform builds the apply
      from the plan alone and says nothing
- [x] A data address in a plan file was checked in the run, not at the file. One that
      was no address was shown by `apply` and then failed with no file named, and one in
      both `dataSources` and `readAtApply` was taken from the first and never read. Now
      the file is refused as it is read, with the address and what is wrong with it
- [x] A data source in a module that makes no instance was never read. With
      `data "local_file" "f" { path = ["x"] }` in a module called with `count = 0`,
      `clay validate` said the configuration was valid; with `count = 1` it was refused.
      Every block was read once as written but the data block. Now each of its values is
      read the same way and held to the type its schema names. Terraform validates a data
      block once the same way
- [x] `clay validate` refused a `count` or `for_each` only an apply knows, which a plan
      can accept. With the resource `local_file.size` applied and
      `count = length(data.local_file.f.content)` on a data source that reads it,
      `clay plan` made its instances and `clay validate` refused it with
      `count must be known when planning`: it plans against an empty state, where the file
      is still to be made. Now such a block makes no instance in a check, on a resource, a
      data source and a module call, and what reads it is not known yet. It is still
      checked once as written, and one whose type no apply can make right is refused:
      `count = data.local_file.f.content` is a string. A plan refuses it as before.
      Terraform's validate does not expand `count` either
- [x] An apply stopped with Ctrl-C leaves its lock, and what was running is never
      recorded. With `command = "sleep 3; touch made.txt"` and a SIGINT after a second, the
      process exits 130, `made.txt` appears, the state holds nothing and
      `clay.state.json.lock` stays, so the next apply fails on the lock and the next plan
      creates it again. Terraform starts nothing new on the first Ctrl-C, lets what runs
      finish, writes the state and unlocks. Now the first Ctrl-C starts nothing new, waits
      for what runs, saves the state, unlocks and exits 130, and a second exits at once
      and leaves the lock. `state mv` and `state rm` finish and unlock the same way
- [x] A failed apply drops every root output from state. `PlanRunner.run` deletes
      `state.outputs` before the first action and writes them only at the end, so one
      failed resource leaves `clay output` empty and the next plan shows every output as
      new. `state mv` and `state rm` drop them the same way. Terraform keeps them. Now
      the state keeps the outputs of the last finished run, and `state mv` and `state rm`
      leave them as they are
- [x] `clay apply` answered with anything but `yes`, or run with stdin closed, prints
      "Apply cancelled." and exits 0, so a pipeline without `-y` passes. Terraform exits 1.
      Now both exit 1, and closed input says to run with `--yes`
- [x] A dependency and what reads it, both replaced, are replaced one at a time: with
      `local_file.b` reading `local_file.a.id` and both paths changed, `a` is destroyed and
      made again before `b` is destroyed, so the old `b` outlives what it read. Each replace
      deletes and creates inside its own layer. Terraform destroys the dependent first.
      Now, before a replace destroys its object, what is going away and reads it, by the
      dependencies in state, is destroyed first, readers first: a replace, a delete, a
      deposed object. A replace destroyed early only creates in its own turn
- [x] A `create_before_destroy` replace whose old object reads a plain replace only in
      state outlives what it read. With `x1` using `a1`, and `a` renamed `a2` while `x`
      turns into `x2` with `create_before_destroy` and no `uses`, the apply makes `x2`, then
      fails on `a1 cannot be destroyed while x1 uses it`: the deposed `x1` waits for the
      deletes. Forced create first goes by the configuration alone. Terraform orders it by
      the dependencies in state: `x2`, then `x1` destroyed, then `a1`, then `a2`.
      Now the apply walks one graph: the configuration's, with a node for each object
      destroyed apart from its block, ordered by the dependencies in state. The deletes no
      longer wait for the end
- [x] An order that waits for itself is refused only at apply, after the plan was shown
      and approved, and with no line. Now the plan refuses it too, at the block of the
      create-first replace the loop runs through. Terraform builds the apply graph at plan
      to find such loops, and names no line
- [x] A replace destroyed before its turn is not reported when its create never runs. If
      `b1` is destroyed so that `a1` can be, and the apply then fails on `a` or is
      interrupted, the output names only `rec.a`, and nothing says `b1` is gone. The state
      is right, and the next plan shows `b` to create. A plain replace whose create fails
      did not say its old object was gone either. Now both are reported,
      `- rec.b destroyed, to be made again`. Terraform reports each half of a replace on
      its own
- [x] A resource that stays and used a plain replace only in state is updated after the
      replace destroys the old object. With `b1` holding `a1` in place, and `a` renamed
      `a2` while `b` stops holding it, `a1` and `b` run together, and a cloud refuses to
      destroy `a1` while `b1` holds it. The same holds for a delete that has to go before a
      plain replace: it does not wait for what stays and holds it. Any other delete waits.
      An order that waits for it can close a loop through the configuration. Terraform
      updates `b` after `a1` is destroyed. Now every object going away waits for what stays
      and reads it to be updated. Where what stays reads the replace that object goes
      before, no order holds both, so that wait is dropped and the apply runs as before
- [x] Renaming a resource whose new object is the old one destroys it. With
      `local_file "c" { path = "f.txt" }` renamed to `"d"`, the apply creates `d`, then deletes
      `c`, which removes `f.txt`, and says it completed. `create_before_destroy` does the
      same where the new path spells the old file another way, `./a.txt` and `a.txt`. Two
      blocks with one path write over each other. Now a provider may name the real thing
      an object is, and a plan with two objects that are one thing is refused at the
      block, a rename with the `clay state mv` that fixes it
- [x] Spelling a path another way, `./a.txt` for `a.txt`, replaces the file. With
      `create_before_destroy` the plan is refused instead. Terraform's `local_file` replaces
      it too: its `filename` is compared as written. Now a path that names the file the id
      already is updates it in place
- [x] Two objects that are one file go unseen where the path is known only at apply, as
      `path = "${random_string.x.result}.txt"`. Now the apply checks each create and update
      before the provider runs it, against what the state holds then and what the run is
      making. An object already destroyed counts no more, since it can remove nothing
- [x] Two paths that are one file through a symlink, or through case on a file system that
      ignores it, `A.txt` and `a.txt` on macOS, are taken for two files. A rename between
      them replaces the file, and with `create_before_destroy` destroys it. Now a file is
      named as the disk names it, in the case it has, through the links in its
      directories. A link at the end is a file of its own, since a delete removes the link
- [x] Two new paths that differ only in case, `new/A.txt` and `new/a.txt` where neither
      exists, are taken for two files on a file system that ignores case. Both blocks write
      the one file; the next plan refuses them, since it then exists. Now a part not made
      yet is named in one case where the nearest directory that exists ignores case, `ß`
      and `SS` as `ss`, as macOS folds them. The directory is asked by finding one of its
      names in another case, so nothing is written
- [x] A new file's name changes once it is made: in the case it was written, where before
      it was folded. At apply, two blocks in one layer whose paths differ only in case and
      are known only then can each be checked on either side of the other's create, and
      both write the one file. Now a provider gives each thing a key, the same before it is
      made and after, and a name for messages. A file's key has every part in one case
      where its directory ignores case; its name keeps the case on disk, or as written where
      not made yet
- [x] The delete order is worked out in exponential time. `reaches` in `deleteEdges` walks
      every path with no record of what it has seen, so a ladder of 56 resources that each
      read the two before takes 23 seconds to destroy, and the time doubles every two more.
      It depends on the order of keys in the state file. Now the walk records what it has
      seen, so a ladder of 200 orders at once
- [x] A plan file's action is checked only in part where the file is read. A `resourceType`
      left out is refused after "applying..." as `"undefined.a"`, a `name` of `5` is shown
      as `local_file.5` before it is refused, an attribute node of an unknown type fails as
      `Cannot read properties of undefined (reading 'kind')`, and `dependencies: [42]` is
      written to state. A schema's `sensitive` flag is not checked to be a boolean, and the
      state's `dependencies`, of a resource and of a deposed object, are not checked to be
      strings. Now each is checked where the file is read, and a dependency must be an
      address. The file no longer carries each block's expressions: the apply takes them
      from the configuration the file carries, which the parser checks, as Terraform
      evaluates its configuration snapshot
- [x] `state mv`, `state rm` and a count move rewrite the dependencies of resources and
      leave those of deposed objects naming the old address, so the delete order of that
      deposed object is lost. `mapDependencies` walks `state.resources` only. Terraform's
      `state mv` clears the dependencies of current objects and leaves deposed ones. Now
      deposed objects are rewritten too
- [x] `clay state mv` takes a destination no configuration can spell:
      `clay state mv random_string.r 'random_string.has space'` succeeds, and the next plan
      destroys it. `Address.parse` checks no name against the identifier rule. Terraform
      reads the address with the configuration's syntax. Now every address read from the
      command line, a state file or a plan file is held to the configuration's name rule,
      and so is an output name in a state file
- [x] `command_exec` quotes a sensitive value when its command fails: with
      `command = "false ${var.token}"` and `var.token` sensitive, the apply prints
      `Command failed: false s3cr3t-token`. Node's `exec` error holds the whole command.
      The engine hid a provider's message only at validate and plan. Terraform's
      `local-exec` hides the output but quotes the command in its error. Now the reason
      of every provider call given a sensitive value is hidden, at apply and refresh too
- [x] A `command_exec` whose command prints a sensitive value, `echo ${var.token}`, keeps
      it in `stdout`, which is not sensitive, so `clay state show` prints it. A value a
      provider computes was sensitive only where its schema marked it always. Terraform has
      the same gap; `local-exec` hides its output and `terraform_data` needs
      `sensitive = true`. Now a schema can mark a computed attribute sensitive with the
      attributes it is made from: `stdout` is sensitive where `command` or `cwd` is, and
      `local_file.id` where `path` is, through `ignore_changes` too
- [x] Writing out a value the provider already takes as its default replaces the resource.
      `special = false` added to a `random_string` that left it out plans a replace, since
      `special` is `forceNew` and a left-out value is not `false`. The provider contract
      has no defaults. Terraform's plugin framework has `Default`, planned where the
      configuration is null. Now a schema gives a default, and the plan holds it
- [x] `clay output --json` with no state prints a plain-text line to stdout and exits 0, so
      a script that reads it as JSON breaks. Now it prints `{}`, as an empty state does;
      Terraform does the same
- [x] `clay state rm` of an address the state does not hold exits 0, where `state show`
      exits 1. Terraform refuses it. Now it exits 1 and writes nothing
- [x] 6000 chained locals end in a stack overflow, `Maximum call stack size exceeded`,
      with no position. `Graph.findCycle` recursed, on every plan, and the check of each
      value as written read down the chain when a local came before the one it reads,
      or a block above the locals read its end.
      Now the search keeps a stack of its own, and the check reads each local after
      the ones it reads
- [x] A value nested 20000 deep ends in a stack overflow with no position,
      `Maximum call stack size exceeded`. The parser and every walk over a value recurse.
      Now the parser refuses a list, map, call, index or type nested more than 100
      levels deep, where the level one too deep starts. Terraform's HCL parser has no limit
- [x] A value nested 20000 deep in a state or plan file ends in the same stack overflow,
      in `plan` and `state show`. `JSON.parse` with a reviver recurses, from about 3000
      levels. Now a file nested more than 500 levels deep is refused before that parse;
      a file Clay writes for a value 100 deep is about 205 levels. Terraform reads its
      state with Go's `encoding/json`, which stops at 10000
- [x] A value worked out deeper than it is written ends in the same stack overflow at
      apply: 6000 locals, each a list of the one before, plan and then fail. Now a value
      or its type worked out more than 100 levels deep is refused at the expression, at
      validate and plan, before anything is written
- [x] A provider result nested more than 100 levels deep is not refused. Past 500, Clay
      writes a state it then refuses to read; at 20000 the stack overflows, and an object
      just made is lost from state. Now a value planned, read or returned more than 100
      levels deep is refused as a provider bug, and so is a schema type or default that deep. An
      object made with one is kept in state without it
- [x] The caret under an error points at the wrong column on a line indented with tabs:
      `describeError` pads with spaces under a line that keeps its tabs. A wide character,
      a combining accent or a joined emoji before the column shifts it the same way, since
      a column counts code points. Now the padding keeps the line's tabs and counts each
      character as the cells it shows in. Terraform underlines the range in the line
      instead, so its output without colour marks no column
- [x] A carriage return inside a line, not before its line feed, is printed with the source
      line under an error, so the terminal writes the rest of the line over its start. An
      escape does the same: `# \033[2J` in a comment clears the screen, and so does one in a
      module path, a provider's message or an address on the command line. Terraform prints
      the source line as it is. Now every error the CLI prints shows each control character,
      and each direction mark and control, as a character of its own one cell wide
- [x] What `plan`, `apply`, `state list`, `state show` and `output` print to stdout can
      carry a control character from outside Clay: a `for_each` key or a map key holding
      DEL, a C1 control or a direction control prints raw, since `JSON.stringify` escapes
      only C0, and so does the timestamp a plan file holds. Terraform quotes with Go's `%q`,
      which escapes them, but prints a multi-line string raw. Now a quoted value, key or
      address escapes them as `\u007f`, so `output --json` reads back as the same value;
      an address with one raw is refused, a path shows it as a character of its own, and a
      plan file's timestamp must be one Clay writes
- [x] A choice not known at plan marks what it gives where only one side is sensitive, so
      `issensitive` answers `true` at plan and `false` at apply, and the apply fails. A
      condition, `&&`, `||`, `lookup`, `merge`, an index and a `for` not known at plan now
      keep only the marks they have whichever way the apply goes
- [x] In a module called with `count = 0`, `count = sensitive(var.n)` and
      `for_each = sensitive({ a = var.x })` pass the plan; with `count = 1` both are refused
      as sensitive. Read as written, a value with a part not known loses its marks, though a
      branch an instance may not take now gives only marks it may have
- [x] A reference read as written has its type and no mark, so in a module called with
      `count = 0`, `count = var.n` passes the plan with `variable "n" { sensitive = true }`,
      and so does a count from an output written `sensitive = true` or an attribute the
      schema marks; with `count = 1` each is refused as sensitive
- [x] A reference read as written has no mark its value gives every instance, so in a module
      called with `count = 0`, `count = module.i.s` passes the plan where the output is
      `value = sensitive(1)`, and so does `count = length(local_file.f.content)` with
      `content = sensitive("abc")`; with `count = 1` both are refused. Now an output's value
      and what a resource or data source is given are read as written for their marks
- [x] The same holds for what a call gives a variable and for the `for_each` behind
      `each.value`: in a module called with `count = 0`, `count = var.n` passes the plan where
      the call gives `n = sensitive(1)`. Now both are read as written for their marks
- [x] A provider's `validate` runs only for an instance, so in a module called with
      `count = 0`, `local_file` with `path = ""` passes the plan; with `count = 1` it is
      refused: `local_file "path" must not be empty`
- [x] Two items a `for` keeps for certain under an `if` not known yet that give the same
      key pass the plan; the apply then refuses `Two items give the key`:
      `{ for x in ["a", "b", "c"] : (x == "c" ? "z" : "k") => x if x != "c" || cond }`.
      Now the plan refuses them
- [x] Two items a `for` over a collection not known yet holds for certain that give the
      same key pass the plan; the apply then refuses `Two items give the key`. The type
      says which items are there (the attributes of an object, the places of a tuple), and
      so do the marks:
      `{ for k, v in (cond ? { a = "1", b = "2" } : { a = "3", b = "4" }) : "k" => v }`.
      Now the plan refuses them
- [x] `issensitive` of a known value with a part not known yet answers `false` at plan
      where no mark says otherwise, though the apply may find that part sensitive and
      fail: `issensitive({ a = cond ? "y" : sensitive("x") })`. Now it is not known yet
- [x] A mark on every item of a collection not known yet counts as sensitive at plan,
      though the collection may come out empty: `issensitive` of
      `[for x in (cond ? ["a"] : []) : sensitive(x)]` answers `true` at plan and `false` at
      apply, and the plan refuses an output holding it that the apply would take. A
      condition between `[sensitive("a")]` and such a `for` counted item `0` as marked. Now
      a mark under every item counts only over items that are there, and two choices share
      a mark only at a part both hold
- [x] A value not known yet that is sensitive somewhere in every outcome, but at a place
      the plan does not know, carries no mark, so an output that holds all of it passes the
      plan and is refused at apply. Here `a` or `b` is sensitive, never neither:
      `cond ? { a = sensitive("x"), b = "y" } : { a = "x", b = sensitive("y") }`. Now it is
      marked sensitive somewhere, and so is a `for` with a sensitive body over a set with a
      member known only after apply
- [x] A `for` over a value not known yet forgets where an item it holds for certain lands,
      so an output reading that place passes the plan and is refused at apply. Grouped under
      one key, the first item is first in the group: `{ for v in l : "g" => v... }` and
      `m.g[0]`. Over an object, the items come in key order: `[for k, v in obj : v][0]`.
      Now an item kept for certain before any that may be dropped or join its group keeps
      its place, under an if too
- [x] A `for` or `merge` over a value sensitive somewhere forgets it, so an output of
      `[for v in l : v]` or `merge(l, {})` passes the plan and is refused at apply, where
      `l` is `cond ? [sensitive("a"), "b"] : ["c", sensitive("d")]`. Now a `for` whose body
      keeps the whole item, or makes it sensitive, keeps it, and so does a `merge` where no
      later argument may give a key the value holds
- [x] A mark on a value not known yet does not say which choice it waits on, so what is
      sensitive in every outcome passes the plan and is refused at apply where the parts
      are read apart. Here `l` is
      `cond ? { a = sensitive("x"), b = "y", c = "0" } : { a = "z", b = sensitive("w"), c = "0" }`:
      `{ p = l.a, q = l.b }` and `merge(l, { c = "1" })`. So is `[for v in t : v.a]` where
      `t` holds an object with a sensitive `a` at one place or the other. Now a root
      output that may hold a sensitive value, by what the apply finds, is refused at plan,
      so the apply never fails on such an output after it made the resources
- [x] `tolist` of a set with a member known only after apply forgets the set holds a
      member, so a `for` with a sensitive body over it passes the plan and is refused at
      apply. The plan would need to know that a list not known yet is not empty. Now
      the plan refuses it as an output that may hold a sensitive value
- [x] A `merge` or `for` over a value not known yet marks every key or place as one that
      may be sensitive, known ones too, so a part plain in every outcome is refused as an
      output: `merge(l, { for k in [r] : k => "q" }).c`, and `w.c` with
      `w = { for k, v in l : k => v }` where `l` is
      `cond ? { a = sensitive("x"), c = "0" } : { a = "y", c = "0" }`. Now an item whose key
      or place is known gives what it may hold only there
- [x] A key or place held for certain still takes what every other item may hold, though
      none of them can land there, so a plain part is refused as an output: `merge(m, l).c`
      where `m` is a map not known yet with a sensitive value, `w.c` with
      `w = { for k, v in l : (k == "a" ? r : k) => v }`, and `t[0]` with
      `t = [for i, v in ["0", sensitive("x")] : v if i == 0 || cond]`. Now such a key or
      place is marked exact, and what every other item may hold does not reach it
- [x] A key or place held for certain is forgotten below another key, through a `for` over
      a value not known yet, and in an item that may be dropped, so a plain part is refused as
      an output. With `m = merge({ for k in [r] : k => sensitive("q") }, { c = "0" })`:
      `[for x in l : m][0].c`, `w.c` with `w = cond ? { w = m } : { w = m }`, and
      `lookup(o, "a", { c = "1" }).c` with `o = { for k, v in { a = m } : k => v if cond }`.
      Now a key or place every value that may be there holds exactly, as a known value holds
      each of its own, stays so at any depth
- [x] A mark for certain below a key, where a part below it is held exactly, is kept from a
      value that may lack the key, and a key with a mark for certain is read as there: with
      `o` a for that may drop `a`, whose value is sensitive at `k` and holds `c` exactly,
      `merge({ a = { c = sensitive("s") } }, cond ? o : o).a.c` passes the plan and is refused
      at apply. Now below a key some value may not hold exactly, only what may be there is kept
- [x] A mark under every item covers the places a `for` keeps for certain first, though they
      have their own, so what the items after them hold exactly is lost: `t[1].c` with
      `t = [for i, v in ["x", m] : v if i == 0 || cond]` is refused as an output. Now, over a
      known collection, where an item lands at its own place or before it, each place after
      them has what the items from there on may have
- [x] What an item a `for` may drop may have under every item covers places it cannot land
      at, so `t[1].c` is refused as an output, though only the second item may land there:
      `t = [for i, v in [{ c = sensitive("x") }, { c = "0" }] : v if i == 1 || cond]`. So is the
      same place in a group. Now each place takes only what the items that may land there have
- [x] The same holds for a `for` over a collection not known yet with an if not known yet:
      every place after those it keeps for certain first takes what any item may have there,
      so `t[1].c` with `t = [for i, v in (cond ? ["x", m] : ["x", m]) : v if i == 0 || cond2]`
      is refused as an output. Its items that the collection may hold are read after the rest,
      not in the order the `for` goes over them, so the place each may land at is not known.
      Now each place among the items it holds for certain first, which come in that order,
      takes only what the items from there on may have
- [x] A value of no type yet, joined with a structure, takes the structure's shape, so the
      plan holds as there for certain what the apply may not have: with
      `o = { k = sensitive("s"), c = "0" }`, `{ for v in l : "a" => v.c }` where
      `l = cond ? [for x in (cond ? [1] : [1, 2]) : o] : [o, o]` is refused at plan,
      `Two items give the key "a"`, though the apply finds one item. So it is through the
      default of a `lookup` not known yet. Now, as in HCL, a value still to come of no type
      joined with a structure gives no type
- [x] A value of no type yet, joined with a number or a bool, takes its type, though the apply
      may give another: `cond ? t : 1`, with `t` the string `"s"` at apply and of no type at
      plan, is a number at plan, so the apply fails. Now it gives no type; beside a string it is
      a string, which holds any primitive, where HCL gives no type
- [x] A join of known values with one of no type yet, through `tolist`, a variable of
      `list(any)` or `map(any)`, a `lookup` or the instances of a module, takes the type of the
      others and converts them to it, though the apply may join them into another:
      `tolist([one, [1]])[1][0]`, with `one` of no type at plan, is `1` at plan and `"1"` at
      apply, so the apply fails; so is `tolist([t, 1])[1]`. Now only the places such a value
      reaches are not known until apply, with their marks; the rest, and the length, stay
      known. cty leaves the whole join unknown
- [x] A join with a value of no type yet is refused at plan for what that value could still
      make join: `tolist([t, 1, true])`, with `t` of no type at plan, is refused as a number
      and a boolean, though `t` may come to a string, which holds both; objects with other
      names beside it are refused too, though it may come to a map. Now, where such a value
      reaches and below it, the plan refuses only what could never join
- [x] A mark under every item of a list not known yet, cut to a set, counts as sensitive for
      certain, though the list may come out empty: `issensitive(toset(l))` with
      `l = [for x in (cond ? ["a"] : []) : sensitive(x)]` answers `true` at plan and `false`
      at apply. A schema's `sensitiveWith` over a list attribute takes such a mark the same way
- [x] An object not known yet given to a variable whose type has an `optional` attribute is
      refused for lacking it: `variable "v" requires "b" in v` with
      `v = cond ? { a = "x" } : { a = "y" }` and `type = object({ a = string, b = optional(string, "d") })`
- [x] A saved plan was held to the state's serial alone, so a plan made in one directory
      was applied to the state of another with the same serial: two directories after
      `init`, both at serial 0. A state now gets a lineage at its first write, the plan
      records it, and `apply` refuses another one, as Terraform does
- [x] A state could sit where Clay keeps part of another one. With
      `path = "../shared/clay.workspaces/dev/clay.state.json"` a configuration shared workspace
      `dev` of the one at `../shared/clay.state.json`, and its plan destroyed that one's
      resource. A `path` or `key` ending in `.lock` took the place of another state's lock, so
      that state's `init` stopped as locked. Now each is refused where the backend is read.
      Terraform checks neither

- [x] Ctrl-C left the lock where nothing answered it: while a command that was done released
      it, and while `init`, `workspace new` and `workspace delete` wrote. A second Ctrl-C on a
      plan ended the release the first one began. Now a command answers from before it takes
      the lock until it has released it, and one that has written nothing yet stops
- [x] Ctrl-C at the question of an `init` that moves workspaces, or while one waited for a
      lock, said `Nothing was written` and left the empty folders made for them. A
      `workspace new` beside a `workspace delete` of the same name failed with `ENOENT`. Now
      the folder of a workspace is made as its lock is taken, and cleared as it is released
- [x] SIGTERM, as a CI that cancels a job sends, and a closed terminal killed the process and
      left the lock. One Ctrl-C under `npm exec`, which passes it on, came twice and exited
      at once. Now each signal stops a command as the first Ctrl-C does, the same one within
      half a second counts once, and only Ctrl-C makes the command exit at once
- [x] An error thrown outside any call a run awaits, as from a timer a provider package
      set, killed the process with a raw stack and left the lock, and what ran was not in
      the state. Now it stops the command as Ctrl-C does, and the command exits 1
- [x] A provider package that called `process.exit(0)` ended the command as if it had worked,
      and left the lock. Now the call is an error in the package, also in its listeners
      for Ctrl-C and for the exit itself, and its listener for an uncaught error is not called
- [x] A command that exited other than 0 lost what a slow reader of a pipe had not taken yet:
      `clay plan --detailed-exitcode | less` ended in the middle of a long plan. Now it writes
      everything before it exits
- [x] A provider package that left a timer or a socket open kept a finished command from
      exiting. Now a command exits when it is done, and its output is written first
- [x] The lock a killed `workspace new` left could not be released, and the one of a
      workspace that is not selected only with `CLAY_WORKSPACE`, which nothing said. Now the
      error names the workspace, and `clay force-unlock` takes one that has no state
- [x] The locks a killed `init` left could not be released where it took a backend for the
      first time or moved a state. `init` named `clay force-unlock`, which said to run
      `clay init`. Now `force-unlock` looks at the place the configuration names, then at the
      one `init` took before
- [x] A lock is left without a word where the store takes it and what comes next fails: the
      read that finds it, a try sent again that is refused, or a store that throws. The
      lock is read and released now, and where it cannot be, the error says how to free it.
      The `local` lock did the same where the disk failed once it was in place
- [x] A run that cannot release its lock printed the error of the release and not how to free
      the lock; one that failed first did not say a lock was left. Both name the lock and the
      `clay force-unlock` that frees it now, and, where `init` moved the state, the place the
      lock is at
- [x] An `AggregateError` a package threw lost its message: what it held was printed, nothing
      where it held nothing, and Clay failed where that was no list or held itself. An error
      with no message left a blank, as in `Apply failed: cloud_disk.a: `. Each says its message
      and what it holds now, or its name
- [x] A value a provider refuses in its `provider` block passed `clay validate`, and `plan`
      refused it with no position and the provider named twice:
      `provider "http": provider "http" "url" is "ftp://x"`. A provider now checks its block
      in `validateConfig`, and a refusal, its `configure`'s too, is placed at the block
- [x] A provider's reason is hidden whenever its schema marks an attribute sensitive, even
      one the block does not set: a `provider` block that sets no `token` is still told
      "a value given to it is sensitive, so the reason is not shown". A create was told so
      for a sensitive attribute the provider computes, still unknown. Only a value sent
      hides the reason now, matched with the marks of the object it is in
- [x] The `http` data source's `url` and the `provider "http"` block's `url` took an
      address with a username and password in it. Node sent them as basic auth, and every
      message that named the address printed them. Both are refused now, as a backend's
      address is
- [x] A file that is not UTF-8 text was read with U+FFFD in place of each bad byte, and
      the run went on: `"x\xFFy"` in a `.clay` file planned `"x��y"`. A configuration file,
      a file of variables, a saved plan, and the state, journal, workspace and backend record
      on disk are refused now, with the first line that is not UTF-8. A lock that is not
      UTF-8 names no run, as one that is no lock record does
- [x] A state that an `s3` or `azurerm` backend, or a store of a package, holds was read
      with U+FFFD in place of each bad byte, and written back so on the next save. A store
      now gives the bytes it holds, and Clay refuses a state that is not UTF-8 with its
      place and line. A lock that is not UTF-8 names no run
- [x] A state that an `http` backend holds was read with U+FFFD in place of each bad
      byte, and written back so on the next save. It is refused now with its address and
      line, and a lock the server sends that is not UTF-8 names no run. A lock that starts
      with a byte order mark is read on every backend, as a state is
- [x] A state that starts with a byte order mark, as an editor may add, was refused as
      not JSON on disk and in `s3`, and read in `azurerm` and `http`. Every backend reads it
      now, as RFC 8259 lets a reader skip the mark
- [x] An action that failed at apply on what its block gives was printed as one bare
      line, `local_file.f: ... is null`, with no file, line or caret: the CLI printed each
      failed action by its message alone, and the check of the values read again at apply
      placed none of its errors. Both now show where the value or the name is written
- [x] A value worked out from an ignored one reads as not known, though all of it is, once a
      sensitive part of the ignored one is gone outside Clay: the state keeps a mark on a part
      that is not there. An output of it is refused, or written as a state Clay cannot read
- [x] `"x-${var.on ? local.a[random_string.r.result] : null}"` is refused by plan and validate as
      `any value and cannot be joined into a string`, though the same condition outside a
      string is taken: neither its value nor its type is known until the apply

## 1. Language

The parser takes literals, references, function calls, for expressions, the conditional
and every operator HCL has. A real configuration hits each of these early.

- [x] Negative and decimal numbers, with an exponent, as HCL writes them; the minus is a
      token of its own, so a number never swallows the minus of a subtraction
- [x] String escapes: `\"`, `\n`, `\r`, `\t`, `\\`, `\uNNNN`, `\UNNNNNNNN`, and `$${` for a
      literal `${`, as HCL reads them; any other escape is refused
- [x] Heredoc strings, `<<EOT` and `<<-EOT`: text as written, `${...}` read, and with
      `<<-` the shared indent taken off
- [x] Refuse a raw line break in a quoted string, as HCL does, once heredocs exist to take
      its place; `\n` is the other way to write one
- [x] Nested access: `local_file.a.tags.env` and `var.list[0]`; today `[` after a
      reference is a parse error, and a reference that reads deeper than one attribute is
      refused where it is read
- [x] A quoted key inside `${...}`: `"${var.tags["a.b"]}"`. The lexer ends a string at the
      first unescaped quote, so the quote inside the interpolation ends it. HCL reads a
      `${...}` to its closing brace, quotes and all
- [x] A reference is a type, not a string. Today it travels as `string[]` and four places
      split it on dots to read a part back. An instance key cannot be added to a shape
      that thin, so this comes before `count`
- [x] `count` on a resource, with `[0]` access and `count.index`; an address grows an
      instance key, the way Terraform's `addrs.AbsResourceInstance` does
- [x] Adding `count` to a resource moves `a` to `a[0]` in the plan, and taking it off
      moves `a[0]` back, rather than destroying one and creating the other. Terraform
      does this since 1.1
- [x] `for_each` on a resource, over a map or a list of strings, with `["key"]` access and
      `each.key`, `each.value`. A string twice in the list is refused where it is
      written; Terraform's `toset` drops the second in silence
- [x] `count` on a module: one instance of everything in it for each index,
      `module.name[0]`, with `count.index` in the call's inputs and `module.name[0].out` to
      read one. A module address has its own type, and a key on each module
- [x] `for_each` on a module: `module.name["key"]`, with `each.key` and `each.value` in the
      call's inputs
- [x] Adding `count` to a module that exists moves what is in it to `module.name[0]`, and
      taking it off moves it back, as for a resource. Two places state may keep it are
      refused rather than guessed between
- [x] A resource to be created or changed is read at plan time as its configuration sets
      it, so `count = random_string.s.length` plans on a fresh state. Its id, what the
      provider computes, and what the configuration does not know yet, stay unknown
- [x] A list or a map is known as far as its items are: an item only the apply makes is
      unknown on its own, in the plan, its file and what it shows, and the rest is known
- [x] A `for_each` map whose keys are known and whose values are not plans its keys:
      `{ a = random_string.s.id }` plans `["a"]` with `each.value` unknown. A list needs its
      items, since they are its keys
- [x] A whole instance as a value: `local_file.a`, `local_file.a[0]` and
      `local_file.a["key"]` are each an object of every attribute in the schema
- [x] Every instance of a resource as one value: `local_file.a` is the list of its
      instances under `count` and a map of them by key under `for_each`. Terraform makes a
      tuple and an object, since a dynamic attribute can give its instances different
      types; a Clay value keeps its schema's type, so they share one and `validate` knows it
- [x] Every instance of a module as one value: `module.web` as an object of its outputs,
      and with `count` or `for_each` as a list or a map of them. Terraform makes a tuple
      and an object where an output has no declared type; Clay joins each output into one
      type across the instances, as `tolist` does, and refuses outputs that cannot be joined
- [x] An output names its type: `output "url" { type = string, value = ... }`, with
      `optional(type, default)` as a variable's type has it. Its value is given as that
      type at plan and at apply, and `validate` knows `module.web.url` is a string before a
      plan. Terraform has `type` on an output and converts the value the same way
- [x] `path.module` and `path.root`, so a module can name a file next to itself. Both are
      relative to the root, where `clay` runs, so a plan or a state reads the same on
      another machine
- [ ] `path.cwd`, once Clay can run from a directory other than the root
- [x] A function is called by its name, `length(var.names)`, as a value or inside
      `${...}`. `length` counts the items of a list, a set or a map and the characters of
      a string. A name no function has is refused where it is written
- [x] `tolist` and `toset`, so a configuration can read a member of a set:
      `tolist(x)[0]`. Their items take one type; a number beside a boolean, and objects with
      other names, are refused where Terraform refuses the first and makes the second a map
- [x] A `for` expression that makes a list: `[for i, n in var.names : "${i}-${n}"]`. A
      set with a member not known yet leaves the whole for to the apply, where Terraform
      gives it item by item and an apply that sorts the new member first moves every item
- [x] A `for` expression that makes an object, `{for k, v in m : k => v}`. A key two
      items give is refused, and `...` after the value groups them
- [x] `if` in a `for` expression. An item it leaves out is read by type only, like the result
      a condition does not pick, where Terraform does not read it at all
- [x] An index read from a value: `var.names[count.index]`, `local_file.f[each.key].content`,
      `module.app[var.i].url`. A bracket holds a reference or a call, read where the reference
      is, and it names an item of a list, a key of a map or an instance of a block. What it
      reads is a dependency. One not known yet makes the read not known yet; a sensitive one
      makes it sensitive. Terraform takes any expression; Clay has no operators yet
- [x] A variable names its type: `variable "x" { type = set(string) }`. An object given
      an attribute its type does not name is refused, where Terraform drops it in silence
- [x] `optional(type)` and `optional(type, default)` on an attribute of a variable's
      object type. One left out, or given `null`, takes its default, or `null` where it
      names none
- [x] `sensitive = true` on an output: its value is hidden in what `plan`, `apply` and
      `clay output` print, and `clay output --json` still gives it. Clay prints
      `(sensitive value)`, the stand-in its errors use; Terraform prints `<sensitive>`
      there. Both keep the flag beside the value and its type in state, where the value
      stays in plain text. A run whose configuration marks an output otherwise
      than its plan did is refused before anything runs; Terraform takes the flag from
      the configuration. One that does not fit its type is refused in one fixed
      sentence, since a key in the usual message may be the value
- [x] A sensitive value stays sensitive wherever it goes. A module's sensitive output
      marks what its caller reads, through a reference's steps, a string, a function, a
      `for`, a local, a variable and a module input, part by part: `.name` of an object
      whose `password` is sensitive is not. A set with a sensitive member is sensitive
      as a whole, and so is an object a `for` makes with a sensitive key, as in cty and
      HCL. A root output that holds one and does not say `sensitive = true` is refused,
      as in Terraform: "Output refers to sensitive values"
- [x] A `for_each` with a sensitive key is refused, since a key shows in an address: a
      value sensitive as a whole, as in Terraform, or a list with a sensitive item. A
      map with sensitive values under keys that are not is taken, and `each.value` stays
      sensitive. A sensitive `count` is refused too, since the plan shows how many
      instances it makes; Terraform accepts it, for old configurations
- [x] No error raised while a value is worked out quotes a sensitive one.
      `(sensitive value)` stands where it would be, in the key two items of a `for`
      give, where HCL quotes it, and in a string that is no number or boolean, where cty
      quotes nothing. A mismatch inside a value sensitive as a whole is told at the
      value, since its keys and how many it holds are parts of it. An output marked
      sensitive is sensitive before its type is checked, which takes the place of its
      one fixed sentence
- [x] A `for` over a collection not known yet is sensitive at plan when its key or its
      body reads a sensitive value: the plan reads both once with an item not known yet.
      `[for v in toset([random_string.r.result]) : module.db.password]` in a root output
      that is not marked is refused by the plan, where the apply refused it after
      `random_string.r` was made. HCL reads the `if` of such a for this way, and not
      its body
- [x] A `for` not known yet is sensitive as a whole only where its collection or a key
      is. Where only its body reads a sensitive value, each item is, and the size is not:
      `length` of one is taken in a root output that is not marked, and
      `for_each = { for v in ... : v => module.db.password }` is taken by `validate`,
      where a plan says it must be known. A plan file keeps this as a step that stands
      for every item, `-1`, since the items have no places yet
- [x] A key of a `for` over a collection not known yet is checked at plan, as one over
      a known collection is. `{ for v in tolist(toset([random_string.r.result])) : [v] => v }`
      is refused by `validate` and the plan, where the apply refused the key after
      `random_string.r` was made. So is one over an empty collection, or in a block that
      makes no instance, which no run refused
- [x] A `for` written as a key passes the plan while it is not known, since it has no
      type until then: `{ for v in var.l : [for c in <not known yet> : c] => v }` is
      refused only by the apply, as a tuple. Kept as it is: Terraform's `for` over a
      collection not known yet is `DynamicVal`, so it also waits for the apply.
      Refusing it at plan needs a type for "a tuple of unknown shape", which Terraform
      does not have
- [x] A resource attribute given a sensitive value is sensitive where it is read back,
      from the plan or from the state: `local_file.conf.content` in a root output that
      is not marked is refused, and so is a `for_each` given it. A plan file and the
      state keep which parts of a resource are sensitive beside its values, as
      Terraform's `sensitive_attributes` does, and the values as they are. A provider is
      sent no mark. Only what the configuration gives is marked: a value a provider
      works out from one is not
- [x] A plan whose only change is which parts of a resource are sensitive plans an
      update, and its apply writes the new marks to state without the provider. It said
      "No changes" and the state kept the old mark. Terraform plans an update too
- [x] A resource attribute given a sensitive value is hidden in the plan, under "Changed
      outside Clay" and in `clay state show`, as Terraform prints it: only the sensitive
      parts, `{"name":"app","token":(sensitive value)}`. A part sensitive on either side
      of a change is hidden on both, and a sensitive value not known yet shows as
      sensitive. A change in which parts are sensitive names each attribute it touches:
      `content: will be marked sensitive`
- [x] An error about a resource quotes no sensitive value: what the plan showed against
      what it comes to now, a provider result that is off its plan, and what a provider
      says when it refuses a configuration holding one. Terraform hides a provider result
      off its plan, has no check of the first, and leaves a provider's message as it words it
- [x] A provider's own message from a create, update, delete, refresh read or data source
      read is shown as the provider words it, and so is the message about a value it
      returns of the wrong type. The failure of a validate or a plan is hidden when a value
      in the configuration is sensitive; these are not, since an I/O error with its path is
      what a user needs to fix the run. A provider that quotes a value it was given is
      that provider's bug. Since then, where a sensitive value is sent, Clay hides these
      too, unless the provider throws a `Refusal` that quotes no sensitive setting
- [x] A data source given a sensitive value gives it back marked at the same parts, as
      Terraform does; what the provider computes stays plain. A plan holds the parts
      of what it read, so the apply keeps them
- [x] Other places a sensitive value starts: `sensitive = true` on a variable, an
      attribute a provider's schema marks, and the functions `sensitive`, `nonsensitive`
      and `issensitive`, as Terraform has them. The schema flag marks a top-level attribute
      as a whole, null or not
- [x] A module `source` has a kind. Terraform reads a local path only when it starts with
      `./` or `../` and treats anything else as a registry address; Clay joins whatever it
      is onto the parent directory, so an absolute path is read as well
- [x] `==`, `!=`, `&&`, `||`, `!` and `a ? b : c`. Two values that can never be equal are
      refused, where Terraform says `false`. A known condition reads only the result it
      picks and the other by type, so `var.on ? local_file.f[0].path : null` takes a count
      of 0, as in Terraform
- [x] `+ - *` and `< > <= >=`, exact on numbers, where Terraform holds 512-bit binary
      floats. A string that spells a number is read as one, as in Terraform
- [x] `/` and `%`. A quotient keeps 34 significant digits, rounded half to even. Either
      one by zero is refused. Terraform gives infinity for `1 / 0`, which no state can
      hold, and the left side for `1 % 0`
- [x] Any value inside `${...}` and inside `[...]` read from a value, where only a
      reference or a call went
- [x] More functions: `upper`, `lower`, `join`, `lookup`, `merge` and `format`, beside
      `length`, `tolist`, `toset`, `sensitive`, `nonsensitive` and `issensitive`
- [x] `/* ... */` comments, which HCL reads beside `#` and `//`
- [x] `description` on a variable and an output, refused before though nearly every
      Terraform file writes it
- [x] `validation` on a variable, a condition its value must meet and the message to give
      where it does not
- [x] A validation rule that reads other variables, locals and resources, as Terraform's
      does since 1.9. The variable then depends on what its rules read
- [x] `alltrue` and `anytrue`, which a rule over a list reaches for:
      `alltrue([for p in var.ports : p > 0])`
- [x] The `[*]` splat: `var.servers[*].port`
- [x] `file(path)`, the text of a file from the root of the configuration. A saved plan
      holds what it read, so `apply` sees the file the plan saw
- [x] `depends_on` in a resource and a data source, for an order no reference shows
- [x] `depends_on` in a module call and an output, and `module.m` as what to wait for
- [x] A `moved` block, so a rename in the configuration moves state instead of destroying
      and creating: a resource or an instance, in any module
- [x] A `moved` block that moves a module call or a module instance, `module.a` to
      `module.b`, and every resource in it
- [x] A module reads every `.clay` file in its directory, as Terraform reads every `.tf`

## 2. Engine

### Refresh

Terraform reads every resource from its provider before the diff, so a change made by
hand shows up in the plan. Clay does too.

- [x] A provider reads a resource back, as it reads a data source
- [x] State holds what the provider returns, not only the inputs that were sent
- [x] `plan` and `apply` refresh first, `--refresh=false` skips it. A plan writes nothing,
      as in Terraform, and an apply forgets a resource the plan found gone
- [x] "Changed outside Clay" lists a value changed by hand, not only a resource deleted by
      hand. Today such a value shows only as an update whose old value is the one found,
      where Terraform lists both under "Objects have changed outside of Terraform"

### What a plan carries

A plan carries the configuration it was made from, and `apply` resolves each block's
attributes again from it. Terraform's apply evaluates the configuration again too, since a value only an
apply makes is known only then, and its saved plan carries the configuration for that.
What lets it promise to do what the plan showed is a check: a value the plan showed as
known that comes out otherwise stops the run.

- [x] A plan carries the state it was made against and the state the refresh read, as
      Terraform's does. The apply runs on what was read, and what changed outside Clay is
      shown from the two
- [x] An action carries the values it was planned with, and `apply` stops before a
      resource whose value the plan showed as known resolves to another

### Computed attributes

`create` and `update` return the whole resource, a schema marks what the provider
computes, and `plan` refuses a reference to an attribute a resource will never have. The
provider plans what a resource to create or change will hold.

- [x] `create` and `update` return the resource's attributes; state holds them
- [x] Schema marks computed attributes, so `plan` can refuse a reference to an attribute
      that will never exist
- [x] `command_exec` exposes `stdout`; `random_string` exposes `result`
- [x] The provider takes part in the plan: asked what a resource to create or change will
      hold, it says which values are known, which only the apply makes, and where a change
      replaces the resource; a replacement is planned again as a create. A plan that
      changes a value the configuration sets is refused, and the id of a resource changed
      in place is known. Terraform's `PlanResourceChange`
- [x] A value the apply returns that differs from one the plan showed as known stops the
      run with an error that says the provider has a bug, as Terraform's "inconsistent
      result after apply" does. It names the resource type, since a provider has no name
      yet. The plan was approved, so a different result is never taken in silence. A
      value returned that the plan did not have is refused the same way, since the next
      plan would read it as removed and plan an update every run
- [x] A schema can mark a computed value `kept`: made with the resource and the same
      until it is replaced, so a change in place plans it as it was read and what reads it
      does not change. A schema that keeps a value it does not compute is refused.
      Terraform's framework does this with `UseStateForUnknown`
- [x] A resource's id is one of its attributes, as Terraform has it, so the plan and the
      apply check hold it like any other value. A provider finds a resource by what it
      last held, and the engine keeps no id of its own
- [x] The apply plans each resource again with what it now knows, and holds what it
      returns to that plan. A replacement is planned again as a create. A final plan
      that changes a value the plan knew, or replaces what the plan changed in place,
      stops the run before anything changes, as a bug in the provider. `local_file`
      plans its id from an absolute path. Terraform plans again at apply and refuses a
      final plan that differs
- [x] `create` and `update` are given what the plan made at apply says the resource will
      hold, beside the configuration's values, so a value the provider planned, such as a
      kept id, is not worked out a second time. Terraform's `ApplyResourceChange` is given
      the planned state

### Schema-driven validation

`SchemaDefinition` carries a `type` and `required`. A type is whole, however deep:
`list(set(string))`, an object of named types, a tuple. The engine holds a resource's and
a data source's names and values to them, converts a number, a bool or
a string to the one the schema names where it can, refuses a computed value the
configuration sets unless it is also optional, and refuses a schema that keeps a value it
does not compute. `planFromSchema` reads `forceNew`, `computed` and `kept` for a provider.
A provider's `validate` checks only what a schema cannot say: an empty path or command, a
length below 1.

- [x] The engine validates inputs against the schema before it asks the provider. A name
      the schema does not have and a required one left out are refused once per block,
      where they are written; each value known is held to its type, in every item it
      holds, at plan and again at apply once the apply knows it. Terraform: "An argument
      named "contnet" is not expected here"
- [x] Providers keep `validate` for what a schema cannot say
- [x] A data source has a schema too, apart from a resource of the same type. Its block is
      checked as a resource's is, before it is read; what it reads is held to the names
      the schema has, and a schema that marks a value `forceNew` or `kept` is refused
- [x] A resource with a value that is not known yet has its known values checked. The
      provider's `validate` sees every value, UNKNOWN where only the apply makes one, and
      checks what it knows; the apply checks the rest once it knows them
- [x] A number or a bool where the schema wants a string becomes its text, and a string
      that spells a number or a bool where one is wanted becomes it, as Terraform does.
      Any other string there is refused where it is written. `null_resource` takes any
      map as `triggers`, since it only compares them
- [x] A schema type can be a `set`, whose order is not a change. A set from the
      configuration and from every provider answer is held in one order, with each member
      once, so every comparison sees the same members as the same value
- [x] A set member is refused by index, since its members are held sorted and
      `pool.p.members[0]` would read whichever sorts first. A set read from a resource
      or a data source stays a set through variables, module inputs and outputs, so
      `var.members[0]` and `module.m.out[0]` are refused too. Files and providers still
      see a list in one order. Terraform: "Elements of a set are identified only by
      their value"
- [x] A schema type nests as deep as it needs: `list(set(string))`, an object whose
      attributes are required unless it lists them as optional, and a tuple with a type
      for each position. A type a provider gives is checked whole when its schema is read.
      Terraform: `object({ a = string, b = optional(number) })`
- [x] Every value carries its type through the engine, not only where a schema names it.
      A written list is a tuple and a written map an object; a value from a provider or a
      state has the type its schema names; a value not known yet has the type it will
      have, so one of a kind the attribute does not take is refused at plan. Messages
      name the type: `content is a tuple, where local_file takes a string`. Terraform:
      cty, where a value and its type travel together
- [x] A provider that plans, makes or reads a value its schema does not hold is refused
      as its bug, named by the steps to the value. A resource it made is kept in state
      first, since it exists. A name it gives no value, `{ tags: undefined }`, is a name
      left out, as the state file drops it; in a list it is refused
- [x] A set with a member not known yet keeps the members it knows, and the unknown one
      after them; its size is known at apply. The apply holds it to the plan by its
      members, not by where each sorts. Terraform does the same. Taken as a list, or
      where no type is named, it is not known as a whole until then: it has no order yet
- [x] `null`. An attribute set to it is left out, so a required one is refused where it
      is written; inside a list, a map or a set it stays. Reading into it, joining it into
      a string, or giving it to `count` or `for_each` is refused where it is written.
      `null` is a keyword, so no block is named it. An attribute only the provider makes
      takes `null`, and is made as if nothing were written. An attribute of a resource
      or a data source that the schema has and nothing sets reads as `null`. Terraform:
      "behaves as though you had completely omitted it"
- [x] The plan shows a set change as the members it loses and gains, `- "a"` and
      `+ "c"`, for an attribute and for an output. State and a plan hold each root
      output with its type, as Terraform's state does, and `clay output --json` prints
      it. An output whose type alone changes is a change and is shown by the two types;
      Terraform counts it as a change too, but its plan shows nothing for it. Terraform
      shows a changed set output item by item, by index
- [x] A value not known yet is refused at plan where its type can never be joined into
      a string (`"x-${thing.a.tags}"` with `tags` a map) or be an index
      (`names[thing.a.tags]`). The plan passed and the apply failed after `thing.a` was
      made. A sensitive one is refused without its type. Terraform also waits for the apply
- [x] A step into a value not known yet is refused at plan where its type can never take
      it: an index into a set or a map, a key into a list, a name its object type does not
      have, any step into a string. `random_string.r.result.nope` is refused by `validate`
      and the plan, where the apply refused it after `random_string.r` was made, and a
      block with `count = 0` never. So is `data.local_file.f.content.nope`, which
      `validate` let through. Terraform refuses at plan: "Can't access attributes on a
      primitive-typed value (string)"
- [x] A step into an output of a module whose `count` is not known yet is not checked:
      `module.m[0].x.nope` is valid to `clay validate`, since the output has no type until
      the module has instances. Resources and data sources give an unknown of their schema
      type there and are refused. Left as it is: the plan refuses a `count` not known yet,
      so no plan or apply gets past it, and `validate` refuses the step once `count` is
      known. Terraform checks the step only where every output of the module declares its
      type, and not at all for an output without one
- [x] The body of a `for` over a collection known to be empty is read against its item
      type. `[for log in local_file.logs : log.contnet]` is refused with `count = 0` or
      `for_each = {}`, as with `count = 2`, and so is a body over an empty `list(string)`
      or `map(object(...))` variable. A body over a literal `[]` is not, since an empty
      tuple names no item type. HCL does not read it either, so that is not a gap
- [x] A value not known yet is checked by its whole type, not only its own kind. A list of
      numbers only the apply knows, `tolist(toset([length(random_string.r.result)]))`,
      given to a variable of type `list(bool)` was valid to the plan and refused by the
      apply after `random_string.r` was made. Its items, tuple places, object attributes and
      tuple length are checked now, as Terraform's type conversion does; a string not
      known yet still passes as a boolean or a number, since it may spell one
- [x] A provider that says it computes a value and does not return it at apply leaves it
      `null`, and what requires it said only `local_file requires "content"`. It names
      the reference now, for a resource at the plan and the apply and for a data source at
      the plan:
      `local_file requires "content", and stamp.a.made, which it reads, is null`. The
      value stays null and is not refused as the provider's bug, since a null may be right
      for an instance; Terraform also lets a value not known at plan come to null
- [x] A null a reference gives is named where a whole required attribute, a `count` or a
      `for_each` is null: `count` says `not null, and var.k, which it reads, is null`.
      Terraform names the expression only, by its position
- [x] A null a reference gives is named where a `for` goes over it, as the key of a `for`,
      as a function argument and as an index, the way `count` does it. Joining it into a
      string already names it
- [x] A null a reference gives is not named where it makes a nested attribute required
      or a variable of another type refuse it, because neither is refused. `null` is a
      value of every type, so an object attribute its type requires may be `null`, and a
      required attribute of a schema may not: that is a promise to the provider, which gets
      no value for it. A variable refuses a value of the wrong type, and null is not one.
      Terraform: its core checks that a required attribute is present, not that it is not
      null, at the top and inside an object alike

### Data sources in the graph

Data sources were read while the config loaded, before any resource existed and before any
module output had a value, so one that read either failed at plan.

- [x] Data sources are graph nodes, read in dependency order and once per run. Read at load,
      one whose input read a resource the plan changed got the value in state, while a
      resource that read it got the value the plan set. One that read every instance of
      a resource with `count` or `for_each`, `local_file.logs`, was refused, since no count
      was read yet. Now each is read after what it reads
- [x] A data source in a module called with `count` or `for_each` is read once for each
      instance of its module. It was refused, since it was one node, read once. Each
      instance waits for the apply on its own, as in Terraform, so one whose resources stay
      as they are is read at plan while another waits
- [x] `count` on a data source, as on a resource. `data.local_file.f[0]` is one instance,
      `data.local_file.f` alone the list of them, and a plan names each by its index. The
      apply reads the count again and refuses an index the plan has and the count does not
- [x] `for_each` on a data source, as on a resource. `data.local_file.f["a"]` is one
      instance, `data.local_file.f` alone the map of them by key, and `each.key` and
      `each.value` are read in its block
- [x] A data source fed by a pending resource is `(known after apply)`. It waits for the
      apply when what it reads is not known yet, or when it reads a resource the plan
      changes, through variables and module outputs too, so it never reads the world
      before the apply. The plan shows `<= data.x.y will be read during apply`. Terraform
      waits only for a resource read directly, so a local in between reads the old value
- [x] Their values travel in the plan, as in Terraform, so `apply` reads none the plan
      read again. `runPlan` still parses and builds the graph on its own, since a saved plan
      brings its own configuration
- [x] `local_file` as a data source reads the file
- [x] `clay validate` reads none. It asked the provider for real data, so checking a
      configuration needed whatever the data source talks to, and a file not there yet
      made it invalid. Now each one is checked as written and by its provider, and what
      it reads is not known yet, of the type its schema names. A data source that waits
      for the apply is checked by its provider at plan too. Terraform's validate calls the
      provider's check and reads nothing
- [x] `locals { name = "${var.prefix}-x" }`: a value a module works out once and reads by
      name as `local.name`. A variable default is a constant, so such a value was written
      out again wherever it was read. A local is a node worked out once for each module
      instance, so a data source can read it, and one that reads a pending resource through
      it waits for the apply. It names no type: `clay validate` reads its value as written
      and knows the type from that, as Terraform does

### Parallel apply

The graph sorts into layers, and the runner takes one layer at a time, running what is
in it together.

- [x] A run carries its own scopes, instances and data-source values. The engine held one
      of each and cleared them on load, so a plan made while an apply was half way gave
      the apply the values of its own configuration: it stopped with "the plan showed
      ... but it now comes to ..." after some resources were made. Every plan, validate
      and apply now builds its own. Terraform builds a walker for each operation too
- [x] Resources in one layer run together, ten at a time, and so do the deletes of one
      layer. State is still written after every action, as Terraform updates its state
      after every resource; writes go one at a time. When an action fails, the ones
      running finish and are saved, none starts, and the failure comes last, since the
      CLI stops reading at it
- [x] `--parallelism <n>` on `apply` for how many actions run at once, ten if not given,
      with a saved plan too, since a plan does not hold it. A value that is not a whole
      number from 1 is refused by the flag and by the engine; Terraform refuses a negative
      one and takes 0 as 10, which Clay does not
- [x] Every failure of a run is reported. `apply` collects the failures of a run: one is
      the error as before, several are listed and counted, and a crash after them still
      shows them first

### Performance

Measured with the local provider; a remote provider makes the sequential calls cost more.

- [x] An apply writes the whole state after every action, so its cost grows with the
      square of the resources: 1000 independent resources take 0.9 seconds, 4000 take 10
      and 8000 take 66. Terraform's local backend does the same; a remote one holds the
      state in memory and writes it every 20 seconds, so a crash loses what was made since.
      Each action now adds one line to a journal beside the state, which is written whole
      at the start and the end of a run and read with the journal's lines over it: 8000
      take 0.75 seconds, and a killed run loses nothing
- [x] Each instance records every instance of each block it reads as a dependency: with
      `count = n` and `null_resource.a[count.index]`, `b[5]` lists all `n` of `a`. At 1000
      the state is 32 MB and the apply takes two minutes. Terraform keeps dependencies by
      block. Clay now keeps one for each block read, keyed by the module instances the
      reader shares with it, `module.p[0].module.q.null_resource.a`. A destroy waits for
      what it waited for before, and also for an instance the configuration no longer
      makes, gone with `count` or a module's `count`. At 1000 the state is 0.6 MB and the
      apply takes 0.6 seconds
- [x] A run found an instance by walking every other one, or copied a list for each item
      it added: an apply checked each data source instance, module instance and planned
      object against all of them, a move rewrote the whole state for each instance, and a
      `for` grouped by copying and went over every item for each key once a key was not
      known yet. 10000 data source instances took 11 seconds, 8000 objects a provider
      identifies 21, 100000 items grouped by one key 47, and a move of 4000 module
      instances 27 seconds. Each now looks up or appends, and takes under a second
- [x] A destroy orders every object against every object it read, and checks each edge for
      a loop by walking the graph: destroying 1000 pairs of `null_resource` where `b[i]`
      reads `a[i]` takes 2.3 seconds, 2000 take 9.5, and 4000 run out of memory. Terraform
      joins every pair too. The readers of a block now go through one node before its
      objects, unless the two blocks read each other, and what reaches each reader is
      found once: 8000 pairs take 1.9 seconds
- [x] The marks of a sensitive value were kept fewest by holding each against every other,
      so a `for` object with one key not known yet over 16000 items planned in 5.4 seconds.
      The marks are now looked up by their steps: 0.6 seconds
- [x] The plan showed a set's change by comparing every member with every other, the apply
      checked a set it got back the same way, and a plan file's unknown paths were checked
      pairwise: changing every member of a set of 8000 took 19.6 seconds to plan, show and
      apply, and reading a plan file with 16000 unknown members 1.7 seconds. Members and
      paths are now looked up by key: 0.16 seconds and 37 ms
- [x] `sensitiveUnder` goes over every mark for each key it is asked about, and the plan
      asks it for each key of a value, so `triggers` with 8000 sensitive keys plans in 3.3
      seconds, 2000 in 0.7. A change to them showed in 18.2 seconds, `state show` took 8.8,
      and a `lookup` of each key in a map of them 5.0. A value now holds its marks as a tree
      by their steps and goes under one step at a time: 0.22, 0.74, 0.21 and 0.30 seconds
- [x] `length` counted the keys of a map on each call, so `length(local.m)` for each of
      8000 keys of `m` planned in 10.5 seconds. Each map is now counted once: 0.66 seconds
- [x] `local_file` asked every directory above each file whether it ignores case, three
      times a file, so planning 8000 files again took 58 seconds and 2000 took 16. Each
      directory is now asked once: 3.2 and 1.4 seconds
- [x] The apply runs layer by layer, so one slow resource holds back every resource of the
      next layer, and one failure stops branches that do not read it. A `sleep 3` beside a
      chain of three `sleep 1` takes 5 seconds where 3 would do. Terraform walks the graph,
      and skips only what reads a failed resource. Once the graph is walked, a root output
      can be written when it resolves, so a failure leaves only the outputs that read it
      at their old value, as Terraform does. The apply now walks the graph, and each root
      output is written as it resolves: the `sleep 3` beside the chain takes 3.2 seconds
- [x] Refresh, planning, schema loading and data source reads call the provider one at a
      time. With 100 ms a call, 20 resources plan in 4 seconds. Terraform runs them as the
      graph allows, ten at a time. The plan now walks the graph, ten provider calls at once
      or as many as `--parallelism` says: 20 resources plan in 1.0 seconds, not 4.7, and 20
      data sources in 0.7, not 4.4
- [x] `Graph.dependenciesOf` scans every node's edges on each call, and the plan calls it for
      every resource, so a plan of 4000 blocks spends 1.8 of its 2.4 seconds there. The graph
      can keep the reverse edges
- [x] A local state flushed each journal line to disk on its own, so 1000 pairs of
      `null_resource` applied in 6.1 to 6.4 seconds, not 1.0 to 1.3 without the flush. The
      lines of actions that finish while one is flushed now wait for it and share the next
      flush: 1.4 to 1.5 seconds

### Lifecycle

- [x] Deposed objects: state holds the earlier objects of a resource that a replace has not
      destroyed, by address and apart from `resources`, so a resource the provider no longer
      finds, or the configuration drops, does not take them with it. A plan destroys them as
      a delete of their own; `state list`, `show`, `mv` and `rm` know them
- [x] `lifecycle { create_before_destroy = true }`: a replace creates the new object first
      and leaves the old one deposed, destroyed with the deletes once what read it is
      updated. The flag reaches every resource the flagged one reads, as in Terraform
      (`ForcedCBDTransformer`). A failed create leaves the old object whole
- [x] `lifecycle { prevent_destroy = true }`: the plan refuses to replace the resource, and
      to delete it. The state keeps the flag of the last apply, so a delete is judged by
      it once the block is gone; a replace goes by the block. Terraform judges by the block
      alone, so a resource whose block is gone is deleted
- [x] `lifecycle { ignore_changes = [...] }`: named attributes, or `all`, do not count as a
      change. A path may reach a map key or a list index. The configuration is read as the
      state holds those paths before the provider plans, as Terraform does, so the plan,
      the readers of the attribute and the apply all see the old value. A change made outside
      Clay still shows as drift

### Provisioners

`command_exec` is a resource, so a command has state of its own. Terraform's provisioners
run as a step of another resource instead.

- [x] `provisioner "local-exec" { command = "..." }` inside a resource, run after create.
      One that fails leaves the object tainted, and the next plan replaces it, as in
      Terraform
- [x] `self` in a provisioner, for the values of the object it runs on
- [x] What a provisioner prints, shown as it runs and hidden where a value given to it is
      sensitive; `quiet` to leave out the command, as in Terraform, since a command can
      already send its own output away
- [x] `working_dir`, `environment` and `on_failure = continue` on `local-exec`
- [x] `when = destroy`: a provisioner run before the object is destroyed, reading only
      `self`. State keeps it as the last apply resolved it, so it runs once the block is
      gone
- [x] `when = destroy` on the object a `create_before_destroy` replace leaves deposed
- [ ] `remote-exec` and `file`, once a resource can carry a connection

## 3. State

### Backends

The state is always the file `clay.state.json` next to the configuration. Where it lives
should be the directory's choice, written once and read by every command, the way
Terraform has it since backends replaced `-state`.

- [x] A `clay { backend "local" { path = "..." } }` block in the configuration
- [x] `init` reads it, checks the backend answers, and remembers the choice
- [x] A factory builds the backend from the block; `StateBackend` is the contract it
      already has to meet
- [x] The CLI stops reading `LocalBackend.path`. It names the state file in its messages
      through a field only the local backend has, so no other backend can be put in its
      place
- [x] An HTTP backend, since it needs no SDK: read, write, lock and unlock over four
      requests
- [x] The HTTP backend sends credentials: basic auth from the environment, never from
      the configuration, which is checked in
- [x] The HTTP backend retries a request that got no answer or a 5xx, and gives up on one
      that hangs after a time it names
- [x] The HTTP backend trusts the CAs of the system store, beside the ones Node brings
- [x] The HTTP backend takes a CA certificate and a client certificate for TLS
- [x] `init` offers to move the state when the block names a different backend than the
      one in use
- [x] A run waits for a lock another run holds, for as long as `--lock-timeout` says
- [x] An S3 backend, with the lock an object beside the state, written only where none is
- [x] CI runs the S3 backend tests against a real S3 server (RustFS) as well as the fake one
- [x] An Azure Blob backend, with an account key or a SAS token from the environment, and
      the lock a blob beside the state, written only where none is
- [x] The Azure backend signs in with Entra ID (`az login`, a managed identity, OIDC in
      CI), which many accounts require once shared keys are turned off
- [x] CI runs the Azure backend tests against Azurite as well as the fake server

### Safety

- [x] `.bak` is the write before the last one, not the state before the run: after an apply
      of three resources the state is serial 4 and `.bak` serial 3, with all three in it, so
      it cannot undo the run. The backup is now taken once a lock, at the run's first write,
      as Terraform writes its backup once a run
- [x] An apply took the lock after it had refreshed, planned and been answered `yes`, so
      a second apply asked its question and then failed on the lock. It now takes the lock
      before it plans and holds it to the end of the run, as Terraform does
- [x] A plan never looked at the lock, so it could read a state an apply was writing. It
      now holds the lock while it reads, and Ctrl-C releases it and exits at once
- [x] Ctrl-C on a plan released the lock while the plan went on, so the plan could take a
      new lock that the exit left behind, or print its result. The release now stops the
      run: no lock is taken after it, and what the plan gives is not used
- [x] The lock file held a time and no process or host, so a stale one could not be told
      from a live one. It now names the command, user, machine and pid, and a run it stops
      says when that pid runs no more on this machine
- [x] A run unlocked whatever lock was there, so one whose lock was removed took away the
      lock of the run that took it next. Unlock now removes only the lock with its own id
- [x] An unlock that failed in a `finally` replaced the error the run itself failed with.
      Both are now kept, and the CLI prints each
- [x] An unlock that failed after the work was done was reported as the work failing.
      The CLI now says what the work did, then "The lock could not be released: <reason>",
      and exits 1
- [x] An S3 unlock took a refused delete's status as the lock's state. RustFS answers 412
      to a retried delete whose lock is gone, so a released lock was called another run's,
      and AWS's 409 was an error. It now reads the lock again and decides from what is there
- [x] An S3 key of 1020 to 1024 bytes was taken, but its lock, `<key>.lock`, is longer than
      S3 holds, so no run could take the lock. A key is now 1019 bytes at most, in UTF-8
- [x] Every command takes and releases the lock itself, so the engine's own locking was
      reached only from tests. A plan, a run and every write through the state manager now
      refuse to start when the caller holds no lock, and take none of their own
- [x] The state is renamed into place, and the journal appended to, without an fsync, so
      a power loss may leave either empty on a file system that reorders writes. Every
      local write is now flushed, and its directory too, before the journal is removed

### Commands

- [x] `clay force-unlock <id>`: a run that dies leaves its lock behind; the error names
      its id, and this releases that lock on any backend, and no other
- [x] `import` blocks take over a resource that exists but is not in state. The plan
      shows the import and what it changes, so it is approved like any change, where a
      `clay import` command would write state unseen
- [x] An `import` block takes its id from any expression known at plan, read as the walk
      reaches `to`
- [x] An `import` block takes `for_each`, one import for each item, with a key of `to`
      read from `each`
- [x] An `import` block in a root module may name a resource inside a module
- [x] `clay state pull`: print the state as JSON, for a script or a backup
- [x] `clay state push`: write a state from a file, refused where it would drop a later one
- [x] A backend that keeps no journal, as `http` or S3, and refuses a write in the middle of an
      apply loses the object just made. Keep the state in a file here, for `state push`, and
      refuse `plan` and `apply` while it is there
- [x] `clay destroy`, and `plan -destroy`: today the only way to remove everything is to
      empty every `.clay` file
- [x] A root variable takes a value from outside the configuration: `-var`, a variables
      file and the environment
- [x] Workspaces: `clay workspace new | select | list`, one state per workspace
- [x] `clay workspace delete`, which refuses a workspace whose state still holds resources
- [x] `clay init` moves every workspace, not only `default`, so a backend can change while
      named workspaces exist
- [x] `plan --detailed-exitcode`, so a script can tell no changes from changes: 0 when an
      apply would do nothing, 2 when it would do something, 1 on an error. What an apply
      would do counts, so a change to outputs alone or to state alone exits 2. Where a
      refresh finds drift and nothing else changes, Terraform exits 0 and Clay exits 2
- [x] `CLAY_WORKSPACE` chooses the workspace for one command, over `.clay/workspace`
- [x] A saved plan names its workspace, and `apply` in another one refuses it by name. The
      lineage alone misses a state copied by hand
- [x] Workspaces on the `s3` backend, each state and lock an object of its own
- [x] Workspaces on the `azure` backend, each state and lock a blob of its own
- [x] `clay.workspace` reads the name of the workspace in the configuration. `validate`
      holds for every workspace, so there it is a string not known yet; Terraform's gives the
      selected name
- [x] The plan lists what a resource to create holds, and names the attribute that forces a
      replace, so the values can be read before answering `yes`. Terraform marks the line of
      each such attribute; Clay gives them a line of their own, `replace forced by: path`,
      since the attribute need not be among the changes

## 4. Providers

The CLI imports one provider, `local`, and loads any other from a package; the registry
keys providers by resource type. A `provider` block configures an instance of a provider,
and one with an `alias` a second instance.

- [x] `contracts` splits in two. It holds both the engine's contract with a provider
      (`Provider`, `Schema`) and value types the engine shares with itself (`Address`,
      `State`), so a provider written elsewhere would depend on the engine's own types.
      This comes before a provider can be loaded from a package
- [x] Provider instances with configuration: `provider "aws" { region = "..." }`, and
      aliases for a second instance of the same provider. A destroy works out only the
      `provider` blocks and what they read
- [x] A module call passes provider aliases to its module, as in
      `providers = { cloud.west = cloud.us }`, so a block in it can name an alias
- [x] A plan refreshes after the configuration loads, as Terraform does. It reads every
      resource first today, so a mistake in `main.clay` is reported only after every read
      and a read error hides it, and a provider configured by a `provider` block would be
      asked to read before it is configured
- [x] Loading a provider from a package instead of a hard-coded import
- [x] A provider can supply a state backend, so the code for one cloud's storage lives
      beside the provider for that cloud, and the engine keeps fewer backends of its own
  - [x] The lock, the workspaces and the state's format are written once, over a store of
        texts by key. S3 and Azure each held a copy of them
  - [x] `backend "cloud" "bucket"` uses the store `bucket` from the package that `providers`
        lists as `cloud`. `.clay/backend.json` keeps the package, so `init` can reach the old place
        once the block is gone. `init`, `output`, `state`, `workspace` and `force-unlock`
        load that package alone
  - [x] The Azure backend moves to `providers/azure`
  - [x] The S3 backend moves to `providers/aws`
- [x] A provider is told where the run is. Each reads `process.cwd()` for itself, so a
      relative path means whatever the shell was in
- [x] `null_resource` acts on its `triggers`. A change to them plans an update and the
      update does nothing. A change now replaces it, so its `id` is new and its
      provisioners run again, as in Terraform
- [x] A first remote provider to prove the shape, small enough to keep tests real: an
      HTTP or GitHub provider before an AWS one. `@clay/provider-http` gives the `http`
      data source and `rest_object`, with credentials, retries, TLS, redirects and import
- [x] `rest_object` sends each request once, with 30 seconds for it, so a server that is
      busy for a moment fails the apply. The `provider "http"` block now sets the tries and
      the timeout as the `http` backend does. A POST is tried again only after a 429
- [x] `rest_object` sends no credentials, so an API that asks for them cannot be managed.
      The `provider "http"` block now sets `headers`, sent with every request, and
      `username` and `password` for basic auth
- [x] `rest_object` cannot sign in to an API that takes an OAuth2 token. The
      `provider "http"` block now asks for one with the client credentials grant, as
      Terraform's restapi does in `oauth_client_credentials`
- [x] `rest_object` updates with PUT alone, so an API that takes only a PATCH cannot be
      changed in place. `update_method` now takes `PATCH`, which sends the whole of `data`
- [x] `rest_object` trusts only the CAs Node and the system trust, and shows no client
      certificate, so an API behind a company CA or one that asks who the client is cannot
      be reached. The `provider "http"` block now names `ca_certificate`, and
      `client_certificate` and `client_key`, as files
- [x] The `provider "http"` block took certificates only as files. Terraform's restapi
      also takes the PEM text, in `cert_string`, `key_string` and `root_ca_string`, which
      a CI run can pass in a variable. The block now takes the text, in
      `ca_certificate_pem`, `client_certificate_pem` and `client_key_pem`, and `file()`
      reads one from a file
- [x] A provider cannot say that a reason it gives holds no value, so where a sensitive
      value is sent every reason is hidden. A `password` set with no `username` is
      refused with no word of why, though the reason names only settings. A provider
      now throws the kit's `Refusal`, which names the settings whose values it quotes, and
      Clay shows it where none of them was sent sensitive
- [x] An `http` data source read that failed, by an answer outside 2xx, no answer or a
      failed TLS handshake, said only that its reason is hidden wherever a sensitive value
      was sent, as a token in `request_headers`, though the reason quotes only `method` and
      `url`. The read throws a `Refusal` now, which quotes those two
- [x] A sensitive value of a `provider` block was printed in what a call on its resources
      or data sources said: with `url = var.base`, `var.base` sensitive, a failed create
      printed `POST https://api/s3cret-tenant/things got no answer`. Clay counted only the
      values of the call itself. Now it counts the block's too, and a `Refusal` names the
      settings of the block it quotes in `quotesConfig`
- [x] An import printed a sensitive value of the resource it imports to. With
      `path = var.p` and `var.p` sensitive, an import of the id `..` said it names no
      single object in `/s3cret-things`, and the read after it quoted the path too. With
      `ignore_changes = [data]`, an output showed a password in `data`. An import now
      keeps the marks of the block for both calls and for what it brings in
- [x] `rest_object` printed a sensitive part of `data` that the server gave back. With
      `data = { password = var.p }`, `plan`, `state show` and an output showed the password
      in `response`. So did `response_body` and `response_headers` of the `http` data
      source for a sensitive `request_body`. Each is now sensitive where what was sent is
- [x] `rest_object` and its token request failed with a reason Clay hid wherever a
      sensitive value was sent, as a key in `data` or a `password` of its block, though
      most quote only the path and the block's `url`. Clay now shows the request and its
      status, as in `POST https://api/things answered 422`, and adds the server's text
      only where nothing sent is sensitive. A token request names the error code of the
      OAuth2 standard
- [x] Clay hid a reason that held any text of an attribute with a sensitive part, its
      other parts and its keys too. With `data = { id = 5, password = var.p }`, a refusal
      of `POST https://api/guides` was hidden, as "guides" holds "id". Only the sensitive
      parts are looked for now
- [x] `local_file`, the resource and the data source, `command_exec` and `local-exec` failed
      with a reason Clay hid wherever a sensitive value was sent, though most name only a
      path or an exit code. A file error is now shown unless the path is sensitive. Where
      the command of a `command_exec` is, only how it ended is shown
- [x] `rest_object` cannot send a query, as an API that takes its key there asks: `url`
      refuses a `?`. Terraform's restapi sets one on each resource, in `query_string`,
      which a state keeps. The `provider "http"` block now sets `query`, added to every
      request and named in no message
- [x] The `http` data source sends its request once, with 30 seconds for it, and has no
      block to say otherwise. Terraform gives it `retry` and `request_timeout_ms`. It now
      takes the retry settings of `provider "http"`, with their names and defaults
- [x] The `http` data source trusted only the CAs Node and the system trust, and those
      named in NODE_EXTRA_CA_CERTS, and showed no client certificate. Terraform gives it
      `ca_cert_pem`, and `client_cert_pem` with `client_key_pem`. It now takes
      `ca_certificate_pem`, `client_certificate_pem` and `client_key_pem`, as the
      `provider "http"` block names them
- [x] A redirect the `http` data source or the `http` backend was answered printed its
      `Location` whole, which may hold a signature or a value the request sent. It is
      shown without its query now, and the data source leaves it out where a value it
      sent is sensitive
- [x] The `http` data source followed no redirect, so an address that moved failed the
      read. A GET or HEAD now follows up to 10. Terraform sends another server every
      header but a few it knows as secret, so an `X-Api-Key` goes along; Clay sends only
      the three that hold none, and no client certificate
- [x] The `http` data source reads a body that is no UTF-8 with U+FFFD in place of each
      bad byte, so a binary file cannot be read. It now gives every body in
      `response_body_base64`, and `response_body` is null where the body is not UTF-8.
      Terraform gives the broken text there with a warning; Clay has no warnings, and
      broken text would reach the state without a word
- [x] Nothing in Clay took base64: `local_file` wrote only text, so a binary file read
      over HTTP or from disk could not be written. `local_file` now takes exactly one of
      `content` and `content_base64`, a group a schema names with `oneOf`, and reads the
      file back the way it was given. A `base64decode` function would not do it: a Clay
      string is text, which the bytes of a binary file are not
- [x] `rest_object` and the OAuth2 token answer read JSON that is no UTF-8 with U+FFFD in
      place of each bad byte, so a value the server never sent landed in the state. Such
      an answer is refused now, as JSON must be UTF-8
- [x] `local_file`, the resource and the data source, reads a file that is no UTF-8 with
      U+FFFD in place of each bad byte, so a binary file cannot be read. So did
      `command_exec` with what a command prints. The text is null now where the bytes are
      not UTF-8, and the data source gives `content_base64` too. A resource whose file is
      no longer UTF-8 plans an update from null, which writes the file again
- [x] `rest_object` takes its `id` only from the `id` key at the top of what a POST
      answers, so an API that puts it deeper, as `data.id`, cannot be managed. `id_key`
      now gives the keys that lead to it, as `["data", "id"]`; a path in one string, as
      Mastercard's `"data/id"`, cannot hold a key with `/` in it
- [x] `rest_object` cannot manage an API where the client picks the id and sends a PUT to
      `path/id`. Given an `id`, it now creates with a PUT there, and another `id` replaces
      the object. Mastercard's provider has ten path and method settings for this; one
      setting covers the common case, and more can come where an API needs them
- [x] `rest_object` replaces the object when `data` changes, so it gets a new `id`. A
      change now sends a PUT to `path/id`
- [x] `rest_object` does not see a change made outside Clay: a read updates `response`
      but not `data`. It now compares the keys `data` sets with what the server holds,
      and leaves out the keys the server adds or does not return
- [x] A provider cannot hand back an object that a create made before it failed, so the
      state forgets it. A create now gives it to `made` as soon as it exists, and a failure
      after that keeps it tainted, so the next plan replaces it, as in Terraform
- [ ] A GitHub provider, once the HTTP one has proved the shape: a real service, with its
      own limits and errors, which a test server written for Clay cannot stand for
- [x] An import gives the provider only the id, so an object found by more than its id,
      as a `rest_object` by its `path`, cannot be imported, and every key the server adds
      shows as a change. It now also gets the values the block sets, checked by `validate`
- [x] `rest_object` cannot be imported. An `import` block now finds it by the server's
      id and the block's `path`, and reads it as a refresh does
- [ ] A provider can name what identifies a resource apart from its values, for `import`
      and for finding it again, once a remote provider needs it. A file's path is already
      its id. Terraform 1.12's resource identity
- [ ] `local_file` takes two paths for two files in rare file system corners. An empty
      volume mounted under a directory with the other case rule is judged by that
      directory. `é` as one character and as `e` with an accent are two names, though
      macOS keeps them as one. A link that points nowhere is named as written. Each needs
      code that only this provider uses, so it waits until a user meets it

## 5. Errors and tooling

- [x] Errors about a configuration that carry no position. Each is thrown where the
      position is at hand, and each prints as one bare line: a `module` block with no
      `source`, a `source` that names no file, a `source` cycle, a `variable` with no
      value, and the graph's dependency cycle, which knows the node but not the line and
      prints the graph's own key, `vars:a`, for a variable the configuration spells `var.a`
- [x] An attribute name had no position of its own. Only its value was a node, so an
      error about the name pointed a caret at the value next to it: a name a resource,
      a data source, a provider, a provisioner, a module call or a backend does not take,
      a computed value set, two of a `oneOf` group, `for_each` beside `count`, and a
      name the parser refuses in `variable`, `output`, `import`, `moved`, `validation`
      and `clay`. Blocks checked outside the parser now keep where each name is written
- [x] A reference in a string that fails as it is resolved pointed at the string, not at
      the reference. A reference now fails at its own position, and a part that cannot
      be joined at the part's, so an index past the end, a missing key, a null, an
      instance a resource does not make or an operation that fails points at the
      reference, at plan and at apply
- [x] A literal cannot be indexed, where HCL reads one: `value = [1, 2][0]` and
      `value = { a = 1 }.a` are refused with `Expect attribute name.`, and inside a call with
      `Expect ')' after the arguments.` Now any value that is not a reference takes steps:
      a list, a map, a `for`, a call and a value in parentheses
- [x] A `for` over a tuple not known yet was thought to give its item no type. It gives
      each item its type, so `x + 1` over `cond ? [true] : [false]` is refused at plan.
      Over `["a"] : ["b"]` it plans, as a string not known yet may be `"5"`; only the
      values a branch can give could refuse it, and a type does not hold them
- [x] "Did you mean": a name a typo away from a declared one says which it may mean,
      for references, functions, provisioners, resource and data source types,
      provider names, attribute names, module inputs, block types, meta-arguments and
      the keys of an object. A body that takes a fixed few words, as `lifecycle` or
      `variable`, names all of them instead. A map's keys are its data, and a sensitive
      value's are hidden, so neither is named
- [x] A provider that failed to create, change, destroy or read an object was shown by the
      object's address alone, with no file or line, and so was a provisioner that failed.
      Each now shows its block, and a provisioner its own line. An object whose block is
      gone still shows its address alone, and so does every object in a `clay destroy`,
      which works out no resource block so that a broken one cannot stop it
- [x] An `http` data source sent a header set to null as the text `null`, so
      `Authorization = cond ? token : null` sent `Authorization: null`. It is left out now,
      as in `headers` of `provider "http"`
- [x] Provider errors carry what to do next, not only what went wrong. A file that cannot
      be read or written says why in plain words, as `"x" is a file, not a directory`; a
      401 names the settings that give credentials, or the one refused; and the S3
      state store names the permission an `AccessDenied` needs
- [x] A module output that does not exist is reported two ways. Read from a resource,
      the graph says `module "m" has no output "x"`. Read from a data source, which
      loads before the graph, the resolver says
      `Output "x" not found in module "module.m"`, with the scope key where the
      module's name should be. The resolver says the same for an output that is declared
      but has no value yet, so the two need telling apart; once data sources are graph
      nodes, the graph refuses the undeclared one
- [x] An output, a local or a variable that failed at apply, a data source that could not be
      read and a provider that could not be configured stopped the whole run. Each is a
      `failed` event now: what reads it does not start, and the rest goes on. A plan that
      does not match the configuration still stops the run
- [x] An output may be named `__proto__`. The plan and the apply collected root outputs
      into a plain object, where that name sets a prototype instead of a key, so the plan
      never held it and the apply refused it. Both collect them in a map now, as a module's
      outputs already were
- [x] A word after a command that takes none was ignored: `clay output nope` printed every
      output and exited 0, and `clay destroy local_file.a --yes` destroyed every object in
      state. Every command now refuses a word it does not take
- [ ] Error messages are written three ways: the parser's `Expect '}' after block body.`,
      `Module "m" is missing a valid "source" attribute.` beside `module "m" has source ...`,
      and engine wording that reaches the user,
      `Data source "x" not found (or not resolved yet)` and
      `Invalid resource reference ...: Resource ... not found in state`
- [ ] Text from outside Clay is quoted in messages three ways: raw as `"${text}"` in about
      200 places, with `JSON.stringify` in about 16, and with `jsonText` in the rest. Raw, a
      text with a `"` in it reads wrong, as in `Invalid address "${input}"`; with
      `JSON.stringify`, two texts that differ only in a character that shows nothing print
      alike. Most raw ones quote a checked name, which holds neither, but some take any
      text: an address read from a state file before it is checked, a `for_each` key, the
      name `--var` gives, a module `source` and its directory, an import id. One rule:
      every text a message quotes goes through `jsonText`, one package per change
- [x] A parse error named no block: a bad attribute in a variable printed `on main.clay line 3:`
      where a resolve error adds `, in variable "region"`
- [x] `apply` says a missing file is missing the same way twice. A missing plan file and a
      missing configuration are reported with different prefixes today
- [x] `Address.parse` says `got 1 parts` when it refuses an address
- [ ] `clay graph`: the dependency graph in DOT
- [ ] `clay fmt`: one layout for every file, so diffs show changes and not style

### Code health

Nothing here changes what Clay does. Each is a place the next change has to work around.

- [x] `ActionExecutor.executeCreate`, `executeUpdate` and `executeDelete` are public only
      because tests call them
- [x] `validatePlanFile` is exported although `parsePlanFile` is the way in
- [x] `Graph.getNode` is followed by `!` at six call sites; the graph should hand back a
      node or say it has none
- [x] `ModuleLoader.loadModuleTree` is `async` with nothing to await, and walks the same
      statements as `loadChildModule` does
- [x] The root address is spelled three ways
- [x] `applyGraph` reads `?.dependencies ?? []` in two places, which reads a missing state
      entry as one with no dependencies
- [x] The CLI rebuilds the module file layout that `RecordingFiles` already snapshotted
- [x] A `state show` test feeds a resource with no `attributes`, which `parseState` now
      refuses to read; the branch it covers may be unreachable
- [x] `ActionExecutor.executeUpdate` says "the plan resolved these against an older
      state", but `action.attributes` is the parsed block and was never resolved;
      `executeCreate` does the same resolve with no comment
- [x] Ordering an apply takes time that grows with the square of a module's instances where
      each instance has an object going away that another of its own reads: every dependency
      is held against every instance. Ordering 8000 instances takes about 6 seconds
- [x] Planning a data source in a module with a count takes time that grows with the square of
      the module's instances: each reads every instance's address and every key in state to
      find its own. A plan of 4000 instances where nothing changes takes about 8 seconds
- [x] Ordering an apply takes time that grows with the square of a block's instances where a
      data source read at apply reads the block, the block is replaced and so is what reads
      it: what comes before each old object is found again. 4000 instances take 1.4 seconds
- [ ] Ordering objects going away of two blocks that read each other in state, as after a
      dependency was turned around, takes time that grows faster than the square of their
      instances: each read searches for a loop. 800 instances of each take 2.3 seconds
- [x] `LoadedResource.uniqueId` is `address.toString()` under a second name
- [x] A block's key for all its module instances (the graph node) and its key in one module
      instance are both plain strings, built by hand in many places. The two are the same in
      the root module, so a mix-up passes the tests there. The variable and local keys a
      reference names already differ in this way
- [x] A module, resource or data source as the configuration writes it and an instance of
      it are the same type (`ModuleAddress`, `Address`, `DataAddress`), so one passes where
      the other is wanted. Code drops the keys by hand with `withoutKeys()` where it needs the
      written one
- [x] The type of an object type is spelled out three times in the orchestrator, in
      `withLeftOut.ts`, `declared.ts` and `unify.ts`
- [x] Comments that restate the code: the `// e.g., "my_file"` trailers in `ast.ts`, the
      `// {` and `// }` trailers in `tokens.ts`, the `forceNew` explanations in the local
      provider

- [x] A module input the apply cannot work out is shown without the module it is given to,
      as only the plan places it there
- [x] `clay validate` accepts a rule no value can meet, on a root variable with no value, where
      nothing reads the variable, and refuses it where something does
- [x] Plan and apply work out blocks in classes that repeat each other: `DesiredStateBuilder` and
      `DataPlanner` for one, `ApplyVisitor` for the other. Each reads count and for_each,
      makes data source instances, resolves their inputs, expands module calls and works out
      locals and outputs, so a fix to one has to be made in both
- [x] A value not known yet travels two ways: as `UNKNOWN` inside the data, and as a thrown
      `UnresolvedReferenceError` that seven files catch and turn back into a value
- [x] `validate` misses mistakes in `module.m[0]`, or a whole resource or data source, while
      its count or for_each is not known: its names are known, but the whole reads as a
      value of any type, so `[10, 20][length(module.m[0]) + 4]` is taken and plan refuses it
- [x] `count` and `for_each` are refused as sensitive where they read an attribute given a
      sensitive value its resource may not hold: one that is or may be null, which sets
      nothing, or one whose change `ignore_changes` leaves out
- [ ] `validate` refuses `count = length(local_file.f.content)`, or an output of the content,
      as sensitive where the content is a secret `ignore_changes` leaves out, though plan
      takes it: `validate` reads no state, so it cannot tell what the resource holds
- [ ] `validate` takes what plan refuses while a block's count or for_each is not known: an
      output shows a sensitive value of it (`module.m[0].secret`, `local_file.r[0].content`),
      and an output with no `type` is compared with another type (`module.m[0].a == 1`)
- [x] Whether a part not known yet is an error hangs on `Planned.begin()`, a mode that is never
      reset, and an apply that is left with one gives it on
- [ ] Not every place asks whether a value not known yet may be null. `merge({ a = [1] }, var.n).a[0]`
      is refused by the type of `a` in `var.n`, though a null `var.n` is left out. A sensitive
      null given to a resource attribute is called sensitive for certain, though the default
      of the schema replaces it, and a template, never null, must stay so
- [ ] `ReferenceResolver` builds its own resolvers instead of taking them in its
      constructor, and `DesiredStateBuilder` takes ten collaborators, most of them maps
      every component writes to
- [x] An object is lost where a provider's `create` returns a value state cannot hold: a
      BigInt fails the write of the state, and an object that holds itself never ends
- [x] A schema's type or default that holds itself never ends, and a schema whose reading
      throws, as from a getter, is reported as a bug in Clay
- [x] A value whose reading throws, as from a getter, in what a store package declares or a
      store returns is reported as a bug in Clay
- [x] A small value a provider gives can stand for one too large to walk, as a map that holds
      one map under two keys, 40 times over, and Clay never ends on it. It needs a limit of size
- [x] The same in the configuration, as `locals` that each hold the last one under two keys
- [x] An object is lost where a provider's `create` returns, or says it made, an instance of a
      class: the answer is refused as no object, though its fields could be kept
- [x] A string longer than Node can hold is reported as a bug in Clay, and not as a mistake
      where it is written
- [x] A plan whose state would hold more than 256 MB, where one text holds 512 MB at most, is
      refused before anything is made
- [x] A journal cut inside a character by a killed run, or longer than Node can hold as one string,
      cannot be read, so neither can the state
- [x] Objects made at the same time are all lost from a local state where their journal lines are
      longer together than Node can hold as one string
- [x] A state longer with its journal than Node can hold as one string cannot be backed up, so
      nothing can make it smaller
- [x] `state rm` takes one address, so a state still longer than Node can hold as one string
      without that object cannot be made smaller by it, and the backup is of the state before
      the last object removed
- [x] A character past U+FFFF that shows nothing, as in the flag of Scotland, is written to the state
      as another one, so every plan replaces the resource that holds it
- [x] An address Clay prints cannot be pasted into a `moved` or an `import` block where its key holds
      a character that shows nothing, nor into any string where the character is past U+FFFF
- [x] `jsonText` runs out of memory on a text of tens of millions of characters it escapes itself,
      as DEL or a zero-width space, and Node ends with the state not written
- [x] `length` of a text, and `format` with a width or a precision, make a string of each character:
      a file of 20 MB takes 7 seconds, and Node runs out of memory on one of 40 MB
- [x] An error on a line of tens of MB runs Node out of memory, as the line is split into its
      characters to place the mark under it
- [x] A string written in a configuration is put together one character at a time as its escapes
      are read, so Node runs out of memory on one of tens of MB
- [x] A string of 8 MB written in a configuration is reported as a bug in Clay: the lexer reads it
      with one regular expression, which runs out of stack. So is a heredoc with a line that long
- [x] A heredoc whose name is 40,000 characters long is reported as a bug in Clay, as the name is
      made into a regular expression
- [x] A number of 100,000 digits, most of them zeros, takes 7 seconds to be refused, as its zeros
      are trimmed with a regular expression whose time grows with the square of their count
- [ ] A string of a hundred parts that each make a text of tens of MB, as `"${upper(local.t)}..."`,
      runs Node out of memory: the parts are measured only once all of them are made
- [x] An error met while a lock is released is only named in the message about the lock, so
      a bug in Clay there shows no stack
- [x] `tryAt`, `withPlace`, `hidingReason` and the refresh's `readBack` catch every error, so
      a `TypeError` in the engine is reported as a mistake in the configuration, or hidden
      as "failed on its configuration"
- [x] A saved plan holds each action's parsed attributes and the configuration's text, and
      the apply resolves the first while it builds the graph from the second. Now it holds
      the text only, and the apply resolves each block from it
- [x] `planner/src/index.ts` holds the plan file, the diff, the plan and apply checks and
      `plan()` in one file of 700 lines
- [x] `contracts/src/index.ts` holds unknown values, attribute paths, sensitive marks, the
      state and its readers, the schema and the provider contract in one file
- [x] `planner` depends on `parser` only for `DesiredResource.block`, from which it reads
      one flag, `lifecycle.preventDestroy`
- [x] `orchestrator/src` holds 39 files side by side. `components/` names nothing, and
      `applyGraph.ts` above it imports from it
- [x] Most of `Value.ts` is the arithmetic of sensitive marks, not the value itself
- [x] `cli/tests/e2e` holds 99 files in one folder
- [x] `Parser.ts` parses blocks, values and types in one class of about 70 methods
- [x] `ReferenceResolver.ts` reads references, `for` expressions, operators and templates
      in one class of 900 lines
- [x] No lint rule caps the length of a file, so the files above grew unnoticed
- [x] No lint rule keeps the order of the `orchestrator` folders the README gives, so an
      import the wrong way goes unnoticed
- [x] The `Orchestrator` class lives in `orchestrator/src/index.ts`, the file that names
      what the package gives
- [x] `expressions/references` imports from `expressions`, which imports it back: four
      resolvers sit below `ReferenceResolver`, which calls them. The folder rule checks only
      the top folders, so it lets this through
- [x] `parser` has an import cycle in `ast`, `body` and `reference`, and `state` one in
      `httpTls` and `httpRequest`; nothing stops a new cycle between files
- [x] `LocalProvider` names its resources in a list and again in a map, so a new one goes
      in two places
- [x] The README says what each package does, but not how to add a backend, a resource or
      a provider, nor how the packages inside `state` and `parser` are laid out
- [x] `PlanRunner`, `ReferenceResolver`, `DesiredStateBuilder` and `ActionExecutor` run
      past 400 lines each; the lint cap of 350 counts no blank line or comment
- [x] Workspace packages are not `"private": true`, so `npm publish -ws` would publish them;
      four of eight have a `lint` script
- [x] CI runs Node 22.15 only, the lowest `engines` allows, and not the newest

### Test health

- [x] `ReferenceResolver.spec.ts` has a test titled "resolve Array of References
      recursively" that asserts the array comes back unresolved, under a 28-line
      transcript of someone reading the code, naming an `Orchestrator.convertAttributes`
      that does not exist. It feeds a raw array, which the resolver is never handed;
      attributes arrive as a `List` node
- [x] Two `Orchestrator.advanced` tests are titled for dependency order and for a
      reference to another resource, and each asserts only that two resources were
      created; both pass with every graph edge removed
- [x] Comments in `ModuleLoading.spec.ts` and `ModuleDataFlow.spec.ts` name
      `Orchestrator.run` and `Orchestrator.ts`, which do not exist, and ask questions
      rather than state reasons
- [x] `describe` titles say "Phase 4" and "Phase 5", which mean nothing in the repo
- [x] `ApplyPlan.spec.ts` says the CLI parses on import, so its tests drive the
      orchestrator, while ten other e2e specs run the CLI
- [x] `Graph.spec.ts` asserts the flattened list of a simple sort, `sorted.flat()`, where
      the layers are deterministic and should be asserted
- [x] Regression tests explain what used to happen; a comment says what the test pins
- [x] Test comments of the `// Setup`, `// Verify`, `// Mock X` kind restate the line
      below them, across `Orchestrator.spec.ts`, `StateManager.spec.ts`, `Graph.spec.ts`
      and others
- [x] No test puts a reference inside a list: `tags = [local_file.a.id]`. With
      `resolveList` passing a `Reference` node through unresolved, all 452 tests pass
- [x] No test has a delete fail. The `failed` event, the kept state entry and the
      released lock on that path are unpinned. A replace whose create fails after the
      delete is untested the same way
- [x] Data sources have no end-to-end test; the only `data` block in `e2e` is an error
      case, since `LocalProvider.read` returns `{}`
- [x] The two `command_exec` "execute" tests assert only that an id came back; they pass
      with the command never run and with `cwd` ignored
- [x] `Orchestrator.spec.ts` "should register a provider" asserts only `not.toThrow`,
      and passes with registration removed
- [x] `ModuleOutputResolver.spec.ts` shares one `ScopeManager` between its tests, and its
      "not found" test passes only because no earlier test set that key
- [x] `ModuleLoading`, `ModuleDataFlow` and `ModuleDataSources` stub `plan` and hand-write
      the actions, `modulePath` included, so the module address they appear to test is
      their own fixture
- [x] The CLI's unit tests mock the engine or the state: `Init`, `Output`, `State`, `Plan`
      and `Apply`. Each test either goes, where an e2e covers it for real and breaking its
      line fails that e2e; moves to an e2e; or stays, for what only a mock can reach
- [x] `ModuleLoading.spec.ts` asserts `toHaveProperty(expectedKey)` twice in a row
- [x] `toBeDefined()` alone pins nothing in `State.spec.ts`, `StateCommands.spec.ts`,
      `DataSources.spec.ts`, `ModuleDataFlow.spec.ts`, `Planner.spec.ts` and
      `LocalProvider.spec.ts`
- [x] 62 of the 99 e2e specs define `newOrchestrator` and register the local provider
      themselves, in 14 forms; only `start.ts` is shared. `placeOf`, `clayIn` and
      `errorOf` are copied word for word into 19, 12 and 7 specs
- [x] Each package's coverage counts what its tests import from other packages, so
      a package's own figure is low for code the e2e tests cover. CI holds no threshold
- [x] Old test titles read `should ...` beside the plain sentences of the rest
- [x] Ten e2e files each write their own `refusal`, which runs the CLI and returns what
      it printed to stderr. It belongs in `helpers.ts` beside `clayOutput`

## 6. Later

Ideas that need the sections above first.

- A programmatic API: `plan()`, `apply()`, `destroy()` with events, for use from a script
- Configuration in TypeScript, `clay.config.ts` with `defineConfig`, typed per provider
- Snapshots of state with rollback
- Modules from a registry or a git repository, fetched by `clay init`
- A plan as an HTML page, with the diff highlighted
- Cost estimation: a provider says what a resource costs, the plan sums the change
- A language server: completion, go to definition, hover; a VS Code extension on top
- Benchmarks on large configurations, and fuzzing the parser and the state reader
- Once Clay has users, each `STATE_VERSION` bump comes with an upgrade step that reads the
  version before, the way Terraform's `states/statefile` upgrades on read. Until then an
  older state is refused
- The Azure backend takes the OIDC token of the CI itself, as Terraform's `use_oidc` does,
  so a job needs no `az` and runs past the hour an `azure/login` token lasts

## Done

What shipped, by area. The README and `LANGUAGE.md` say how each works today.

- [x] Language: `resource`, `data`, `variable`, `output` and `module` blocks; strings,
      integers, booleans, lists and maps; references and `${...}` interpolation; comments;
      block kinds usable as attribute and map names; a duplicate block, attribute or key
      refused
- [x] Parser errors and resolve errors carry the file, line and column, the block and
      the module instance, and the CLI prints the source line with a caret
- [x] Dependency graph with cycle detection, sorted into layers; variables and outputs
      are nodes, so a value is resolved after what it reads
- [x] Planner: create, update, replace, delete and no-op from config against state;
      a value fed by a pending resource is unknown
- [x] Modules: loaded from a directory, nested, inputs from the caller, outputs to the
      caller; reaching inside one is refused
- [x] Data sources: `data` blocks read through the provider, scoped per module
- [x] State: JSON file with a serial, atomic write, backup, lock; written after every
      change; dependencies recorded so deletes run in reverse order
- [x] Saved plans: `plan --out` writes the plan with its configuration and modules;
      `apply <file>` runs it and refuses it if the state moved on
- [x] CLI: `init`, `validate`, `plan`, `apply`, `output`, `state list | show | mv | rm`
- [x] Local provider: `local_file`, `random_string`, `null_resource`, `command_exec`
- [x] Tests: unit tests per package and end-to-end tests that run the engine with the
      real provider in a temp directory; CI on every push and pull request; eslint and
      prettier on commit
