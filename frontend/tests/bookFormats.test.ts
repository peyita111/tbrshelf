import test from 'node:test'
import assert from 'node:assert/strict'
import { groupBooksByFormat } from '../src/bookFormats.ts'

test('groups books by format without losing languages or the chosen order', () => {
  const books = [
    { id: 'audio', format: 'audiobook' as const, language: 'es' },
    { id: 'physical first', format: 'physical' as const, language: null },
    { id: 'epub', format: 'epub' as const, language: 'fr' },
    { id: 'undecided', format: 'undecided' as const, language: 'en' },
    { id: 'physical second', format: 'physical' as const, language: 'en' },
  ]
  const groups = groupBooksByFormat(books)
  assert.deepEqual(groups.map((group) => group.id), ['physical', 'epub', 'audiobook', 'undecided'])
  assert.deepEqual(groups[0].books.map((book) => book.id), ['physical first', 'physical second'])
  assert.equal(groups.flatMap((group) => group.books).length, books.length)
  assert.deepEqual(groupBooksByFormat(books.filter((book) => book.language === 'fr')).map((group) => group.id), ['epub'])
  assert.deepEqual(groupBooksByFormat([]), [])
})
