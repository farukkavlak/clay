import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../tests/answeringServer';
import { NoReply, Retry, trusted, tryAgain } from '../src';

const RETRY: Retry = { max: 2, waitMin: 1, waitMax: 30, timeout: 5 };
const POST = { method: 'POST', headers: {}, body: '{}' };

describe('a request tried again', () => {
  let server: AnsweringServer;
  let waits: number[];

  const trying = (repeatable: boolean) => ({
    retry: RETRY,
    repeatable,
    tls: { ca: trusted(), untrusted: '' },
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  });
  const send = (repeatable: boolean) => tryAgain(new URL(`${server.url}/a`), POST, trying(repeatable));

  beforeEach(async () => {
    server = await AnsweringServer.start();
    waits = [];
  });

  afterEach(async () => {
    await server.stop();
  });

  it('is tried again after a 5xx where it is repeatable, until it is answered', async () => {
    server.answers('/a', { status: 503, afterwards: () => server.answers('/a', { status: 201 }) });

    const { reply, tries } = await send(true);

    expect(reply).toMatchObject({ status: 201 });
    expect(tries).toBe(2);
    expect(waits).toEqual([1000]);
  });

  it.each([
    ['a 5xx', { status: 503 }],
    ['no answer', { cut: true }],
  ])('is not tried again after %s where it is not repeatable, since the server may have taken it', async (_title, answer) => {
    server.answers('/a', answer);

    const { tries } = await send(false);

    expect(tries).toBe(1);
    expect(server.asked).toHaveLength(1);
  });

  it('is tried again after a 429 where it is not repeatable, since the server says it took nothing', async () => {
    server.answers('/a', { status: 429 });

    const { reply, tries } = await send(false);

    expect(reply).toMatchObject({ status: 429 });
    expect(tries).toBe(3);
    expect(waits).toEqual([1000, 2000]);
  });

  it('gives the last try with no answer where it is repeatable', async () => {
    server.answers('/a', { cut: true });

    const { reply, tries } = await send(true);

    expect(reply).toBeInstanceOf(NoReply);
    expect(tries).toBe(3);
  });
});
