import { describe, expect, it } from 'vitest';

import { pointedTo } from '../src';

const FROM = new URL('https://example.com/a/b?own=1');

describe('where a redirect points, as a message shows it', () => {
  it.each([
    ['a path, at the server that answered', '/c', 'https://example.com/c'],
    ['a relative path, beside the one asked for', 'c', 'https://example.com/a/c'],
    ['another server', 'http://other.example:8080/c', 'http://other.example:8080/c'],
    ['a query, which may hold a signature', 'https://other.example/c?sig=s3cr3t', 'https://other.example/c?…'],
    ['a fragment, which may hold a token', '/c#token=s3cr3t', 'https://example.com/c'],
    ['credentials', 'https://me:s3cr3t@other.example/c', 'https://other.example/c'],
  ])('is %s', (_title, location, shown) => {
    expect(pointedTo(FROM, location)).toBe(shown);
  });

  it.each([
    ['no location', undefined],
    ['an empty one', ''],
    ['one that is no URL', 'http://['],
    ['one that is no web address', 'mailto:s3cr3t@example.com'],
  ])('is nothing for %s', (_title, location) => {
    expect(pointedTo(FROM, location)).toBeUndefined();
  });
});
