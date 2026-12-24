import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Athena's text sizes (src/athena/text-sizes.css): without this they pass for colours, and `text-(--x)` drops them.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['small-print', 'label', 'body', 'section', 'page-title'] }] } }
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
