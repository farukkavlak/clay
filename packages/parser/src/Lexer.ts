import { ConfigError } from './ConfigError';
import { advanced, Position } from './Position';
import { Token, TokenType } from './tokens';

interface TokenSpec {
  type: TokenType;
  regex: RegExp;
}

/** A `{` inside an interpolation opens a map mode, so the map's `}` does not close the interpolation. */
type Mode = { kind: 'string' | 'interpolation' | 'map'; opened: Position } | Heredoc;

interface Heredoc {
  kind: 'heredoc';
  opened: Position;
  name: string;
}

/** Every regex that reads the input is sticky, matching only where it is told to, so what is left of the input is never copied to match it. */
export class Lexer {
  private cursor: number = 0;
  private line: number = 1;
  private column: number = 1;
  private modes: Mode[] = [];
  private readonly input: string;

  // A block comment ends at its first `*/`, as HCL's does, so one inside another closes both.
  private readonly skip = /\s+|#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\//y;

  // `\"` and `$${` stay raw text; the parser decodes them. A line break ends the text, so a quoted string must close on its line.
  private readonly literalPiece = /[^"\\$\n]+|\\[^\n]|\$\$\{|\$(?!\{)/y;

  private readonly heredocPiece = /[^\n$]+|\$\$\{|\$(?!\{)/y;

  private readonly blank = /[ \t]*/y;

  private readonly blankToLineEnd = /[ \t]*(?=\n|$)/y;

  private readonly heredoc = /<<(-?)([A-Z_a-z][\w-]*)\n/y;

  // Boolean and Null sit before Identifier, or true, false and null would lex as identifiers.
  private readonly specs: TokenSpec[] = [
    { type: TokenType.Boolean, regex: /(true|false)(?![\w-])/y },
    { type: TokenType.Null, regex: /null(?![\w-])/y },
    { type: TokenType.Identifier, regex: /[A-Z_a-z][\w-]*/y },
    { type: TokenType.OQuote, regex: /"/y },
    // Looser than a number, so the parser refuses `1.` and `1e` whole; the dots of `1...` are an ellipsis.
    { type: TokenType.Number, regex: /\d+(?:\.(?!\.\.)\d*)?(?:[Ee][+-]?\d*)?/y },
    // Its own token, so a number never swallows the minus of a subtraction.
    { type: TokenType.Minus, regex: /-/y },
    { type: TokenType.LBrace, regex: /{/y },
    { type: TokenType.RBrace, regex: /}/y },
    { type: TokenType.Ellipsis, regex: /\.\.\./y },
    { type: TokenType.Dot, regex: /\./y },
    { type: TokenType.LBracket, regex: /\[/y },
    { type: TokenType.RBracket, regex: /]/y },
    { type: TokenType.LParen, regex: /\(/y },
    { type: TokenType.RParen, regex: /\)/y },
    { type: TokenType.Comma, regex: /,/y },
    { type: TokenType.Colon, regex: /:/y },
    { type: TokenType.Equal, regex: /==/y },
    { type: TokenType.NotEqual, regex: /!=/y },
    { type: TokenType.FatArrow, regex: /=>/y },
    { type: TokenType.Assign, regex: /=/y },
    { type: TokenType.And, regex: /&&/y },
    { type: TokenType.Or, regex: /\|\|/y },
    { type: TokenType.Bang, regex: /!/y },
    { type: TokenType.Question, regex: /\?/y },
    { type: TokenType.Plus, regex: /\+/y },
    { type: TokenType.Star, regex: /\*/y },
    { type: TokenType.Slash, regex: /\//y },
    { type: TokenType.Percent, regex: /%/y },
    { type: TokenType.LessEqual, regex: /<=/y },
    { type: TokenType.Less, regex: /</y },
    { type: TokenType.GreaterEqual, regex: />=/y },
    { type: TokenType.Greater, regex: />/y },
  ];

  // Git may check out CRLF line endings, which must not change a heredoc's value.
  constructor(
    input: string,
    private readonly file: string
  ) {
    this.input = input.replaceAll('\r\n', '\n');
  }

  tokenize(): Token[] {
    const tokens: Token[] = [];
    this.cursor = 0;
    this.line = 1;
    this.column = 1;
    this.modes = [];

    while (this.cursor < this.input.length) {
      const token = this.nextInMode(this.mode());
      if (token) tokens.push(token);
    }

    this.checkClosed();
    tokens.push({ type: TokenType.EOF, value: '', position: this.here() });
    return tokens;
  }

  private nextInMode(mode: Mode | undefined): Token | undefined {
    if (mode?.kind === 'string') return this.stringToken(mode);
    if (mode?.kind === 'heredoc') return this.heredocToken(mode);

    return this.codeToken();
  }

  private codeToken(): Token | undefined {
    const skipped = this.matchHere(this.skip);
    if (skipped !== undefined) {
      // A line comment would swallow the closing `}` and quote, so the error would point at the wrong place.
      if (this.mode() && !/^\s/.test(skipped)) throw new ConfigError("A comment cannot sit inside '${'", this.here());

      this.advance(skipped);
      return undefined;
    }

    if (this.input.startsWith('/*', this.cursor)) throw new ConfigError(this.mode() ? "A comment cannot sit inside '${'" : "This comment is never closed with '*/'", this.here());

    if (this.input.startsWith('<<', this.cursor)) return this.openHeredoc();

    const token = this.nextToken();
    if (!token) throw new ConfigError(`Unexpected character: "${this.input[this.cursor]}"`, this.here());

    return this.switchMode(token);
  }

  private switchMode(token: Token): Token {
    const inside = this.mode();

    if (token.type === TokenType.OQuote) this.modes.push({ kind: 'string', opened: token.position });
    if (inside && token.type === TokenType.LBrace) this.modes.push({ kind: 'map', opened: token.position });

    if (inside && token.type === TokenType.RBrace) {
      this.modes.pop();
      if (inside.kind === 'interpolation') return { ...token, type: TokenType.TemplateEnd };
    }

    return token;
  }

  private stringToken(mode: Mode): Token {
    const position = this.here();

    if (this.input.startsWith('"', this.cursor)) {
      this.advance('"');
      this.modes.pop();
      return { type: TokenType.CQuote, value: '"', position };
    }

    if (this.input.startsWith('${', this.cursor)) return this.openInterpolation(position);

    // No match at a line break, a backslash before one, or the end of the input.
    const text = this.piecesHere(this.literalPiece);
    if (text === '') throw this.neverClosed(mode);

    this.advance(text);
    return { type: TokenType.QuotedLit, value: text, position };
  }

  private openInterpolation(position: Position): Token {
    this.advance('${');
    this.modes.push({ kind: 'interpolation', opened: position });
    return { type: TokenType.TemplateInterp, value: '${', position };
  }

  private openHeredoc(): Token {
    const position = this.here();
    this.heredoc.lastIndex = this.cursor;
    const match = this.heredoc.exec(this.input);
    if (!match) throw new ConfigError('A heredoc opens with <<NAME or <<-NAME at the end of a line', position);

    const [opener, flush, name] = match;
    this.advance(opener);
    this.modes.push({ kind: 'heredoc', opened: position, name });
    return { type: TokenType.OHeredoc, value: `<<${flush}${name}`, position };
  }

  private heredocToken(mode: Heredoc): Token {
    const position = this.here();

    const closing = this.input[this.cursor - 1] === '\n' ? this.closingHere(mode.name) : undefined;
    if (closing !== undefined) {
      this.advance(closing);
      this.modes.pop();
      return { type: TokenType.CHeredoc, value: closing, position };
    }

    if (this.input.startsWith('${', this.cursor)) return this.openInterpolation(position);

    // One line at a time, so each line can be checked for the closing name.
    // Never empty: the cursor is not at the end, and a `${` was handled above.
    const pieces = this.piecesHere(this.heredocPiece);
    const text = this.input[this.cursor + pieces.length] === '\n' ? `${pieces}\n` : pieces;
    this.advance(text);
    return { type: TokenType.StringLit, value: text, position };
  }

  /** The closing name with its indent, if the line here holds nothing else. The name may be too long to make a regex of. */
  private closingHere(name: string): string | undefined {
    const indent = this.matchHere(this.blank) as string;
    const start = this.cursor + indent.length;
    if (!this.input.startsWith(name, start)) return undefined;

    const isWhole = this.matchAt(this.blankToLineEnd, start + name.length) !== undefined;
    return isWhole ? indent + name : undefined;
  }

  private checkClosed(): void {
    const innermost = this.mode();
    if (innermost) throw this.neverClosed(innermost);
  }

  /** A missing `}` makes the closing quote open a new string, so the error names the first open `${`. */
  private neverClosed(innermost: Mode): ConfigError {
    const interpolation = this.modes.find((mode) => mode.kind === 'interpolation');
    if (interpolation) {
      const message = innermost.kind === 'string' ? "This '${' is never closed with '}', or a string inside it is not closed on its line" : "This '${' is never closed with '}'";
      return new ConfigError(message, interpolation.opened);
    }

    if (innermost.kind === 'heredoc') return new ConfigError(`This heredoc is never closed with a line holding only ${innermost.name}`, innermost.opened);

    return new ConfigError(String.raw`This string is never closed on its line; write \n for a line break inside it, or use a heredoc`, innermost.opened);
  }

  private mode(): Mode | undefined {
    return this.modes.at(-1);
  }

  private nextToken(): Token | undefined {
    for (const spec of this.specs) {
      const text = this.matchHere(spec.regex);
      if (text === undefined) continue;

      const token = { type: spec.type, value: text, position: this.here() };

      this.advance(text);
      return token;
    }

    return undefined;
  }

  private matchHere(regex: RegExp): string | undefined {
    return this.matchAt(regex, this.cursor);
  }

  private matchAt(regex: RegExp, index: number): string | undefined {
    regex.lastIndex = index;
    return regex.exec(this.input)?.[0];
  }

  /** All the pieces that follow one another here. One regex repeating them would run out of stack on a long text. */
  private piecesHere(piece: RegExp): string {
    let end = this.cursor;
    piece.lastIndex = end;
    while (piece.test(this.input)) end = piece.lastIndex;

    return this.input.slice(this.cursor, end);
  }

  private here(): Position {
    return { file: this.file, line: this.line, column: this.column };
  }

  private advance(text: string) {
    ({ line: this.line, column: this.column } = advanced(this.here(), text));
    this.cursor += text.length;
  }
}
