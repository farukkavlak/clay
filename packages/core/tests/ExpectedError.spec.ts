import { NestingError, NoAnswer, NumberError } from '@clay/provider';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import { AddressError } from '../src/readAddress';
import { askOutside, askOutsideNow, ExpectedError, isExpected, OutsideError } from '../src/ExpectedError';

function thrownBy(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('nothing was thrown');
}

describe('isExpected', () => {
  it.each([
    ['a refusal of Clay', new ExpectedError('no such workspace')],
    ['a class made from it', new AddressError('Invalid address')],
    ['what outside code threw, whatever its class', new OutsideError(new TypeError('x is undefined'))],
    ['a store that gave no answer', new NoAnswer('no answer', undefined)],
    ['a number out of reach', new NumberError('1.5 is not a whole number', 'is not a whole number')],
    ['a text nested too deep', new NestingError(5)],
    ['a call the system refused', thrownBy(() => fs.readFileSync('/no/such/file'))],
  ])('takes %s', (_, error) => {
    expect(isExpected(error)).toBe(true);
  });

  it.each([
    ['a plain error', new Error('the root module has no call, which is a bug')],
    ['an error of the language', new TypeError('x is undefined')],
    ["a call of Node's given a wrong value, which has a code too", thrownBy(() => fs.readFileSync({} as string))],
    ['a value that is no error', 'refused'],
  ])('does not take %s', (_, error) => {
    expect(isExpected(error)).toBe(false);
  });
});

describe('a call of code from outside Clay', () => {
  const bug = new TypeError('x is undefined');
  const fail = () => {
    throw bug;
  };

  it('throws what that code threw, marked as from outside', async () => {
    const outside = { name: 'Error', message: 'x is undefined', thrown: bug, cause: bug };

    expect(thrownBy(() => askOutsideNow(fail))).toMatchObject(outside);
    await expect(askOutside(fail)).rejects.toMatchObject(outside);
    await expect(askOutside(async () => fail())).rejects.toBeInstanceOf(OutsideError);
  });
});
