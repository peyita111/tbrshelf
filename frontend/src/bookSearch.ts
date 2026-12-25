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

/** Catch exact title/author and ISBN matches before creating another copy. */
export function isPossibleDuplicate(book: Pick<Book, 'title' | 'authors'> & Partial<Pick<Book, 'isbn'>>, query: string) {
  const normalized = (value: string) => normalizedWords(value).join(' ')
  const title = normalized(book.title)
  const input = normalized(query)
  const numbers = query.match(/(?:ISBN(?:-1[03])?\s*:?)?\s*(?:\d[\s-]*){9,12}[\dXx]/g) ?? []
  const requestedIsbns = [query, ...numbers].flatMap((number) => isbnVariants(number.trim()))
  if (requestedIsbns.some((isbn) => isbnVariants(book.isbn).includes(isbn))) return true
  if (!title || !input) return false
  if (input === title) return true
  const remainder = input.startsWith(`${title} `) ? input.slice(title.length + 1) : input.endsWith(` ${title}`) ? input.slice(0, -title.length - 1) : ''
  const authorPart = remainder.replace(/^by /, '').trim()
  return Boolean(authorPart && book.authors.some((author) => ` ${normalized(author)} `.includes(` ${authorPart} `)))
}
