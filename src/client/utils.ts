export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
export function shortPath(path: string, home?: string): string {
  return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}
export function ago(timestamp: number): string {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - timestamp));
  return seconds < 60
    ? "now"
    : seconds < 3600
    ? `${Math.floor(seconds / 60)}m`
    : seconds < 86400
    ? `${Math.floor(seconds / 3600)}h`
    : `${Math.floor(seconds / 86400)}d`;
}
