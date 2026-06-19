// Tailwind CSS v4 is wired through PostCSS via its dedicated plugin (no tailwind.config.ts —
// v4 is CSS-first; theme tokens live in src/app/globals.css).
const config = {
  plugins: {
    '@tailwindcss/postcss': {},
  },
};

export default config;
