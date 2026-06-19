import { Hanken_Grotesk, JetBrains_Mono } from 'next/font/google';

// Buyer design system fonts (docs/design/README.md): Hanken Grotesk for display/body, JetBrains
// Mono for editorial eyebrows / dates / prices / labels. Exposed as the CSS vars that the
// design tokens (--font-sans / --font-mono in globals.css) resolve to.
export const hanken = Hanken_Grotesk({
  subsets: ['latin'],
  variable: '--font-hanken',
  display: 'swap',
  weight: ['400', '500', '600', '700', '800', '900'],
});

export const jetbrains = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains',
  display: 'swap',
  weight: ['400', '500', '600'],
});
