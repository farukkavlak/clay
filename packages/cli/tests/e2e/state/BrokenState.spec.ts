import { STATE_VERSION } from '@clay/core';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPlanCommand } from '../../../src/commands/plan';

describe('a state file that is not valid state', () => {
  let dir: string;
  let cwd: string;
  let printed: string[];

  const planWith = async (state: string) => {
    await fs.writeFile(path.join(dir, 'clay.state.json'), state, 'utf8');
    await createPlanCommand().parseAsync(['node', 'clay']);

    return printed.join('\n');
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-broken-state-'));
    await fs.writeFile(path.join(dir, 'main.clay'), `resource "local_file" "a" { path = "${path.join(dir, 'a.txt')}" content = "a" }`, 'utf8');
    cwd = process.cwd();
    process.chdir(dir);
    printed = [];
    const record = (...args: unknown[]) => printed.push(args.join(' '));
    vi.spyOn(console, 'log').mockImplementation(record);
    vi.spyOn(console, 'error').mockImplementation(record);
    // The command exits the process when it fails, which would take the test runner with it.
    vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.chdir(cwd);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['resources that are not a record', `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":"oops"}`, 'its resources are not a record'],
    ['outputs that are not a record', `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","outputs":"oops","resources":{}}`, 'its outputs are not a record'],
    ['a resource that is not a record', `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":5}}`, '"local_file.a" is not a record'],
    [
      'a deposed object that is not a record',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[5]}}`,
      'a deposed object of "local_file.a" is not a record',
    ],
    [
      'a resource with no attributes',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a"}}}`,
      'the field attributes of "local_file.a" is not what Clay writes',
    ],
    [
      'a resource whose sensitive parts are not steps',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"sensitive":"content"}}}`,
      'the field sensitive of "local_file.a" is not what Clay writes',
    ],
    [
      'a resource whose sensitive mark has a marker before its last step, where it would hide nothing',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"sensitive":[[-3,"content"]]}}}`,
      'the field sensitive of "local_file.a" is not what Clay writes',
    ],
    [
      'a resource whose exact mark follows every item, where it names no key',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"sensitive":[["content",-1,-4]]}}}`,
      'the field sensitive of "local_file.a" is not what Clay writes',
    ],
    [
      'deposed objects that are not a record',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":"oops"}`,
      'its deposed objects are not a record',
    ],
    [
      'deposed objects under something that is not an address',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"nope":[{"attributes":{}}]}}`,
      '"nope" is not the address of a resource, so it cannot hold deposed objects',
    ],
    [
      'an empty list of deposed objects',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[]}}`,
      'the deposed objects of "local_file.a" are not a list with an object in it',
    ],
    [
      'a deposed object with no attributes',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[{}]}}`,
      'the field attributes of a deposed object of "local_file.a" is not what Clay writes',
    ],
    [
      'a deposed object whose dependencies are not a list',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[{"attributes":{},"dependencies":"x"}]}}`,
      'the field dependencies of a deposed object of "local_file.a" is not what Clay writes',
    ],
    [
      'a deposed object with a dependency that is not an address',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[{"attributes":{},"dependencies":[42]}]}}`,
      'the field dependencies of a deposed object of "local_file.a" is not what Clay writes',
    ],
    [
      'a resource with a dependency that is a number',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"dependencies":[42]}}}`,
      'the field dependencies of "local_file.a" is not what Clay writes',
    ],
    [
      'a resource with a dependency that is not an address',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"dependencies":["nothing"]}}}`,
      'the field dependencies of "local_file.a" is not what Clay writes',
    ],
    [
      'a deposed object whose sensitive parts are not steps',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[{"attributes":{},"sensitive":"content"}]}}`,
      'the field sensitive of a deposed object of "local_file.a" is not what Clay writes',
    ],
    [
      'a deposed object with a sensitive index that is not whole',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[{"attributes":{},"sensitive":[["content",1.5]]}]}}`,
      'a sensitive index of a deposed object of "local_file.a": 1.5 is not a whole number',
    ],
    [
      'a deposed object whose destroy provisioners are not a list',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[{"attributes":{},"destroyProvisioners":{}}]}}`,
      'the field destroyProvisioners of a deposed object of "local_file.a" is not what Clay writes',
    ],
    [
      'a destroy provisioner of a deposed object with a sensitive index that is not whole',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[{"attributes":{},"destroyProvisioners":[{"type":"local-exec","config":{},"sensitive":[["environment",1.5]]}]}]}}`,
      'a sensitive index of a provisioner of a deposed object of "local_file.a": 1.5 is not a whole number',
    ],
    [
      'a resource whose prevent_destroy is not true',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"preventDestroy":false}}}`,
      'the field preventDestroy of "local_file.a" is not what Clay writes',
    ],
    [
      'a resource whose tainted is not true',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"tainted":false}}}`,
      'the field tainted of "local_file.a" is not what Clay writes',
    ],
    [
      'a resource whose destroy provisioners are not a list',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"destroyProvisioners":{}}}}`,
      'the field destroyProvisioners of "local_file.a" is not what Clay writes',
    ],
    [
      'a destroy provisioner whose type is not a string',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"destroyProvisioners":[{"type":1,"config":{}}]}}}`,
      'the field destroyProvisioners of "local_file.a" is not what Clay writes',
    ],
    [
      'a destroy provisioner whose config is not a record',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"destroyProvisioners":[{"type":"local-exec","config":"echo"}]}}}`,
      'the field destroyProvisioners of "local_file.a" is not what Clay writes',
    ],
    [
      'a destroy provisioner whose sensitive is not a list of paths',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"destroyProvisioners":[{"type":"local-exec","config":{},"sensitive":"command"}]}}}`,
      'the field destroyProvisioners of "local_file.a" is not what Clay writes',
    ],
    [
      'a destroy provisioner with no config',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"destroyProvisioners":[{"type":"local-exec"}]}}}`,
      'the field destroyProvisioners of "local_file.a" is not what Clay writes',
    ],
    [
      'a destroy provisioner whose on_failure is not continue',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"destroyProvisioners":[{"type":"local-exec","config":{},"onFailure":"fail"}]}}}`,
      'the field destroyProvisioners of "local_file.a" is not what Clay writes',
    ],
    [
      'a destroy provisioner with a sensitive index that is not whole',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"destroyProvisioners":[{"type":"local-exec","config":{},"sensitive":[["environment",1.5]]}]}}}`,
      'a sensitive index of a provisioner of "local_file.a": 1.5 is not a whole number',
    ],
    [
      'a resource with a sensitive index that is not whole',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"sensitive":[["content",1.5]]}}}`,
      'a sensitive index of "local_file.a": 1.5 is not a whole number',
    ],
    [
      'a resource filed under another address',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"b","attributes":{}}}}`,
      '"local_file.a" holds local_file.b',
    ],
    [
      'a resource at an address no configuration can spell',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a b":{"resourceType":"local_file","name":"a b","attributes":{}}}}`,
      '"local_file.a b" is not the address of a resource: "a b" is not a name',
    ],
    [
      'a resource whose key holds a control character raw',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a[\\"x\\u007fy\\"]":{"resourceType":"local_file","name":"a","key":"x\\u007fy","attributes":{}}}}`,
      String.raw`a key is written as ["x\u007fy"]`,
    ],
    [
      'deposed objects under an address no configuration can spell',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.5":[{"attributes":{}}]}}`,
      '"local_file.5" is not the address of a resource, so it cannot hold deposed objects',
    ],
    [
      'a resource with a dependency on one instance, where a dependency names a block',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"dependencies":["local_file.b[0]"]}}}`,
      'the field dependencies of "local_file.a" is not what Clay writes',
    ],
    [
      'a deposed object with a dependency on one instance',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{},"deposed":{"local_file.a":[{"attributes":{},"dependencies":["local_file.b[\\"x\\"]"]}]}}`,
      'the field dependencies of a deposed object of "local_file.a" is not what Clay writes',
    ],
    [
      'a dependency no configuration can spell',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{},"dependencies":["var.x"]}}}`,
      'the field dependencies of "local_file.a" is not what Clay writes',
    ],
    [
      'an output no configuration can declare',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","outputs":{"a b":{"value":"x","type":{"kind":"string"}}},"resources":{}}`,
      'its output "a b" has a name no configuration can declare',
    ],
    [
      'a value nested deeper than any state Clay writes',
      `{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{"local_file.a":{"resourceType":"local_file","name":"a","attributes":{"content":${'['.repeat(20_000)}${']'.repeat(20_000)}}}}}`,
      'it is nested more than 500 levels deep',
    ],
    ['no version at all', '{}', 'its version is not a number'],
    ['text that is not json', '{oops', 'it is not JSON'],
  ])('refuses %s, and says which file', async (_, state, reason) => {
    const output = await planWith(state);

    expect(output).toContain(path.join(dir, 'clay.state.json'));
    expect(output).toContain(reason);
    expect(output).not.toContain('will be destroyed');
  });

  it('reads a state that starts with a byte order mark, which an editor may add', async () => {
    const output = await planWith(`\uFEFF{"version":${STATE_VERSION},"serial":0,"lineage":"lineage","resources":{}}`);

    expect(output).toContain('local_file.a will be created');
    expect(output).not.toContain('is not valid state');
  });

  it('refuses a state a newer Clay wrote', async () => {
    expect(await planWith('{"version":99,"serial":0,"lineage":"lineage","resources":{}}')).toContain('was written by a newer Clay, version 99');
  });
});
