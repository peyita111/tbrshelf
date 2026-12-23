import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseRandomBook } from '../src/recommendation.ts'

const books = [
  { id: 'physical', status: 'to_read' as const },
  { id: 'audio', status: 'to_read' as const },
  { id: 'reading', status: 'reading' as const },
  { id: 'finished', status: 'read' as const },
]

test('chooses only books waiting to be read, across formats', () => {
  assert.equal(chooseRandomBook(books, null, () => 0)?.id, 'physical')
  assert.equal(chooseRandomBook(books, null, () => 0.999)?.id, 'audio')
  assert.equal(chooseRandomBook(books.slice(2), null), null)
})

test('avoids the last pick when another unread book is available', () => {
  assert.equal(chooseRandomBook(books, 'physical', () => 0)?.id, 'audio')
  assert.equal(chooseRandomBook(books, 'audio', () => 0)?.id, 'physical')
  assert.equal(chooseRandomBook(books.slice(0, 1), 'physical', () => 0)?.id, 'physical')
  assert.equal(chooseRandomBook([], null), null)
})
