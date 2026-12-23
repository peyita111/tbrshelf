import type { Book } from './types'

export function chooseRandomBook<T extends Pick<Book, 'id' | 'status'>>(
  books: readonly T[],
  previousId: string | null,
  random: () => number = Math.random,
): T | null {
  const unread = books.filter((book) => book.status === 'to_read')
  if (!unread.length) return null
  const alternatives = unread.filter((book) => book.id !== previousId)
  const choices = alternatives.length ? alternatives : unread
  return choices[Math.floor(random() * choices.length)]
}
