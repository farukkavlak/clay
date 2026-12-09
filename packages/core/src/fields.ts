/** A check for each field of a record, in the order they are asked; a field left out comes to its check as undefined. */
export type Fields = Readonly<Record<string, (value: unknown) => boolean>>;

/** The first field whose check refuses what `record` holds, so a refusal can name it. */
export function wrongField(record: Record<string, unknown>, fields: Fields): string | undefined {
  return Object.keys(fields).find((name) => !fields[name](record[name]));
}
