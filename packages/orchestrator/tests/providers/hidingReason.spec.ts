import { ExactNumber, NamesNoValue } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { hidingReason, Sent } from '../../src/providers/providerResult';

const HIDDEN = 'provider "x" failed on its configuration; a value given to it is sensitive, so the reason is not shown';

const SECRET: Sent = { sensitive: [['password']], values: [{ username: 'me', password: 's3cret' }] };

const failing = (error: Error) => async () => {
  throw error;
};

describe('a reason a provider gives', () => {
  it('is shown where no sensitive value is sent', async () => {
    const error = new Error('password is s3cret');

    await expect(hidingReason('provider "x"', [{ sensitive: [], values: [{ password: 's3cret' }] }], failing(error))).rejects.toBe(error);
  });

  it('is hidden where a sensitive value is sent', async () => {
    await expect(hidingReason('provider "x"', [SECRET], failing(new Error('"password" is set')))).rejects.toThrow(HIDDEN);
  });

  it('is shown where the provider says it names no value', async () => {
    const error = new NamesNoValue('"password" is set and "username" is not');

    await expect(hidingReason('provider "x"', [SECRET], failing(error))).rejects.toThrow(new NamesNoValue('"password" is set and "username" is not'));
  });

  it('is read once, and shown as it was checked', async () => {
    let reads = 0;
    const changing = new NamesNoValue('');
    Object.defineProperty(changing, 'message', { get: () => (++reads === 1 ? '"password" is set' : 'password s3cret') });

    await expect(hidingReason('provider "x"', [SECRET], failing(changing))).rejects.toThrow(new NamesNoValue('"password" is set'));
  });

  it('is said not to be readable where reading it throws, and nothing it throws is shown', async () => {
    const throwing = new NamesNoValue('');
    Object.defineProperty(throwing, 'message', {
      get: () => {
        throw new Error('s3cret');
      },
    });

    await expect(hidingReason('provider "x"', [SECRET], failing(throwing))).rejects.toThrow(new NamesNoValue('an error that cannot be read'));
  });

  it.each([
    ['a sensitive text', SECRET, 'password s3cret is wrong'],
    ['a number', { sensitive: [['pin']], values: [{ pin: ExactNumber.parse('4821') }] }, 'pin 4821 is wrong'],
    ['a key of a sensitive map', { sensitive: [['tokens']], values: [{ tokens: { 'team-a': 'x' } }] }, 'tokens has team-a'],
    ['an item of a sensitive list', { sensitive: [['keys', 0]], values: [{ keys: ['k1', 'k2'] }] }, 'keys hold k2'],
    ['a boolean', { sensitive: [['flag']], values: [{ flag: false }] }, 'flag is false'],
    ['a value in a later set of values', { sensitive: [['password']], values: [{}, { password: 's3cret' }] }, 'password s3cret is wrong'],
  ])('is hidden where the provider says it names no value, and it quotes %s sent', async (_title, sent: Sent, message) => {
    await expect(hidingReason('provider "x"', [sent], failing(new NamesNoValue(message)))).rejects.toThrow(HIDDEN);
  });

  it('is hidden where it quotes a sensitive value of a later part sent', async () => {
    const plain: Sent = { sensitive: [], values: [{}] };

    await expect(hidingReason('provider "x"', [plain, SECRET], failing(new NamesNoValue('password s3cret is wrong')))).rejects.toThrow(HIDDEN);
  });

  it('is shown where an empty sensitive value is sent, which every reason holds', async () => {
    const error = new NamesNoValue('"password" is empty');

    await expect(hidingReason('provider "x"', [{ sensitive: [['password']], values: [{ password: '' }] }], failing(error))).rejects.toThrow(
      new NamesNoValue('"password" is empty')
    );
  });
});
