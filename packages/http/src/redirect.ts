const WEB = new Set(['http:', 'https:']);

/** Where a redirect's `location` points, or undefined where that is no web address. It may hold a signature or a token, so only the origin and the path are shown. */
export function pointedTo(from: URL, location: string | undefined): string | undefined {
  if (location === undefined || location === '' || !URL.canParse(location, from.href)) return undefined;

  const { protocol, origin, pathname, search } = new URL(location, from);
  return WEB.has(protocol) ? `${origin}${pathname}${search === '' ? '' : '?…'}` : undefined;
}
