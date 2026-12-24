import type { Book } from './types'
import { isbnVariants } from './isbn.ts'

function normalizedWords(value: string) {
  return value.normalize('NFKD').toLocaleLowerCase().replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

export function matchesShelfSearch(book: Pick<Book, 'title' | 'authors'> & Partial<Pick<Book, 'isbn'>>, query: string) {
  const searchable = normalizedWords([book.title, ...book.authors].join(' ')).join(' ')
  if (normalizedWords(query).every((word) => searchable.includes(word))) return true
  const compact = query.replace(/^\s*ISBN(?:-1[03])?\s*:?\s*/i, '').replace(/[\s-]/g, '').toUpperCase()
  if (!/^[\dX]+$/.test(compact)) return false
  return isbnVariants(book.isbn).some((isbn) => isbn.includes(compact))
}
