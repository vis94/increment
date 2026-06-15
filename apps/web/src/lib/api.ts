// Server-side API access (server components / route handlers). The browser never uses this —
// client components call the same-origin /api/* rewrite instead (see next.config.mjs).
const API_URL = process.env.API_URL ?? 'http://localhost:3000';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function apiGet<T>(path: string): Promise<T> {
  // no-store: availability and listings must be live, never build-time/ISR-stale (the pages
  // that can afford caching opt in themselves).
  const res = await fetch(`${API_URL}${path}`, { cache: 'no-store' });
  if (!res.ok) throw new ApiError(res.status, `GET ${path} → ${res.status}`);
  return res.json() as Promise<T>;
}
