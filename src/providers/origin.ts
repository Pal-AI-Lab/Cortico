/** Where a stored key may go: the origin it was saved for. The endpoint editor uses this in the browser. */

/** The scheme, host and port of an endpoint address; null when it does not parse. */
export function originOf(address: string): string | null {
  try { return new URL(address).origin; } catch { return null; }
}

/**
 * Whether moving an endpoint from address `from` to `to` would send what is stored for `from` to another
 * origin. An address that does not parse, or one under `.invalid` (RFC 2606: it never resolves, and a
 * module may use it as a mark), receives nothing.
 */
export function leavesOrigin(from: string, to: string): boolean {
  const target = originOf(to);
  return target !== null && !new URL(to).hostname.endsWith('.invalid') && target !== originOf(from);
}
