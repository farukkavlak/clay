import { MAYBE, SOMEWHERE } from '@clay/core';
import { ExactNumber, Refusal } from '@clay/provider';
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

  it('is shown where the provider says it quotes no value', async () => {
    const error = new Refusal('"password" is set and "username" is not');

    await expect(hidingReason('provider "x"', [SECRET], failing(error))).rejects.toThrow(new Refusal('"password" is set and "username" is not'));
  });

  it('is shown where the settings it quotes the values of are not sensitive', async () => {
    const sent: Sent = { sensitive: [['password']], values: [{ password: 's3cret', retry_max: 99 }] };

    await expect(hidingReason('provider "x"', [sent], failing(new Refusal('"retry_max" is 99', { quotes: ['retry_max'] })))).rejects.toThrow(
      new Refusal('"retry_max" is 99', { quotes: ['retry_max'] })
    );
  });

  it('is hidden where a setting it quotes the value of is sent sensitive', async () => {
    const sent: Sent = { sensitive: [['url']], values: [{ url: 'https://a"b' }] };

    await expect(hidingReason('provider "x"', [sent], failing(new Refusal(String.raw`"url" is "https://a\"b"`, { quotes: ['url'] })))).rejects.toThrow(HIDDEN);
  });

  it('is shown where a setting it quotes is marked sensitive and not set', async () => {
    const sent: Sent = { sensitive: [['url'], ['password']], values: [{ url: null, password: 's3cret' }] };

    await expect(hidingReason('provider "x"', [sent], failing(new Refusal('"url" is not set', { quotes: ['url'] })))).rejects.toThrow(
      new Refusal('"url" is not set', { quotes: ['url'] })
    );
  });

  it.each([
    [
      'cannot be read',
      {
        get: () => {
          throw new Error('s3cret');
        },
      },
    ],
    ['are no list of names', { value: 'url' }],
  ])('is hidden where the settings it quotes %s', async (_title, quotes) => {
    const odd = new Refusal('"retry_max" is 99');
    Object.defineProperty(odd, 'quotes', quotes);

    await expect(hidingReason('provider "x"', [SECRET], failing(odd))).rejects.toThrow(HIDDEN);
  });

  it('is read once, and shown as it was checked', async () => {
    let reads = 0;
    const changing = new Refusal('');
    Object.defineProperty(changing, 'message', { get: () => (++reads === 1 ? '"password" is set' : 'password s3cret') });

    await expect(hidingReason('provider "x"', [SECRET], failing(changing))).rejects.toThrow(new Refusal('"password" is set'));
  });

  it('is said not to be readable where reading it throws, and nothing it throws is shown', async () => {
    const throwing = new Refusal('');
    Object.defineProperty(throwing, 'message', {
      get: () => {
        throw new Error('s3cret');
      },
    });

    await expect(hidingReason('provider "x"', [SECRET], failing(throwing))).rejects.toThrow(new Refusal('an error that cannot be read'));
  });

  it.each([
    ['a sensitive text', SECRET, 'password s3cret is wrong'],
    ['a number', { sensitive: [['pin']], values: [{ pin: ExactNumber.parse('4821') }] }, 'pin 4821 is wrong'],
    ['a key of a sensitive map', { sensitive: [['tokens']], values: [{ tokens: { 'team-a': 'x' } }] }, 'tokens has team-a'],
    ['a sensitive item of a list', { sensitive: [['keys', 0]], values: [{ keys: ['k1', 'k2'] }] }, 'keys hold k1'],
    ['a sensitive part of a map in a list', { sensitive: [['users', 1, 'pin']], values: [{ users: [{ pin: 'p1' }, { pin: 'p2' }] }] }, 'user with p2'],
    ['a key of a map that may be sensitive', { sensitive: [['data', 'pins', MAYBE]], values: [{ data: { pins: { p1: 'x' } } }] }, 'pin p1 is wrong'],
    ['a part sensitive where the marks cannot say', { sensitive: [['data', SOMEWHERE]], values: [{ data: { pin: 'p1' } }] }, 'pin p1 is wrong'],
    ['a text where the marks have parts', { sensitive: [['data', 'pin']], values: [{ data: 'p1' }] }, 'data p1 is wrong'],
    ['a boolean', { sensitive: [['flag']], values: [{ flag: false }] }, 'flag is false'],
    ['a value in a later set of values', { sensitive: [['password']], values: [{}, { password: 's3cret' }] }, 'password s3cret is wrong'],
  ])('is hidden where the provider says it quotes no value, and it holds %s sent', async (_title, sent: Sent, message) => {
    await expect(hidingReason('provider "x"', [sent], failing(new Refusal(message)))).rejects.toThrow(HIDDEN);
  });

  it.each([
    ['a key beside a sensitive part', 'POST https://api/guides answered 422'],
    ['a value beside a sensitive part', 'POST https://api/things/5 answered 422'],
    ['the key of a sensitive part', 'POST https://api/password answered 422'],
  ])('is shown where it holds %s', async (_title, message) => {
    const sent: Sent = { sensitive: [['data', 'password']], values: [{ data: { id: ExactNumber.parse('5'), password: 's3cret' } }] };

    await expect(hidingReason('provider "x"', [sent], failing(new Refusal(message)))).rejects.toThrow(new Refusal(message));
  });

  it('is hidden where it quotes a sensitive value of a later part sent', async () => {
    const plain: Sent = { sensitive: [], values: [{}] };

    await expect(hidingReason('provider "x"', [plain, SECRET], failing(new Refusal('password s3cret is wrong')))).rejects.toThrow(HIDDEN);
  });

  it.each([
    [
      'cannot be read',
      {
        get: () => {
          throw new Error('s3cret');
        },
      },
    ],
    ['are no list of names', { value: 'url' }],
  ])('is hidden where the settings of the provider block it quotes %s', async (_title, quotesConfig) => {
    const odd = new Refusal('"retry_max" is 99');
    Object.defineProperty(odd, 'quotesConfig', quotesConfig);

    await expect(hidingReason('provider "x"', [SECRET], failing(odd))).rejects.toThrow(HIDDEN);
  });

  it('is shown with the settings it quotes, so a check of the other list can read them', async () => {
    const error = new Refusal('"path" is "/a" at https://api', { quotes: ['path'], quotesConfig: ['url'] });

    await expect(hidingReason('provider "x"', [SECRET], failing(error))).rejects.toThrow(new Refusal('"path" is "/a" at https://api', { quotes: ['path'], quotesConfig: ['url'] }));
  });

  describe('of the provider block, checked by the settings of the block it quotes', () => {
    const BLOCK: Sent = { sensitive: [['url']], values: [{ url: 'https://tenant.example' }] };
    const hiding = (error: Error) => hidingReason('rest_object', [BLOCK], failing(error), 'to create', 'quotesConfig');
    const HIDDEN_CREATE = 'rest_object failed to create; a value given to it is sensitive, so the reason is not shown';

    it('is shown where it quotes no sensitive setting of the block, whatever it quotes of the call', async () => {
      const error = new Refusal('"path" is "/url"', { quotes: ['url', 'path'] });

      await expect(hiding(error)).rejects.toThrow(new Refusal('"path" is "/url"', { quotes: ['url', 'path'] }));
    });

    it('is hidden where it quotes a sensitive setting of the block', async () => {
      await expect(hiding(new Refusal('POST /things answered 404', { quotesConfig: ['url'] }))).rejects.toThrow(HIDDEN_CREATE);
    });

    it('is hidden where it holds a sensitive value of the block', async () => {
      await expect(hiding(new Refusal('POST https://tenant.example/things answered 404'))).rejects.toThrow(HIDDEN_CREATE);
    });
  });

  describe('with a shorter one', () => {
    const URL_SENT: Sent = { sensitive: [['password']], values: [{ url: '/a', password: 's3cret' }] };
    const SHORT = new Refusal('POST /a answered 422', { quotes: ['url'] });
    const full = (message = 'POST /a answered 422: taken', quotes = ['url', 'password']) => new Refusal(message, { quotes, shorter: SHORT });

    it('is shown whole where nothing it quotes is sensitive, with the shorter for the next check', async () => {
      const error = full(undefined, ['url']);

      await expect(hidingReason('provider "x"', [URL_SENT], failing(error))).rejects.toThrow(
        new Refusal('POST /a answered 422: taken', { quotes: ['url'], shorter: new Refusal('POST /a answered 422', { quotes: ['url'] }) })
      );
    });

    it.each([
      ['quotes a sensitive setting', full()],
      ['holds a sensitive value', full('POST /a answered 422: s3cret', ['url'])],
    ])('gives way to the shorter where it %s', async (_title, error) => {
      await expect(hidingReason('provider "x"', [URL_SENT], failing(error))).rejects.toThrow(new Refusal('POST /a answered 422', { quotes: ['url'] }));
    });

    it.each([
      ['quotes a sensitive setting', new Refusal('password is set', { quotes: ['password'] })],
      ['holds a sensitive value', new Refusal('s3cret is wrong')],
      ['is no Refusal', new Error('password is set') as Refusal],
      ['may not be shown, though it has one of its own that may', new Refusal('s3cret is wrong', { shorter: SHORT })],
    ])('is hidden where the shorter %s', async (_title, shorter) => {
      await expect(hidingReason('provider "x"', [URL_SENT], failing(new Refusal('s3cret', { shorter })))).rejects.toThrow(HIDDEN);
    });

    it('is hidden where the shorter cannot be read', async () => {
      const odd = full();
      Object.defineProperty(odd, 'shorter', {
        get: () => {
          throw new Error('s3cret');
        },
      });

      await expect(hidingReason('provider "x"', [URL_SENT], failing(odd))).rejects.toThrow(HIDDEN);
    });
  });

  it('is shown where an empty sensitive value is sent, which every reason holds', async () => {
    const error = new Refusal('"password" is empty');

    await expect(hidingReason('provider "x"', [{ sensitive: [['password']], values: [{ password: '' }] }], failing(error))).rejects.toThrow(new Refusal('"password" is empty'));
  });
});
