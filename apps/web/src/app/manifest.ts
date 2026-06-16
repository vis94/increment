import type { MetadataRoute } from 'next';

// PWA manifest so door staff can install the scanner to a home screen and launch it standalone.
// start_url is /scan; the service worker (public/sw.js) provides the offline app shell.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Increment Door Scanner',
    short_name: 'Scanner',
    description: 'Scan and validate event tickets at the gate — works offline.',
    start_url: '/scan',
    display: 'standalone',
    background_color: '#111111',
    theme_color: '#111111',
    orientation: 'portrait',
  };
}
