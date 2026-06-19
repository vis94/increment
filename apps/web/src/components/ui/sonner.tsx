'use client';

import { Toaster as Sonner, type ToasterProps } from 'sonner';

// Toast per docs/frontend.md §4 (success/error feedback for actions). Light, clean styling to
// match the buyer design system; mounted once per surface layout.
function Toaster(props: ToasterProps) {
  return <Sonner theme="light" className="toaster group" richColors {...props} />;
}

export { Toaster };
