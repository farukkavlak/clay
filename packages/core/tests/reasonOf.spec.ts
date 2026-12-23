import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';

import { heldReasons, reasonOf } from '../src';

const unreadable = Object.defineProperty(new Error('x'), 'message', {
  get() {
    throw new Error('y');
  },
});

const unshown = {
  [inspect.custom]() {
    throw new Error('y');
  },
};

const silent = (error: Error) => Object.assign(error, { message: '' });

const revoked = () => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
};

const UNREADABLE = 'an error that cannot be read';

describe('reasonOf', () => {
  it.each([
    ['an error', new Error('refused'), 'refused'],
    ['an error with no message', silent(new RangeError('x')), 'RangeError'],
    ['an error with a message that is no text', Object.assign(new Error('x'), { message: 5 }), 'Error'],
    ['an error whose message cannot be read', unreadable, UNREADABLE],
    ['text', 'refused', 'refused'],
    ['another value', { code: 5 }, '{ code: 5 }'],
    ['a value that cannot be shown', unshown, UNREADABLE],
    ['a revoked proxy', revoked(), UNREADABLE],
    ['an aggregate error', new AggregateError([new Error('a'), 'b'], 'all failed'), 'all failed: a; b'],
    ['an aggregate error with no message', silent(new AggregateError([new Error('a'), new Error('b')], 'x')), 'a; b'],
    ['an aggregate error that holds one which cannot be read', new AggregateError([unreadable, new Error('b')], 'all failed'), `all failed: ${UNREADABLE}; b`],
    ['an aggregate error in another', new AggregateError([new AggregateError([new Error('a')], 'eu failed')], 'all failed'), 'all failed: eu failed'],
    ['an aggregate error that holds nothing', silent(new AggregateError([], 'x')), 'AggregateError'],
  ])('says what %s says', (_title, thrown, said) => {
    expect(reasonOf(thrown)).toBe(said);
  });
});

describe('heldReasons', () => {
  it.each([
    ['an error', new Error('refused')],
    ['an aggregate error that holds nothing', new AggregateError([], 'x')],
    ['an aggregate error whose errors are no list', Object.assign(new AggregateError([], 'x'), { errors: 'ab' })],
    ['a revoked proxy', revoked()],
  ])('is undefined for %s', (_title, thrown) => {
    expect(heldReasons(thrown)).toBeUndefined();
  });

  it('reads a message once, so what is checked of it is what it says', () => {
    let reads = 0;
    const error = Object.defineProperty(new Error('x'), 'message', { get: () => `read ${(reads += 1)}` });

    expect(reasonOf(error)).toBe('read 1');
  });
});
