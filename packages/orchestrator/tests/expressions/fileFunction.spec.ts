import { NotUtf8 } from '@clay/core';
import { types, UNKNOWN } from '@clay/provider';
import { CallNode, ConfigError } from '@clay/parser';
import { describe, expect, it } from 'vitest';

import { ConfigFiles, InMemoryFiles } from '../../src/config/ConfigFiles';
import { functionCalled } from '../../src/expressions/functions';
import { allSensitive, neverNull, Value, valueOf } from '../../src/values/Value';
import { isSensitive } from '../../src/values/sensitive';

const CALL: CallNode = {
  type: 'Call',
  name: 'file',
  args: [{ type: 'Null', position: { file: 'main.clay', line: 1, column: 8 } }],
  position: { file: 'main.clay', line: 1, column: 1 },
};

const text = (data: unknown) => valueOf(types.string, data);

const read = (value: Value, files: ConfigFiles = new InMemoryFiles({ 'certs/ca.pem': 'PEM' })) => functionCalled(CALL)([value], files);

/** Files whose every read throws `error`, as the disk does. */
const throwing = (error: unknown): ConfigFiles => ({
  read: () => {
    throw error;
  },
  list: () => [],
});

const errno = (code: string) => Object.assign(new Error(code), { code });

const refusal = (value: Value, files?: ConfigFiles): ConfigError => {
  try {
    read(value, files);
  } catch (error) {
    if (error instanceof ConfigError) return error;

    throw error;
  }

  throw new Error('Expected file to refuse the path');
};

describe('file', () => {
  it.each(['certs/ca.pem', './certs/ca.pem', 'certs/../certs/ca.pem'])('reads the text of the file at %s, from the root', (path) => {
    expect(read(text(path))).toEqual(text('PEM'));
  });

  it('reads a path not known yet as a text not known yet', () => {
    expect(read(text(UNKNOWN))).toEqual(neverNull(text(UNKNOWN)));
  });

  it('is sensitive where a path not known yet is', () => {
    expect(isSensitive(read(allSensitive(text(UNKNOWN))))).toBe(true);
  });

  it('refuses a path that holds a NUL character, which no file name can', () => {
    expect(refusal(text('a\u0000b')).message).toBe(String.raw`file cannot read "a\u0000b": a path holds no NUL character`);
  });

  it('is sensitive where the path is, and names no sensitive path', () => {
    expect(isSensitive(read(allSensitive(text('certs/ca.pem'))))).toBe(true);
    expect(isSensitive(read(text('certs/ca.pem')))).toBe(false);
    expect(refusal(allSensitive(text('secret.pem'))).message).toBe(
      'file cannot read a sensitive path: there is no such file. It reads files that come with the configuration; read one a resource makes from that resource'
    );
  });

  it.each([
    ['a missing file', new InMemoryFiles({}), 'file cannot read "a.pem": there is no such file. It reads files that come with the configuration'],
    ['a file that is not UTF-8', throwing(new NotUtf8('a.pem', 2)), 'file cannot read "a.pem": line 2 is not UTF-8 text'],
    ['a directory', throwing(errno('EISDIR')), 'file cannot read "a.pem": it is a directory'],
    ['a file it may not read', throwing(errno('EACCES')), 'file cannot read "a.pem" (EACCES)'],
  ])('refuses %s at its argument', (_title, files, message) => {
    const error = refusal(text('a.pem'), files);

    expect(error.message).toContain(message);
    expect(error.position).toMatchObject({ line: 1, column: 8 });
  });

  it('passes on what the files throw that is no failed read', () => {
    const odd = new TypeError('odd');

    expect(() => read(text('a.pem'), throwing(odd))).toThrow(odd);
  });

  it.each(['~', '~/a.pem'])('refuses %s, as a home directory differs from one machine to another', (path) => {
    expect(refusal(text(path)).message).toContain('~ is a home directory');
  });

  it.each([
    ['null', valueOf(types.string, null), 'file takes a string, not null'],
    ['a list', valueOf(types.list(types.string), ['a']), 'file takes a string, not a list'],
  ])('refuses %s', (_title, value, message) => {
    expect(refusal(value).message).toContain(message);
  });
});
