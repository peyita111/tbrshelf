import type { BookFormat } from './types'

export const formats: { id: BookFormat; label: string }[] = [
  { id: 'physical', label: 'Physical' },
  { id: 'epub', label: 'ePub' },
  { id: 'audiobook', label: 'Audiobook' },
  { id: 'undecided', label: 'Undecided' },
]

/** Keep the chosen sort within each format, including books without a language. */
export function groupBooksByFormat<T extends { format: BookFormat }>(books: readonly T[]) {
  return formats.map((format) => ({
    ...format,
    books: books.filter((book) => book.format === format.id),
  })).filter((group) => group.books.length > 0)
}
