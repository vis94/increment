/** @type {import('next').NextConfig} */

// The browser talks to our NestJS API through a same-origin /api/* rewrite — no CORS, no
// exposed API origin, and the same shape locally (API on :3000) and on Vercel (API_URL set
// to the Render/Fly service). Server components fetch API_URL directly (see src/lib/api.ts).
const API_URL = process.env.API_URL ?? 'http://localhost:3000';

const nextConfig = {
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/:path*` }];
  },
};

export default nextConfig;
