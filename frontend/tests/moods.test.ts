import test from 'node:test'
import assert from 'node:assert/strict'
import { booksForMood, booksWithoutMoods, displayBookTags, moodsForBooks, themeKey } from '../src/moods.ts'

const books = [
  { id: '1', status: 'to_read' as const, genre_tags: ['Murder', 'Asesinato', 'Assassins', 'nyt:combined-print-and-e-book-fiction=2023-10-22'] },
  { id: '2', status: 'to_read' as const, genre_tags: ['Assassins'] },
  { id: '3', status: 'to_read' as const, genre_tags: ['Roman policier'] },
  { id: '4', status: 'to_read' as const, genre_tags: ['Fantasía', 'genre:fantasy', 'Romantasy'] },
  { id: '5', status: 'to_read' as const, genre_tags: ['Ficción', 'Novela argentina', 'Ficción literaria'] },
  { id: '6', status: 'to_read' as const, genre_tags: ['Horror fiction', 'Gothic', 'Gothic fiction'] },
  { id: '7', status: 'read' as const, genre_tags: ['Assassins', 'Horror'] },
  { id: '8', status: 'to_read' as const, genre_tags: ['New York Times bestseller', 'nyt:hardcover-nonfiction=2019-08-18', 'French language materials'] },
  { id: '9', status: 'to_read' as const, genre_tags: [] },
  { id: '10', status: 'reading' as const, genre_tags: ['Mystery'] },
]

test('book labels translate known categories and hide catalog codes', () => {
  assert.deepEqual(displayBookTags(['Asesinato', 'Roman policier', 'nyt:fiction=2023', 'genre:fantasy']), ['Assassins & murder', 'Mysteries', 'Fantasy'])
})

test('Spanish and French tags become English themes with each unread book counted once', () => {
  const moods = moodsForBooks(books)
  const crime = moods.find((mood) => mood.key === 'mystery')!
  assert.equal(crime.label, 'Mystery & crime')
  assert.equal(crime.count, 3)
  assert.equal(crime.themes.find((theme) => theme.key === 'murder')?.label, 'Assassins & murder')
  assert.equal(crime.themes.find((theme) => theme.key === 'murder')?.count, 2)
  assert.equal(crime.themes.find((theme) => theme.key === 'mystery')?.count, 1)
  const fiction = moods.find((mood) => mood.key === 'fiction')!
  assert.equal(fiction.count, 1)
  assert.deepEqual(fiction.themes.map((theme) => theme.label).sort(), ['General fiction', 'Literary fiction'])
  assert.equal(themeKey('Fantasía'), themeKey('fantasia'))
})

test('category and subgenre selections show the correct unread books', () => {
  assert.deepEqual(booksForMood(books, 'mystery').map((book) => book.id), ['1', '2', '3'])
  assert.deepEqual(booksForMood(books, 'mystery', 'murder').map((book) => book.id), ['1', '2'])
  assert.deepEqual(booksForMood(books, 'mystery', 'mystery').map((book) => book.id), ['3'])
  assert.deepEqual(booksForMood(books, 'horror', 'gothic').map((book) => book.id), ['6'])
  assert.deepEqual(booksForMood(books, 'mystery', 'missing'), [])
  assert.deepEqual(booksForMood(books, ''), [])
})

test('overlapping genres can appear in more than one relevant category', () => {
  const moods = moodsForBooks(books)
  assert.equal(moods.find((mood) => mood.key === 'fantasy')?.count, 1)
  assert.equal(moods.find((mood) => mood.key === 'fantasy')?.themes.find((theme) => theme.key === 'fantasy')?.count, 1)
  assert.deepEqual(booksForMood(books, 'fantasy', 'romantasy').map((book) => book.id), ['4'])
  assert.deepEqual(booksForMood(books, 'romance', 'romantasy').map((book) => book.id), ['4'])
})

test('catalog codes and unclear labels are hidden and their books remain discoverable', () => {
  const moods = moodsForBooks(books)
  const labels = moods.flatMap((mood) => [mood.label, ...mood.themes.map((theme) => theme.label)])
  assert.ok(labels.every((label) => !/nyt:|bestseller|asesinato|roman policier/i.test(label)))
  assert.deepEqual(booksWithoutMoods(books).map((book) => book.id), ['8', '9'])
})

test('an explicit genre in a title is usable without guessing from ordinary title words', () => {
  const titles = [
    { id: 'horror', title: 'Pilgrim: A Medieval Horror', status: 'to_read' as const, genre_tags: [] },
    { id: 'mystery', title: 'A Castle: A Mystery Novel', status: 'to_read' as const, genre_tags: [] },
    { id: 'ordinary', title: 'We Are All Witches', status: 'to_read' as const, genre_tags: [] },
  ]
  assert.deepEqual(booksForMood(titles, 'horror', 'horror').map((book) => book.id), ['horror'])
  assert.deepEqual(booksForMood(titles, 'mystery', 'mystery').map((book) => book.id), ['mystery'])
  assert.deepEqual(booksWithoutMoods(titles).map((book) => book.id), ['ordinary'])
})
