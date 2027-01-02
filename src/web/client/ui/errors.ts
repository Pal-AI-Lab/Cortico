/** Reading a caught error. */

/** What an error says, for showing it. */
export function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Whether a request failed only because its page was left. */
export function isAbort(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === 'AbortError';
}
