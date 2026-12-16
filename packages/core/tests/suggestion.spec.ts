import { describe, expect, it } from 'vitest';

import { closestName, didYouMean } from '../src';

describe('closestName', () => {
  it.each([
    ['a letter changed', 'nane', 'name'],
    ['a letter left out', 'nme', 'name'],
    ['a letter added', 'naame', 'name'],
    ['two letters swapped', 'nmae', 'name'],
    ['two edits', 'nmea', 'name'],
    ['two letters swapped and one added, which takes three edits letter by letter', 'nmaex', 'name'],
  ])('finds a name %s', (_, given, meant) => {
    expect(closestName(given, ['other', meant])).toBe(meant);
  });

  it('finds none three edits away', () => {
    expect(closestName('nmeaa', ['name'])).toBeUndefined();
  });

  it('takes no name as close as the given one is long, so a short name is no typo of any other', () => {
    expect(closestName('a', ['b'])).toBeUndefined();
    expect(closestName('ab', ['cd'])).toBeUndefined();
    expect(closestName('id', ['ids'])).toBe('ids');
  });

  it('takes one edit at most in a name of three letters or fewer, where two make it another name', () => {
    expect(closestName('foo', ['on'])).toBeUndefined();
    expect(closestName('off', ['on'])).toBeUndefined();
    expect(closestName('ids', ['id'])).toBe('id');
    expect(closestName('nmea', ['name'])).toBe('name');
  });

  it('takes the closest, and the first written of two as close', () => {
    expect(closestName('names', ['nmaess', 'name'])).toBe('name');
    expect(closestName('nam', ['ram', 'nan'])).toBe('ram');
  });

  it('never takes the name itself', () => {
    expect(closestName('name', ['name'])).toBeUndefined();
  });
});

describe('didYouMean', () => {
  it('asks after the name as spelled', () => {
    expect(didYouMean('nmae', ['name'], (name) => `var.${name}`)).toBe('; did you mean "var.name"?');
  });

  it('adds nothing where no name is close', () => {
    expect(didYouMean('zzz', ['name'])).toBe('');
  });
});
