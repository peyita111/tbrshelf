import test from 'node:test'
import assert from 'node:assert/strict'
import { booksForThemes, themesForBooks } from '../src/moods.ts'

const books = [
  { id: '1', status: 'to_read' as const, genre_tags: ['Horror', 'Mystery', 'horror'] },
  { id: '2', status: 'to_read' as const, genre_tags: ['horror', 'Romance'] },
  { id: '3', status: 'reading' as const, genre_tags: ['Mystery'] },
  { id: '4', status: 'read' as const, genre_tags: ['Finished only'] },
]

test('mood themes come from unread books and count each book once', () => {
  const themes = themesForBooks(books)
  assert.deepEqual(themes.map((theme) => [theme.key, theme.count]), [['horror', 2], ['mystery', 1], ['romance', 1]])
})

test('multiple themes find unread books matching all selected themes', () => {
  assert.deepEqual(booksForThemes(books, ['horror']).map((book) => book.id), ['1', '2'])
  assert.deepEqual(booksForThemes(books, ['horror', 'mystery']).map((book) => book.id), ['1'])
  assert.deepEqual(booksForThemes(books, ['mystery', 'romance']), [])
  assert.deepEqual(booksForThemes(books, []), [])
})
