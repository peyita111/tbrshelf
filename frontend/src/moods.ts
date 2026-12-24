import type { Book } from './types'

type MoodBook = Pick<Book, 'id' | 'status' | 'genre_tags'>
export type ShelfTheme = { key: string; label: string; count: number }

export function themeKey(value: string) {
  return value.trim().normalize('NFKD').toLocaleLowerCase().replace(/\p{M}/gu, '').replace(/\s+/g, ' ')
}

/** Only use themes already saved on books that are still waiting to be read. */
export function themesForBooks(books: readonly MoodBook[]): ShelfTheme[] {
  const themes = new Map<string, ShelfTheme>()
  for (const book of books) {
    if (book.status !== 'to_read') continue
    const seen = new Set<string>()
    for (const value of book.genre_tags) {
      const label = value.trim()
      const key = themeKey(label)
      if (!key || seen.has(key)) continue
      seen.add(key)
      const existing = themes.get(key)
      if (existing) existing.count += 1
      else themes.set(key, { key, label, count: 1 })
    }
  }
  return [...themes.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

export function booksForThemes<T extends MoodBook>(books: readonly T[], selected: readonly string[]): T[] {
  if (!selected.length) return []
  return books.filter((book) => book.status === 'to_read' && selected.every((key) => book.genre_tags.some((tag) => themeKey(tag) === key)))
}
