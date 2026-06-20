import type { Metadata, Viewport } from 'next';
import { hanken, jetbrains } from '../fonts';
import '../globals.css';

// Door-scanner surface — its own dark, full-screen root layout (no site nav). The scanner is a
// token-authenticated PWA (ADR-008/009), public + outside Clerk, so no provider here. Dark for
// low-light venue use; same lime brand via .theme-studio.
export const metadata: Metadata = {
  title: 'Door scanner · Increment',
};

// Glanceable, full-bleed on phones at the gate (no pinch-zoom while scanning).
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function ScanLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${hanken.variable} ${jetbrains.variable}`}>
      <body>
        <div className="theme-studio font-sans min-h-screen bg-background text-foreground">
          {children}
        </div>
      </body>
    </html>
  );
}
