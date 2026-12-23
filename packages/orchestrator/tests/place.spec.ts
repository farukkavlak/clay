import { ExpectedError, ModuleAddress } from '@clay/core';
import { ConfigError, PlacedBug } from '@clay/parser';
import { describe, expect, it } from 'vitest';

import { about, withPlace } from '../src/place';

const POSITION = { file: 'main.clay', line: 4, column: 13 };
const BLOCK = 'resource "local_file" "a"';
const MODULE = ModuleAddress.root.child('m');

describe('withPlace', () => {
  it('makes a mistake in the configuration of an expected error', () => {
    const placed = withPlace(new ExpectedError('count is sensitive'), POSITION, BLOCK, MODULE);

    expect(placed).toBeInstanceOf(ConfigError);
    expect(placed).toMatchObject({ message: 'count is sensitive', position: POSITION, block: BLOCK, module: 'module.m' });
  });

  it('keeps any other error apart as a bug, with where it came up', () => {
    const bug = new TypeError('x is undefined');
    const placed = withPlace(bug, POSITION, BLOCK, MODULE);

    expect(placed).toBeInstanceOf(PlacedBug);
    expect(placed).toMatchObject({ message: 'x is undefined', bug, position: POSITION, block: BLOCK, module: 'module.m' });
  });

  it('leaves a bug the place nearest to it', () => {
    const placed = withPlace(new TypeError('x is undefined'), POSITION, BLOCK, MODULE);

    expect(withPlace(placed, { ...POSITION, line: 1 }, 'module "m"', ModuleAddress.root)).toBe(placed);
  });
});

describe('about', () => {
  it('names what an expected error is about, and leaves a bug as it is', () => {
    const bug = new TypeError('x is undefined');

    expect(about('local_file.a', new ExpectedError('cannot read'))).toMatchObject({ message: 'local_file.a: cannot read' });
    expect(about('local_file.a', bug)).toBe(bug);
  });
});
