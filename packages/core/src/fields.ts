import { isRecord } from '@clay/provider';

/** A check for each field of a record, in the order they are asked; a field left out comes to its check as undefined. */
export type Fields = Readonly<Record<string, (value: unknown, record: Record<string, unknown>) => boolean>>;

/** The check for a field that may be left out. */
export const optional =
  (check: (value: unknown) => boolean) =>
  (value: unknown): boolean =>
    value === undefined || check(value);

/** The first field whose check refuses what `record` holds, so a refusal can name it. */
function wrongField(record: Record<string, unknown>, fields: Fields): string | undefined {
  return Object.keys(fields).find((name) => !fields[name](record[name], record));
}

/** Names the first field that is wrong, so whoever edited the file by hand knows where to look. */
export function checkFields<T>(value: unknown, fields: Fields, of: string, say: (problem: string) => never): asserts value is T {
  if (!isRecord(value)) say(`${of} is not a record`);

  const wrong = wrongField(value, fields);
  if (wrong !== undefined) say(`the field ${wrong} of ${of} is not what Clay writes`);
}
