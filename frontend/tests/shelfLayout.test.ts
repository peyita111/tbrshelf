import test from 'node:test'
import assert from 'node:assert/strict'
import { coverAngleFor, packShelfRows, spacingBetween } from '../src/shelfLayout.ts'
import type { ShelfBookLayout } from '../src/shelfLayout.ts'

function corners(book: ShelfBookLayout, progress: number, center: number) {
  const width = book.spineWidth + (book.coverWidth - book.spineWidth) * progress
  const angle = book.lean * (1 - progress) * Math.PI / 180
  const sin = Math.sin(angle), cos = Math.cos(angle)
  const rise = Math.abs(width * sin / 2) + 10 * progress
  return [[-width / 2, 0], [width / 2, 0], [width / 2, book.height], [-width / 2, book.height]]
    .map(([x, y]) => ({ x: center + x * cos + y * sin, y: -x * sin + y * cos + rise }))
}

// Check the two actual rotated rectangles using the separating-axis test.
function overlaps(a: ReturnType<typeof corners>, b: ReturnType<typeof corners>) {
  for (const polygon of [a, b]) {
    for (let index = 0; index < polygon.length; index++) {
      const p = polygon[index], q = polygon[(index + 1) % polygon.length]
      const axis = { x: -(q.y - p.y), y: q.x - p.x }
      const project = (points: ReturnType<typeof corners>) => points.map((point) => point.x * axis.x + point.y * axis.y)
      const first = project(a), second = project(b)
      if (Math.max(...first) <= Math.min(...second) + 1e-6 || Math.max(...second) <= Math.min(...first) + 1e-6) return false
    }
  }
  return true
}

function layout(spineWidth: number, height: number, lean: number): ShelfBookLayout {
  return { spineWidth, height, lean, coverWidth: Math.round(height * .67) }
}

test('upright and parallel books stay close together', () => {
  assert.equal(spacingBetween(layout(60, 300, 0), layout(60, 300, 0), 'closed', 'closed'), 1)
  assert.ok(spacingBetween(layout(60, 300, 5), layout(60, 280, 5), 'closed', 'closed') <= 3)
  assert.ok(spacingBetween(layout(60, 300, 5), layout(60, 300, -5), 'closed', 'closed') > 3)
  assert.ok(spacingBetween(layout(60, 300, -5), layout(60, 300, -5), 'closed', 'open') <= 3)
})

test('neighboring books never overlap while opening or closing', () => {
  const books = [layout(43, 205, -5), layout(76, 262, 5), layout(52, 265, 0), layout(92, 359, 4), layout(190, 205, -5), layout(453, 205, 5)]
  const progressValues = [0, .07, .23, .46, .73, .94, 1]
  for (const left of books) for (const right of books) {
    const margin = spacingBetween(left, right, 'moving', 'moving')
    for (const leftProgress of progressValues) for (const rightProgress of progressValues) {
      const leftWidth = left.spineWidth + (left.coverWidth - left.spineWidth) * leftProgress
      const rightWidth = right.spineWidth + (right.coverWidth - right.spineWidth) * rightProgress
      const distance = (leftWidth + rightWidth) / 2 + margin
      assert.equal(overlaps(corners(left, leftProgress, 0), corners(right, rightProgress, distance)), false,
        `Books overlap: ${JSON.stringify({ left, right, leftProgress, rightProgress, margin })}`)
    }
  }
})

test('the turning cover stays within the space reserved for its book', () => {
  for (const book of [layout(43, 205, -5), layout(60, 300, 5), layout(92, 359, 4), layout(190, 205, -5), layout(453, 205, 5)]) {
    for (let step = 0; step <= 100; step++) {
      const progress = step / 100
      const reservedWidth = book.spineWidth + (book.coverWidth - book.spineWidth) * progress
      const projectedWidth = book.coverWidth * Math.cos(coverAngleFor(book, progress) * Math.PI / 180)
      assert.ok(projectedWidth <= reservedWidth + 1e-6)
    }
    assert.equal(coverAngleFor(book, 1), 0)
  }
})

test('books wrap into vertical shelves without losing or reordering them', () => {
  const items = Array.from({ length: 31 }, (_, index) => ({ value: index, width: 40 + index % 5 * 8, gapBefore: index % 3 * 5 }))
  const rows = packShelfRows(items, 340, 58)
  assert.ok(rows.length > 1)
  assert.deepEqual(rows.flatMap((row) => row.items.map((item) => item.value)), items.map((item) => item.value))
  for (const row of rows) {
    const used = row.items.reduce((sum, item) => sum + item.width + item.gapBefore, 0)
    assert.ok(used + (row.hasOrnament ? 58 : 0) <= 340)
    assert.equal(row.items[0].gapBefore, 0)
  }
})

test('an open book gets room for its cover and details without forcing horizontal scrolling', () => {
  const items = [
    { value: 'spine', width: 55, gapBefore: 0 },
    { value: 'open', width: 320, gapBefore: 9 },
    { value: 'next', width: 55, gapBefore: 9 },
  ]
  const rows = packShelfRows(items, 340, 58)
  assert.deepEqual(rows.map((row) => row.items.map((item) => item.value)), [['spine'], ['open'], ['next']])
  assert.equal(rows[1].hasOrnament, false)
  assert.equal(rows[1].items[0].gapBefore, 0)
})

test('the last shelves share books more evenly when space allows', () => {
  const items = Array.from({ length: 6 }, (_, index) => ({ value: index, width: 50, gapBefore: 5 }))
  const rows = packShelfRows(items, 300, 50)
  assert.deepEqual(rows.map((row) => row.items.length), [3, 3])
  assert.deepEqual(rows.flatMap((row) => row.items.map((item) => item.value)), [0, 1, 2, 3, 4, 5])
  for (const row of rows) assert.ok(row.items.reduce((sum, item) => sum + item.width + item.gapBefore, 0) + 50 <= 300)
})
