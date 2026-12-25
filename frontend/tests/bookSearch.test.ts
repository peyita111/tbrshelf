import test from 'node:test'
import assert from 'node:assert/strict'
import { isPossibleDuplicate, matchesShelfSearch } from '../src/bookSearch.ts'

test('duplicate detection understands an author keyword or matching ISBN without guessing', () => {
  const book = { title: 'Turbulence', authors: ['David Szalay'], isbn: '0061120081' }
  assert.equal(isPossibleDuplicate(book, 'turbulence Szalay'), true)
  assert.equal(isPossibleDuplicate(book, 'Turbulence Another Author'), false)
  assert.equal(isPossibleDuplicate(book, '978-0-06-112008-4'), true)
})
import { isbnVariants, looksLikeIsbn, normalizeIsbn } from '../src/isbn.ts'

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

test('finds a saved book by either ISBN format or a partial ISBN', () => {
  const book = { title: 'A story', authors: ['A Writer'], isbn: '978-0-06-112008-4' }
  assert.equal(normalizeIsbn('ISBN 978-0-06-112008-4'), '9780061120084')
  assert.deepEqual(isbnVariants('0061120081'), ['0061120081', '9780061120084'])
  assert.equal(normalizeIsbn('9780061120085'), null)
  assert.equal(looksLikeIsbn('9780061120085'), true)
  assert.equal(looksLikeIsbn('1984'), false)
  assert.ok(matchesShelfSearch(book, '0061120081'))
  assert.ok(matchesShelfSearch(book, '9780061120'))
  assert.equal(matchesShelfSearch(book, '9780140328721'), false)
})
