import test from 'node:test'
import assert from 'node:assert/strict'
import { coverAngleFor, expandShelfGroups, groupBooksForShelf, horizontalBookHeight, horizontalBookWidth, horizontalStackBookWidths, horizontalStackWidth, horizontalTitleSize, ornamentsCanGoOnStack, packShelfRows, packShelfRowsWithGapDecorations, planForegroundDecorations, planShelfDecorations, planStackDecorations, pyramidStack, shelfBookLayout, shelfDecorationPlacement, shuffledForShelf, spacingBetween, spineTitleScale, spineTitleSize, spineWidthForPages, spineWidthForTitle } from '../src/shelfLayout.ts'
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

test('stacked books form a stable pyramid without changing book dimensions', () => {
  const books = [{ id: 'large' }, { id: 'small' }, { id: 'middle' }, { id: 'same-size' }]
  const result = pyramidStack(books, [220, 130, 180, 180], [60, 30, 45, 32])
  assert.deepEqual(result.map((item) => item.book.id), ['small', 'middle', 'same-size', 'large'])
  assert.deepEqual(result.map((item) => item.width), [130, 180, 180, 220])
  assert.deepEqual(result.map((item) => item.thickness), [30, 45, 32, 60])
  assert.deepEqual(books.map((book) => book.id), ['large', 'small', 'middle', 'same-size'])
})

test('foreground trinkets do not reserve space and always attach to an upright book', () => {
  const rows = [{ uprightIndices: [0, 3] }, { uprightIndices: [] }, { uprightIndices: [1, 2] }]
  const names = ['yarn', 'apple', 'star']
  const planned = planForegroundDecorations(rows, 12, names, 'my shelf')
  assert.deepEqual(planned, planForegroundDecorations(rows, 12, names, 'my shelf'))
  assert.ok(planned.some((item) => item?.name === 'yarn'))
  assert.equal(planned[1], null)
  planned.forEach((item, index) => { if (item) assert.ok(rows[index].uprightIndices.includes(item.itemIndex)) })
  assert.ok(planForegroundDecorations(rows, 3, names, 'few').every((item) => item === null))
})

test('varied stacks keep the chosen book order and stay stable across renders', () => {
  const books = Array.from({ length: 45 }, (_, index) => ({ id: `book-${index}` }))
  const groups = groupBooksForShelf(books)
  assert.deepEqual(groups.flat(), books)
  assert.deepEqual(groupBooksForShelf(books), groups)
  assert.ok(groups.some((group) => group.length > 1))
  assert.ok(groups.some((group) => group.length === 1))
  assert.ok(groups.every((group) => group.length <= 3))
  assert.deepEqual(groupBooksForShelf([]), [])
})

test('decorations have repeatable, varied placements and can sit on a stack', () => {
  const ornaments = ['blue candle', 'pink candle', 'candle', 'star', 'apple']
  const shuffled = shuffledForShelf(ornaments, 'my shelf')
  assert.deepEqual(shuffledForShelf(ornaments, 'my shelf'), shuffled)
  assert.deepEqual([...shuffled].sort(), [...ornaments].sort())
  const placements = Array.from({ length: 20 }, (_, index) => shelfDecorationPlacement(`row-${index}`, 4, [], -1))
  assert.ok(new Set(placements.map((placement) => placement.insertAt)).size > 1)
  assert.ok(new Set(placements.map((placement) => placement.alignment)).size > 1)
  assert.equal(shelfDecorationPlacement('first stack', 4, [1], 0).stackIndex, 1)
  assert.equal(shelfDecorationPlacement('second stack', 4, [1], 1).stackIndex, null)
  assert.equal(shelfDecorationPlacement('no stack', 4, [], -1).stackIndex, null)
})

test('candles and the dog stay on the shelf while other trinkets can sit on books', () => {
  for (const item of ['candle', 'candle-blue', 'candle-pink', 'candle-arch', 'greyhound']) {
    assert.equal(ornamentsCanGoOnStack([item]), false)
    assert.equal(ornamentsCanGoOnStack(['star', item]), false)
  }
  for (const item of ['orchid', 'plant-spotted', 'star', 'apple', 'ladybug', 'caterpillar', 'mushrooms', 'die', 'yarn', 'kettle', 'bird-stamp', 'pen', 'hummingbird-vase']) {
    assert.equal(ornamentsCanGoOnStack([item]), true)
  }
})

test('trinkets need enough books and only use available shelf or stack space', () => {
  const options = [
    { name: 'candle-arch', width: 120, canStack: false },
    { name: 'plant-spotted', width: 150, canStack: true },
    { name: 'star', width: 70, canStack: true },
    { name: 'greyhound', width: 160, canStack: false },
  ]
  assert.deepEqual(planShelfDecorations([{ bookCount: 3, usedWidth: 100, stackIndices: [0] }], 400, options, 'few'), [null])
  const rows = [
    { bookCount: 2, usedWidth: 100, stackIndices: [0] },
    { bookCount: 4, usedWidth: 390, stackIndices: [1] },
    { bookCount: 5, usedWidth: 200, stackIndices: [] },
    { bookCount: 3, usedWidth: 400, stackIndices: [] },
    { bookCount: 4, usedWidth: 180, stackIndices: [0] },
  ]
  const plans = planShelfDecorations(rows, 400, options, 'my shelf')
  assert.deepEqual(planShelfDecorations(rows, 400, options, 'my shelf'), plans)
  assert.equal(plans[0], null)
  assert.equal(plans[3], null)
  const selected = plans.filter((plan) => plan !== null)
  assert.ok(selected.length > 0 && selected.length < options.length)
  assert.equal(new Set(selected.map((plan) => plan.name)).size, selected.length)
  plans.forEach((plan, index) => {
    if (!plan) return
    const option = options.find((item) => item.name === plan.name)!
    if (plan.stackIndex === null) assert.ok(rows[index].usedWidth + plan.width <= 400)
    else {
      assert.ok(option.canStack)
      assert.ok(rows[index].stackIndices.includes(plan.stackIndex))
    }
  })
  const variations = Array.from({ length: 80 }, (_, index) => planShelfDecorations(rows, 400, options, `shelf-${index}`))
  assert.ok(new Set(variations.map((variation) => JSON.stringify(variation))).size > 1)
  const appeared = new Set(variations.flat().flatMap((plan) => plan ? [plan.name] : []))
  assert.ok(appeared.has('candle-arch'))
  assert.ok(appeared.has('plant-spotted'))
})

test('extra trinkets decorate several stacks without reusing the gap decorations', () => {
  const options = [
    { name: 'apple', width: 90, canStack: true },
    { name: 'star', width: 90, canStack: true },
    { name: 'mushrooms', width: 110, canStack: true },
    { name: 'yarn', width: 95, canStack: true },
    { name: 'orchid', width: 150, canStack: true },
    { name: 'vase', width: 140, canStack: true },
    { name: 'candle', width: 95, canStack: false },
    { name: 'greyhound', width: 150, canStack: false },
  ]
  const rows = [{ stackIndices: [1, 3] }, { stackIndices: [] }, { stackIndices: [0] }, { stackIndices: [2] }]
  const plans = planStackDecorations(rows, 16, options, ['apple'], 'my shelf')
  assert.deepEqual(plans, planStackDecorations(rows, 16, options, ['apple'], 'my shelf'))
  assert.equal(plans.flat().length, 4)
  assert.equal(plans[1].length, 0)
  const names = plans.flat().map((plan) => plan.name)
  assert.equal(new Set(names).size, names.length)
  assert.ok(!names.includes('apple') && !names.includes('candle') && !names.includes('greyhound'))
  plans.forEach((row, index) => {
    assert.equal(new Set(row.map((plan) => plan.stackIndex)).size, row.length)
    row.forEach((plan) => assert.ok(rows[index].stackIndices.includes(plan.stackIndex)))
  })
  assert.ok(planStackDecorations(rows, 3, options, [], 'few').every((row) => row.length === 0))
  assert.ok(new Set(Array.from({ length: 20 }, (_, index) => JSON.stringify(planStackDecorations(rows, 16, options, ['apple'], `shelf-${index}`)))).size > 1)
})

test('small trinkets reserve space between books without losing or reordering them', () => {
  const options = [{ name: 'apple', width: 95 }, { name: 'star', width: 90 }, { name: 'mushrooms', width: 115 }]
  const items = Array.from({ length: 22 }, (_, index) => ({ value: index, width: 36 + index % 4 * 9, gapBefore: 5 }))
  const plans = Array.from({ length: 40 }, (_, index) => packShelfRowsWithGapDecorations(items, 300, items.length, options, `shelf-${index}`))
  assert.ok(plans.some(({ decorations }) => decorations.some(Boolean)))
  assert.ok(new Set(plans.flatMap(({ decorations }) => decorations.flatMap((item) => item ? [item.name] : []))).size > 1)
  for (const { rows, decorations } of plans) {
    assert.deepEqual(rows.flatMap((row) => row.items.map((item) => item.value)), items.map((item) => item.value))
    rows.forEach((row, index) => {
      const used = row.items.reduce((sum, item) => sum + item.width + item.gapBefore, 0)
      const decoration = decorations[index]
      assert.ok(used + (decoration?.width ?? 0) <= 300)
      if (decoration) assert.ok(decoration.insertAt > 0 && decoration.insertAt < row.items.length)
    })
  }
  const few = packShelfRowsWithGapDecorations(items.slice(0, 3), 300, 3, options, 'few')
  assert.ok(few.decorations.every((decoration) => decoration === null))
})

test('oversized book units never leave an unusable reserved gap', () => {
  const items = [200, 65, 45, 185, 40, 45, 70, 65].map((width, value) => ({ value, width, gapBefore: 7 }))
  const options = [{ name: 'star', width: 90 }, { name: 'apple', width: 100 }]
  for (let seed = 0; seed < 30; seed++) {
    const { rows, decorations } = packShelfRowsWithGapDecorations(items, 240, items.length, options, `narrow-${seed}`)
    assert.deepEqual(rows.flatMap((row) => row.items.map((item) => item.value)), items.map((item) => item.value))
    rows.forEach((row, index) => {
      const decoration = decorations[index]
      const used = row.items.reduce((sum, item) => sum + item.width + item.gapBefore, 0)
      assert.ok(used + (decoration?.width ?? 0) <= 240)
      if (decoration) assert.ok(row.items.length >= 2 && decoration.insertAt > 0 && decoration.insertAt < row.items.length)
    })
  }
})

test('page count makes both upright and horizontal books visibly thicker', () => {
  for (const compact of [true, false]) {
    const thin = spineWidthForPages(100, compact)
    const thick = spineWidthForPages(800, compact)
    assert.ok(thick >= thin * 2)
    assert.ok(horizontalBookHeight(800, compact) > horizontalBookHeight(100, compact))
    assert.ok(horizontalBookHeight(100, compact) >= 24)
    assert.equal(spineWidthForPages(null, compact), spineWidthForPages(300, compact))
    assert.equal(spineWidthForPages(0, compact), spineWidthForPages(300, compact))
  }
})

test('long titles get room and scale down only when a spine cannot grow further', () => {
  for (const compact of [true, false]) {
    const thin = spineWidthForPages(100, compact)
    assert.equal(spineWidthForTitle(thin, 80, 160), 80)
    assert.equal(spineWidthForTitle(thin, 200, 160), 160)
    assert.equal(spineTitleScale(80, 80), 1)
    assert.ok(spineTitleScale(200, 160) < 1)
    assert.ok(spineTitleSize('A very long title that needs extra room on the spine', compact) < spineTitleSize('A short title', compact))
    const short = { id: 'same-book', title: 'Short' }
    const long = { id: 'same-book', title: 'A very long title that needs extra room on the spine' }
    assert.ok(horizontalStackWidth([long], compact) > horizontalStackWidth([short], compact))
    assert.ok(horizontalTitleSize(long.title, compact) < horizontalTitleSize(short.title, compact))
  }
})

test('horizontal books have varied sizes while still reflecting page count', () => {
  for (const compact of [true, false]) {
    const books = Array.from({ length: 12 }, (_, index) => ({ id: `book-${index}`, title: 'A title' }))
    assert.ok(new Set(books.map((book) => horizontalBookWidth(book, compact))).size > 1)
    assert.ok(new Set(books.map((book) => horizontalBookHeight(300, compact, book.id))).size > 1)
    const pairWidths = horizontalStackBookWidths(books.slice(0, 2), compact)
    assert.deepEqual(pairWidths, books.slice(0, 2).map((book) => horizontalBookWidth(book, compact)))
    assert.equal(horizontalStackWidth(books, compact), Math.max(...horizontalStackBookWidths(books, compact)))
    for (const book of books) assert.ok(horizontalBookHeight(800, compact, book.id) > horizontalBookHeight(100, compact, book.id))
  }
})

test('stacked books match the proportions of the same books upright', () => {
  for (const compact of [true, false]) {
    for (const [index, pages] of [50, 100, 300, 800, 1100].entries()) {
      const book = { id: `proportions-${index}`, title: index % 2 ? 'Short title' : 'A much longer title that needs a little more room to fit', page_count: pages }
      const upright = shelfBookLayout(book, index, compact)
      const length = horizontalBookWidth(book, compact)
      const thickness = horizontalBookHeight(book.page_count, compact, book.id)
      assert.ok(length >= upright.height && length <= upright.height * 1.1)
      assert.ok(Math.abs(thickness - upright.spineWidth) <= 2)
    }
  }
})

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

test('books use the full shelf width when decorations are planned afterward', () => {
  const items = Array.from({ length: 9 }, (_, index) => ({ value: index, width: 50, gapBefore: 5 }))
  const rows = packShelfRows(items, 300, 0)
  assert.deepEqual(rows.map((row) => row.items.length), [5, 4])
  assert.deepEqual(rows.flatMap((row) => row.items.map((item) => item.value)), items.map((item) => item.value))
  for (const row of rows) {
    assert.equal(row.hasOrnament, false)
    assert.ok(row.items.reduce((sum, item) => sum + item.width + item.gapBefore, 0) <= 300)
  }
})

test('wide ornaments get enough room without losing books or causing overflow', () => {
  const items = [80, 70, 210, 100, 140, 55, 90, 95].map((width, index) => ({ value: index, width, gapBefore: 7 }))
  const ornamentWidth = (row: number) => row % 2 ? 84 : 140
  const rows = packShelfRows(items, 320, ornamentWidth)
  assert.deepEqual(rows.flatMap((row) => row.items.map((item) => item.value)), items.map((item) => item.value))
  rows.forEach((row, index) => {
    const used = row.items.reduce((sum, item) => sum + item.width + item.gapBefore, 0)
    assert.ok(used + (row.hasOrnament ? ornamentWidth(index) : 0) <= 320)
    assert.equal(row.items[0].gapBefore, 0)
  })
})

test('opening a stacked book keeps each book on its original shelf', () => {
  const groups = [['a'], ['b', 'c'], ['d'], ['e', 'f'], ['g']].map((ids) => ids.map((id) => ({ id })))
  const rows = packShelfRows(groups.map((value) => ({ value, width: value.length > 1 ? 150 : 55, gapBefore: 8 })), 310, 0)
  const rowGroups = rows.map((row) => row.items.map((item) => item.value))
  const originalBooks = rowGroups.map((row) => row.flat().map((book) => book.id))
  const expanded = rowGroups.map((row) => expandShelfGroups(row, new Set(['b'])))
  assert.deepEqual(expanded.map((row) => row.flatMap((group) => group.books.map((book) => book.id))), originalBooks)
  const changedRow = expanded.find((row) => row.some((group) => group.books.some((book) => book.id === 'b')))!
  assert.deepEqual(changedRow.filter((group) => group.books.some((book) => ['b', 'c'].includes(book.id))).map((group) => group.books.map((book) => book.id)), [['b'], ['c']])
  assert.deepEqual(rowGroups.map((row) => expandShelfGroups(row, new Set()).map((group) => group.books)), rowGroups)
})

test('opening a book keeps the other books horizontal in their stack groups', () => {
  const group = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
  assert.deepEqual(expandShelfGroups([group], new Set(['b'])).map((part) => part.books.map((book) => book.id)), [['a'], ['b'], ['c', 'd']])
})

test('the last shelves share books more evenly when space allows', () => {
  const items = Array.from({ length: 6 }, (_, index) => ({ value: index, width: 50, gapBefore: 5 }))
  const rows = packShelfRows(items, 300, 50)
  assert.deepEqual(rows.map((row) => row.items.length), [3, 3])
  assert.deepEqual(rows.flatMap((row) => row.items.map((item) => item.value)), [0, 1, 2, 3, 4, 5])
  for (const row of rows) assert.ok(row.items.reduce((sum, item) => sum + item.width + item.gapBefore, 0) + 50 <= 300)
})
