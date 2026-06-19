import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

// The shadcn/ui class-merge helper: compose conditional classes (clsx) and resolve Tailwind
// conflicts (tailwind-merge), so `cn('px-2', condition && 'px-4')` yields a single `px-4`.
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
