const WEB = new Set(['http:', 'https:']);

/** Where a redirect's `location` points, or undefined where that is no web address. */
export function redirectTarget(from: URL, location: string | undefined): URL | undefined {
  if (location === undefined || location === '' || !URL.canParse(location, from.href)) return undefined;

  const target = new URL(location, from);
  return WEB.has(target.protocol) ? target : undefined;
}

/** An address a server chose, as a message shows it: it may hold a signature or a token, so only the origin and the path. */
export const shownAddress = ({ origin, pathname, search }: URL) => `${origin}${pathname}${search === '' ? '' : '?…'}`;
