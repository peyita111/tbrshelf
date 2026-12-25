import type { BookLanguage } from './types'

export type LanguageGroup = BookLanguage | 'unknown'

export const languageOptions: { id: LanguageGroup; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Spanish' },
  { id: 'fr', label: 'French' },
  { id: 'other', label: 'Other languages' },
  { id: 'unknown', label: 'Language not set' },
]

export function languageGroup(language: BookLanguage | null | undefined): LanguageGroup {
  return languageOptions.some((option) => option.id === language) ? language as BookLanguage : 'unknown'
}

/** Preserve the chosen sort inside each language, and never discard unclassified books. */
export function groupBooksByLanguage<T extends { language?: BookLanguage | null }>(books: readonly T[]) {
  return languageOptions.map((option) => ({
    ...option,
    books: books.filter((book) => languageGroup(book.language) === option.id),
  })).filter((group) => group.books.length > 0)
}
