/**
 * An address as it may be written to the log: without the values of the query (searches hold names and phone numbers,
 * some links hold tokens) and without long parts of the path (tokens of invitations, password resets and quotes).
 */
export function safeUrl(url: string): string {
  const [path, query] = url.split('?', 2);
  const safe = path.replace(/[^/]{16,}/g, (part) => (/^[a-z]+(-[a-z]+)*$/.test(part) || /\.(js|css|woff2|svg|png|webmanifest)$/.test(part) ? part : '…'));
  if (!query) return safe;
  return `${safe}?${query.split('&').map((p) => `${p.split('=')[0].slice(0, 30)}=…`).join('&')}`;
}
