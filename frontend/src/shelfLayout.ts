import type { Book } from './types'

export type ShelfBookLayout = {
  spineWidth: number
  coverWidth: number
  height: number
  lean: number
}
export type ShelfMotion = 'closed' | 'open' | 'moving'

type Point = { x: number; y: number }

export function numberFor(value: string) {
  return [...value].reduce((result, char) => ((result * 31) + char.charCodeAt(0)) >>> 0, 7)
}

/** Make varied but repeatable stacks without changing the user's chosen book order. */
export function groupBooksForShelf<T extends { id: string }>(books: T[]): T[][] {
  const groups: T[][] = []
  let index = 0
  let nextStack = 2 + numberFor(books[0]?.id ?? 'empty shelf') % 4

  while (index < books.length) {
    if (index >= nextStack && books.length - index >= 2) {
      const seed = numberFor(`stack:${books[index].id}`)
      const size = seed % 3 === 0 && books.length - index >= 3 ? 3 : 2
      groups.push(books.slice(index, index + size))
      index += size
      nextStack = index + 2 + numberFor(`gap:${books[index - 1].id}`) % 4
    } else {
      groups.push([books[index]])
      index += 1
    }
  }
  return groups
}

/** Shuffle decorations once for a collection, rather than on every render. */
export function shuffledForShelf<T>(values: readonly T[], key: string): T[] {
  const result = [...values]
  let seed = numberFor(key)
  for (let index = result.length - 1; index > 0; index--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const other = seed % (index + 1)
    ;[result[index], result[other]] = [result[other], result[index]]
  }
  return result
}

/** Candles and the dog always stand on the shelf itself. */
export function ornamentsCanGoOnStack(ornaments: readonly string[]) {
  return ornaments.every((ornament) => ornament !== 'greyhound' && !ornament.startsWith('candle'))
}

export function shelfDecorationPlacement(rowKey: string, itemCount: number, stackIndices: number[], stackRowOrder: number) {
  const seed = numberFor(`decoration:${rowKey}`)
  // Include both kinds of placement when several shelves contain stacks.
  const useStack = stackIndices.length > 0 && (stackRowOrder === 0 || (stackRowOrder > 1 && (seed >>> 3) % 2 === 0))
  const alignment = (['flex-start', 'center', 'flex-end'] as const)[numberFor(`align:${rowKey}`) % 3]
  return {
    stackIndex: useStack ? stackIndices[seed % stackIndices.length] : null,
    insertAt: numberFor(`position:${rowKey}`) % (itemCount + 1),
    alignment,
  }
}

/** Use a readable visual scale rather than the literal physical thickness of paper. */
export function spineWidthForPages(pageCount: number | null, compact: boolean) {
  const pages = pageCount !== null && Number.isFinite(pageCount) && pageCount > 0 ? pageCount : 300
  const bounded = Math.min(1100, Math.max(50, pages))
  const minimum = compact ? 32 : 38
  const range = compact ? 70 : 80
  return Math.round(minimum + (bounded - 50) / 1050 * range)
}

/** Give the title enough room, up to the space available on the shelf. */
export function spineWidthForTitle(baseWidth: number, titleWidth: number, maximum: number) {
  return Math.min(maximum, Math.max(baseWidth, titleWidth))
}

/** Scale exceptionally long titles only when widening the spine is not enough. */
export function spineTitleScale(titleWidth: number, spineWidth: number) {
  if (titleWidth <= spineWidth) return 1
  return Math.max(0.01, Math.min(1, (spineWidth - 16) / Math.max(1, titleWidth - 16)))
}

export function spineTitleSize(title: string, compact: boolean) {
  const base = compact ? 12 : 15
  const minimum = compact ? 9 : 10
  const extraCharacters = Math.max(0, [...title].length - 20)
  return Math.max(minimum, base - Math.floor(extraCharacters / 12))
}

export function horizontalBookHeight(pageCount: number | null, compact: boolean, bookId = '') {
  const variation = bookId ? numberFor(`thickness:${bookId}`) % 5 - 2 : 0
  return Math.max(24, Math.max(26, Math.round(spineWidthForPages(pageCount, compact) * (compact ? 0.48 : 0.45))) + variation)
}

export function horizontalTitleSize(title: string) {
  const length = [...title].length
  return length > 22 ? 9 : 10
}

export function horizontalBookWidth(book: Pick<Book, 'id' | 'title'>, compact: boolean) {
  const base = compact ? 104 : 132
  const variation = numberFor(`width:${book.id}`) % (compact ? 27 : 33)
  const extra = Math.min(compact ? 42 : 52, Math.max(0, [...book.title].length - 20) * 0.9)
  return Math.round(base + variation + extra)
}

export function horizontalStackBookWidths(books: Pick<Book, 'id' | 'title'>[], compact: boolean) {
  const widths = books.map((book) => horizontalBookWidth(book, compact))
  const difference = compact ? 14 : 18
  if (widths.length > 1 && Math.max(...widths) - Math.min(...widths) < difference) {
    const widest = Math.max(...widths)
    const other = widths.indexOf(widest) === 0 ? 1 : 0
    widths[other] = Math.max(compact ? 90 : 110, widest - difference)
  }
  return widths
}

export function horizontalStackWidth(books: Pick<Book, 'id' | 'title'>[], compact: boolean) {
  return Math.max(0, ...horizontalStackBookWidths(books, compact))
}

export function shelfBookLayout(book: Pick<Book, 'id' | 'page_count'>, index: number, compact: boolean): ShelfBookLayout {
  const number = numberFor(book.id)
  const height = (compact ? 160 : 205) + (number % (compact ? 55 : 75))
  const spineWidth = spineWidthForPages(book.page_count, compact)
  const lean = [-5, -5, 0, 4, 4, 0, -4, -4, 0, 5, 5, 0][index % 12]
  return { height, spineWidth, coverWidth: Math.round(height * 0.67), lean }
}

export type ShelfPackingItem<T> = { value: T; width: number; gapBefore: number }
export type PackedShelfRow<T> = { items: ShelfPackingItem<T>[]; hasOrnament: boolean }

/** Pack the books into shelves, leaving room for each row's ornament when possible. */
export function packShelfRows<T>(items: ShelfPackingItem<T>[], availableWidth: number, ornamentWidth: number | ((rowIndex: number) => number)): PackedShelfRow<T>[] {
  const rows: PackedShelfRow<T>[] = []
  const normalWidth = (rowIndex: number) => Math.max(1, availableWidth - (typeof ornamentWidth === 'function' ? ornamentWidth(rowIndex) : ornamentWidth))
  let row: ShelfPackingItem<T>[] = []
  let used = 0

  const flush = () => {
    if (row.length) rows.push({ items: row, hasOrnament: true })
    row = []
    used = 0
  }

  for (const item of items) {
    let gap = row.length ? item.gapBefore : 0
    if (row.length && used + gap + item.width > normalWidth(rows.length)) {
      flush()
      gap = 0
    }
    if (item.width > normalWidth(rows.length)) {
      rows.push({ items: [{ ...item, gapBefore: 0 }], hasOrnament: false })
      continue
    }
    row.push({ ...item, gapBefore: gap })
    used += gap + item.width
  }
  flush()

  // Avoid a mostly empty final shelf when books can be shared with the row above.
  const last = rows[rows.length - 1]
  const previous = rows[rows.length - 2]
  if (last?.hasOrnament && previous?.hasOrnament) {
    const originalGaps = new Map(items.map((item) => [item.value, item.gapBefore]))
    const rowWidth = (entries: ShelfPackingItem<T>[]) => entries.reduce((sum, entry) => sum + entry.width + entry.gapBefore, 0)
    while (previous.items.length > 1) {
      const moved = previous.items[previous.items.length - 1]
      const first = last.items[0]
      const joiningGap = originalGaps.get(first.value) ?? 0
      const oldPreviousWidth = rowWidth(previous.items)
      const oldLastWidth = rowWidth(last.items)
      const nextPreviousWidth = oldPreviousWidth - moved.width - moved.gapBefore
      const nextLastWidth = oldLastWidth + moved.width + joiningGap
      if (nextLastWidth > normalWidth(rows.length - 1) || Math.abs(nextPreviousWidth - nextLastWidth) >= Math.abs(oldPreviousWidth - oldLastWidth)) break
      previous.items.pop()
      last.items[0] = { ...first, gapBefore: joiningGap }
      last.items.unshift({ ...moved, gapBefore: 0 })
    }
  }
  return rows
}

/** Keep the turning cover inside the width reserved by the book's flex item. */
export function coverAngleFor(book: ShelfBookLayout, progress: number) {
  const width = book.spineWidth + (book.coverWidth - book.spineWidth) * progress
  const minimumAngle = Math.acos(Math.min(1, Math.max(0, width / book.coverWidth))) * 180 / Math.PI
  return Math.max(75 * (1 - progress), minimumAngle)
}

function footprint(book: ShelfBookLayout, progress: number) {
  const width = book.spineWidth + (book.coverWidth - book.spineWidth) * progress
  const angle = book.lean * (1 - progress) * Math.PI / 180
  const sin = Math.sin(angle), cos = Math.cos(angle)
  const rise = Math.abs(width * sin / 2) + 10 * progress
  const points = [[-width / 2, 0], [width / 2, 0], [width / 2, book.height], [-width / 2, book.height]]
    .map(([x, y]) => ({ x: x * cos + y * sin, y: -x * sin + y * cos + rise }))
  return { width, points }
}

function horizontalExtent(points: Point[], y: number) {
  const intersections: number[] = []
  for (let index = 0; index < points.length; index++) {
    const a = points[index], b = points[(index + 1) % points.length]
    if (y < Math.min(a.y, b.y) - 1e-7 || y > Math.max(a.y, b.y) + 1e-7) continue
    if (Math.abs(a.y - b.y) < 1e-7) {
      intersections.push(a.x, b.x)
    } else {
      intersections.push(a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y))
    }
  }
  return { left: Math.min(...intersections), right: Math.max(...intersections) }
}

function neededMargin(left: ShelfBookLayout, right: ShelfBookLayout, leftProgress: number, rightProgress: number) {
  const a = footprint(left, leftProgress), b = footprint(right, rightProgress)
  const bottom = Math.max(Math.min(...a.points.map((point) => point.y)), Math.min(...b.points.map((point) => point.y)))
  const top = Math.min(Math.max(...a.points.map((point) => point.y)), Math.max(...b.points.map((point) => point.y)))
  if (bottom > top) return 0
  const levels = [bottom, top, ...a.points.map((point) => point.y), ...b.points.map((point) => point.y)]
    .filter((y) => y >= bottom - 1e-7 && y <= top + 1e-7)
  const centerDistance = Math.max(...levels.map((y) => horizontalExtent(a.points, y).right - horizontalExtent(b.points, y).left))
  return centerDistance - (a.width + b.width) / 2
}

/** Extra flex spacing needed for two tilted books, including a small visual gap. */
export function spacingBetween(left: ShelfBookLayout, right: ShelfBookLayout, leftState: ShelfMotion, rightState: ShelfMotion) {
  const samples = [0, .125, .25, .375, .5, .625, .75, .875, 1]
  const progress = (state: ShelfMotion) => state === 'moving' ? samples : [state === 'open' ? 1 : 0]
  let margin = 0
  for (const leftProgress of progress(leftState)) {
    for (const rightProgress of progress(rightState)) {
      margin = Math.max(margin, neededMargin(left, right, leftProgress, rightProgress))
    }
  }
  return Math.ceil(margin + 1)
}
