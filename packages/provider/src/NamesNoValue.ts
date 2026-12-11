/**
 * A reason that names settings and no value a provider was given, so Clay shows it where a sensitive value was sent, as it hides any
 * other. A provider throws the kit's, since a copy it brings itself is another class.
 */
export class NamesNoValue extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NamesNoValue';
  }
}
