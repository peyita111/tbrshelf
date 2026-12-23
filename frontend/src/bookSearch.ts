import type { Book } from './types'

function normalizedWords(value: string) {
  return value.normalize('NFKD').toLocaleLowerCase().replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

export function matchesShelfSearch(book: Pick<Book, 'title' | 'authors'>, query: string) {
  const searchable = normalizedWords([book.title, ...book.authors].join(' ')).join(' ')
  return normalizedWords(query).every((word) => searchable.includes(word))
}
