import { InvalidArgumentError } from 'commander';

/** An empty name, as an unset shell variable gives, is refused: read as no file, it would run something else than was asked. */
export function fileName(what: string): (value: string) => string {
  return (value) => {
    if (value === '') throw new InvalidArgumentError(`${what} is a file name, not empty`);

    return value;
  };
}
