export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body as T;
}
export function post<T>(path: string, body: unknown = {}): Promise<T> {
  return api<T>(path, { method: "POST", body: JSON.stringify(body) });
}
export function readStorage<T>(key: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(`codices:${key}`);
    return stored === null ? fallback : JSON.parse(stored) as T;
  } catch {
    return fallback;
  }
}
export function writeStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(`codices:${key}`, JSON.stringify(value));
  } catch { /* Private mode. */ }
}
