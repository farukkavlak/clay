export interface RefusalOptions extends ErrorOptions {
  /** The settings whose values, or a part of one, the message shows, by name; none where it names settings alone. */
  readonly quotes?: readonly string[];
  /** The same for the settings of the provider's own block, which a call on a resource or a data source may show too. */
  readonly quotesConfig?: readonly string[];
  /** Says less and quotes less, as without what a server answered: Clay shows it where it may not show the whole. One of its own is not read. */
  readonly shorter?: Refusal;
}

/**
 * A reason that shows no value a provider was given but those of the settings in `quotes` and `quotesConfig`. Clay shows it where none of
 * those was sent sensitive and it holds no sensitive value sent, and hides any other reason where a sensitive value was sent. A provider
 * throws the kit's, since a copy it brings is another class.
 */
export class Refusal extends Error {
  readonly quotes: readonly string[];
  readonly quotesConfig: readonly string[];
  readonly shorter?: Refusal;

  constructor(message: string, { quotes = [], quotesConfig = [], shorter, ...options }: RefusalOptions = {}) {
    super(message, options);
    this.name = 'Refusal';
    this.quotes = quotes;
    this.quotesConfig = quotesConfig;
    this.shorter = shorter;
  }
}
