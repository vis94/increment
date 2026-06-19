'use client';

import { useAuth } from '@clerk/nextjs';
import { useCallback } from 'react';

// Authenticated API access for the organizer dashboard. Attaches the Clerk session JWT as a
// Bearer token; the backend validates it (ClerkIdentityProvider, HR-7) and resolves OUR RBAC
// (INV-6) — the token is authentication only, never authorization. Calls go through the
// same-origin /api/* rewrite (next.config.mjs), which forwards the Authorization header.
//
// MUST be used inside a component that only renders when Clerk is configured (so ClerkProvider
// is mounted); the dashboard pages guard on NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY first.
export function useApi() {
  const { getToken } = useAuth();

  return useCallback(
    async function request<T>(
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
      path: string,
      body?: unknown,
    ): Promise<T> {
      const token = await getToken();
      const res = await fetch(`/api${path}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg =
          (typeof data?.message === 'string' && data.message) ||
          (typeof data?.message?.message === 'string' && data.message.message) ||
          data?.code ||
          `Request failed (${res.status})`;
        throw new Error(msg);
      }
      return data as T;
    },
    [getToken],
  );
}

// Authenticated multipart upload (e.g. an event cover image). Same Clerk auth as useApi, but sends
// FormData — the browser sets the multipart Content-Type/boundary, so we must NOT set it ourselves.
export function useUpload() {
  const { getToken } = useAuth();

  return useCallback(
    async function upload(path: string, file: File): Promise<{ url: string }> {
      const token = await getToken();
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`/api${path}`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg =
          (typeof data?.message === 'string' && data.message) ||
          data?.code ||
          `Upload failed (${res.status})`;
        throw new Error(msg);
      }
      return data as { url: string };
    },
    [getToken],
  );
}
