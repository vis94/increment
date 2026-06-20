// Stale-chunk recovery shared by the error boundaries. After a deploy, content-hashed JS chunks are
// renamed; a tab opened before the deploy that then navigates can fail to load an old chunk. A full
// reload fetches fresh HTML + current chunk refs and fixes it. Because every nested error.tsx
// intercepts before the app-wide global-error, each boundary calls maybeReloadForChunk() so the
// auto-reload works no matter where the error surfaces.

const CHUNK_RE =
  /ChunkLoadError|Loading chunk [\d]+ failed|error loading dynamically imported module|Failed to fetch dynamically imported module|importing a module script failed/i;

export function isChunkLoadError(error?: { name?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.name === 'ChunkLoadError') return true;
  return CHUNK_RE.test(error.message ?? '');
}

const RELOAD_KEY = 'inc_chunk_reloaded';

// Reloads once for a chunk error (guarded against a reload loop); returns true if it triggered a
// reload. Call from a boundary effect; if it returns false the boundary should render its fallback.
export function maybeReloadForChunk(error?: { name?: string; message?: string } | null): boolean {
  if (typeof window === 'undefined') return false;
  if (!isChunkLoadError(error)) {
    // A clean (non-chunk) error means chunks are fine — clear the guard for next time.
    try {
      sessionStorage.removeItem(RELOAD_KEY);
    } catch {
      /* sessionStorage may be unavailable (private mode) */
    }
    return false;
  }
  try {
    if (!sessionStorage.getItem(RELOAD_KEY)) {
      sessionStorage.setItem(RELOAD_KEY, '1');
      window.location.reload();
      return true;
    }
  } catch {
    window.location.reload();
    return true;
  }
  return false;
}
