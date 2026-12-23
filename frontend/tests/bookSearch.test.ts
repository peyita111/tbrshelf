import test from 'node:test'
import assert from 'node:assert/strict'
import { matchesShelfSearch } from '../src/bookSearch.ts'

test('finds a book by title and author, in either order', () => {
  const book = { title: 'Sido', authors: ['Colette'] }
  assert.ok(matchesShelfSearch(book, 'Sido Colette'))
  assert.ok(matchesShelfSearch(book, 'Colette Sido'))
  assert.ok(matchesShelfSearch(book, 'Sid'))
  assert.equal(matchesShelfSearch(book, 'Sido King'), false)
})

test('finds names with or without accents and punctuation', () => {
  const book = { title: 'Silver Nitrate', authors: ['Silvia Moreno-García'] }
  assert.ok(matchesShelfSearch(book, 'silver moreno garcia'))
  assert.ok(matchesShelfSearch(book, 'García'))
  assert.ok(matchesShelfSearch(book, ''))
})
