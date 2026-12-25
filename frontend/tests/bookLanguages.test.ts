import test from 'node:test'
import assert from 'node:assert/strict'
import { groupBooksByLanguage, languageGroup } from '../src/bookLanguages.ts'

test('groups books in language order while preserving the chosen order within each group', () => {
  const books = [
    { id: 'unknown', language: null },
    { id: 'french', language: 'fr' as const },
    { id: 'spanish', language: 'es' as const },
    { id: 'first english', language: 'en' as const },
    { id: 'other', language: 'other' as const },
    { id: 'second english', language: 'en' as const },
    { id: 'missing' },
  ]
  const groups = groupBooksByLanguage(books)
  assert.deepEqual(groups.map((group) => group.id), ['en', 'es', 'fr', 'other', 'unknown'])
  assert.deepEqual(groups[0].books.map((book) => book.id), ['first english', 'second english'])
  assert.deepEqual(groups[4].books.map((book) => book.id), ['unknown', 'missing'])
  assert.equal(languageGroup(undefined), 'unknown')
})
