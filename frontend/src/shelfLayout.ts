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

/** Open stacked books within their existing row, retaining their original order. */
export function expandShelfGroups<T extends { id: string }>(groups: T[][], openIds: ReadonlySet<string>) {
  return groups.flatMap((books, baseIndex) => {
    if (books.length < 2 || !books.some((book) => openIds.has(book.id))) return [{ books, baseIndex }]
    const parts: { books: T[]; baseIndex: number }[] = []
    let resting: T[] = []
    for (const book of books) {
      if (openIds.has(book.id)) {
        if (resting.length) { parts.push({ books: resting, baseIndex }); resting = [] }
        parts.push({ books: [book], baseIndex })
      } else resting.push(book)
    }
    if (resting.length) parts.push({ books: resting, baseIndex })
    return parts
  })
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

export type ShelfDecorationRow = { bookCount: number; usedWidth: number; stackIndices: number[] }
export type ShelfDecorationOption = { name: string; width: number; canStack: boolean }
export type ShelfDecorationPlan = { name: string; width: number; stackIndex: number | null } | null

/** Pick a changing selection without adding shelves or crowding out books. */
export function planShelfDecorations(rows: ShelfDecorationRow[], availableWidth: number, options: ShelfDecorationOption[], seed: string): ShelfDecorationPlan[] {
  const plans: ShelfDecorationPlan[] = rows.map(() => null)
  const totalBooks = rows.reduce((total, row) => total + row.bookCount, 0)
  const eligible = rows.flatMap((row, index) => row.bookCount >= 3 ? [index] : [])
  if (totalBooks < 4 || !eligible.length || !options.length) return plans

  const budget = Math.min(Math.floor(totalBooks / 4), Math.ceil(eligible.length * .65), options.length > 1 ? options.length - 1 : options.length)
  const usedNames = new Set<string>()
  for (const rowIndex of shuffledForShelf(eligible, `${seed}:rows`)) {
    if (usedNames.size >= budget) break
    const row = rows[rowIndex]
    const choices = shuffledForShelf(options, `${seed}:row:${rowIndex}`)
    for (const option of choices) {
      if (usedNames.has(option.name)) continue
      const canStand = row.usedWidth + option.width <= availableWidth
      const canStack = option.canStack && row.stackIndices.length > 0
      if (!canStand && !canStack) continue
      const useStack = canStack && (!canStand || numberFor(`${seed}:stack:${rowIndex}:${option.name}`) % 2 === 0)
      const stackIndex = useStack ? row.stackIndices[numberFor(`${seed}:stack-index:${rowIndex}`) % row.stackIndices.length] : null
      plans[rowIndex] = { name: option.name, width: option.width, stackIndex }
      usedNames.add(option.name)
      break
    }
  }
  return plans
}

export type ShelfStackDecoration = { name: string; stackIndex: number }

/** Decorate a varied selection of stacks as well as the gaps between books. */
export function planStackDecorations(
  rows: readonly { stackIndices: readonly number[] }[], bookCount: number,
  options: readonly ShelfDecorationOption[], reservedNames: readonly string[], seed: string,
): ShelfStackDecoration[][] {
  const plans: ShelfStackDecoration[][] = rows.map(() => [])
  if (bookCount < 4) return plans
  const positions = rows.flatMap((row, rowIndex) => row.stackIndices.map((stackIndex) => ({ rowIndex, stackIndex })))
  const reserved = new Set(reservedNames)
  const available = shuffledForShelf(options.filter((option) => option.canStack && !reserved.has(option.name)), `${seed}:stack-options`)
  const budget = Math.min(Math.floor(bookCount / 3), Math.ceil(positions.length * .8), available.length)
  const chosen = shuffledForShelf(positions, `${seed}:stack-positions`).slice(0, budget)
  chosen.forEach(({ rowIndex, stackIndex }, index) => plans[rowIndex].push({ name: available[index].name, stackIndex }))
  return plans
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
  return Math.max(24, spineWidthForPages(pageCount, compact) + variation)
}

export function horizontalTitleSize(title: string, compact: boolean) {
  return Math.max(compact ? 9 : 10, spineTitleSize(title, compact) - 1)
}

export function horizontalBookWidth(book: Pick<Book, 'id' | 'title'>, compact: boolean) {
  const height = uprightBookHeight(book.id, compact)
  const titleRoom = Math.min(compact ? 14 : 18, Math.max(0, [...book.title].length - 30) * 0.3)
  return height + Math.round(titleRoom)
}

export function horizontalStackBookWidths(books: Pick<Book, 'id' | 'title'>[], compact: boolean) {
  return books.map((book) => horizontalBookWidth(book, compact))
}

/** Keep the widest books at the bottom while preserving their real dimensions. */
export function pyramidStack<T>(books: T[], widths: number[], thicknesses: number[]) {
  return books.map((book, index) => ({ book, width: widths[index], thickness: thicknesses[index], index }))
    .sort((left, right) => left.width - right.width || left.index - right.index)
}

/** Small objects sit over upright spines without taking a book's shelf space. */
export function planForegroundDecorations(
  rows: readonly { uprightIndices: readonly number[] }[], bookCount: number,
  names: readonly string[], seed: string,
) {
  const plans: ({ name: string; itemIndex: number } | null)[] = rows.map(() => null)
  const eligible = rows.flatMap((row, index) => row.uprightIndices.length ? [index] : [])
  if (bookCount < 4 || !eligible.length || !names.length) return plans
  const orderedNames = [...(names.includes('yarn') ? ['yarn'] : []), ...shuffledForShelf(names.filter((name) => name !== 'yarn'), `${seed}:foreground-names`)]
  const rowOrder = shuffledForShelf(eligible, `${seed}:foreground-rows`)
  const count = Math.min(rowOrder.length, orderedNames.length, Math.max(1, Math.floor(bookCount / 5)))
  rowOrder.slice(0, count).forEach((rowIndex, index) => {
    const choices = rows[rowIndex].uprightIndices
    plans[rowIndex] = { name: orderedNames[index], itemIndex: choices[numberFor(`${seed}:foreground-item:${rowIndex}`) % choices.length] }
  })
  return plans
}

export function horizontalStackWidth(books: Pick<Book, 'id' | 'title'>[], compact: boolean) {
  return Math.max(0, ...horizontalStackBookWidths(books, compact))
}

function uprightBookHeight(bookId: string, compact: boolean) {
  return (compact ? 160 : 205) + (numberFor(bookId) % (compact ? 55 : 75))
}

export function shelfBookLayout(book: Pick<Book, 'id' | 'page_count'>, index: number, compact: boolean): ShelfBookLayout {
  const height = uprightBookHeight(book.id, compact)
  const spineWidth = spineWidthForPages(book.page_count, compact)
  const lean = [-5, -5, 0, 4, 4, 0, -4, -4, 0, 5, 5, 0][index % 12]
  return { height, spineWidth, coverWidth: Math.round(height * 0.67), lean }
}

export type ShelfPackingItem<T> = { value: T; width: number; gapBefore: number }
export type PackedShelfRow<T> = { items: ShelfPackingItem<T>[]; hasOrnament: boolean }

/** Pack books into shelves, optionally reserving room for an ornament. */
export function packShelfRows<T>(items: ShelfPackingItem<T>[], availableWidth: number, ornamentWidth: number | ((rowIndex: number) => number)): PackedShelfRow<T>[] {
  const rows: PackedShelfRow<T>[] = []
  const reservedWidth = (rowIndex: number) => typeof ornamentWidth === 'function' ? ornamentWidth(rowIndex) : ornamentWidth
  const normalWidth = (rowIndex: number) => Math.max(1, availableWidth - reservedWidth(rowIndex))
  let row: ShelfPackingItem<T>[] = []
  let used = 0

  const flush = () => {
    if (row.length) rows.push({ items: row, hasOrnament: reservedWidth(rows.length) > 0 })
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
  if (last && previous && (last.hasOrnament || reservedWidth(rows.length - 1) === 0) && (previous.hasOrnament || reservedWidth(rows.length - 2) === 0)) {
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

export type ShelfGapDecoration = { name: string; width: number; insertAt: number }

/** Reserve room for a varied selection of small trinkets between neighboring units. */
export function packShelfRowsWithGapDecorations<T>(
  items: ShelfPackingItem<T>[], availableWidth: number, bookCount: number,
  options: readonly { name: string; width: number }[], seed: string,
) {
  const originalRows = packShelfRows(items, availableWidth, 0)
  const eligible = originalRows.flatMap((row, index) => row.items.length >= 2 ? [index] : [])
  const budget = bookCount >= 4 ? Math.min(Math.floor(bookCount / 4), Math.ceil(eligible.length * .65), options.length) : 0
  const usedNames = new Set<string>()
  const rows: PackedShelfRow<T>[] = []
  const selected: ({ name: string; width: number } | null)[] = []
  let offset = 0
  while (offset < items.length) {
    const rowIndex = rows.length
    const first = items[offset]
    const second = items[offset + 1]
    const useGap = usedNames.size < budget && second && (usedNames.size === 0 || numberFor(`${seed}:gap-row:${rowIndex}`) % 3 !== 0)
    const minimumBooksWidth = second ? first.width + second.width + second.gapBefore : Infinity
    const option = useGap ? shuffledForShelf(options, `${seed}:gap-option:${rowIndex}`).find((choice) =>
      !usedNames.has(choice.name) && minimumBooksWidth + choice.width <= availableWidth,
    ) ?? null : null
    const capacity = availableWidth - (option?.width ?? 0)
    const row: ShelfPackingItem<T>[] = []
    let used = 0
    while (offset < items.length) {
      const item = items[offset]
      const gapBefore = row.length ? item.gapBefore : 0
      if (row.length && used + gapBefore + item.width > capacity) break
      row.push({ ...item, gapBefore })
      used += item.width + gapBefore
      offset++
    }
    rows.push({ items: row, hasOrnament: Boolean(option) })
    selected.push(option)
    if (option) usedNames.add(option.name)
  }

  // Balance the final two rows without moving a decoration to an edge.
  const previous = rows[rows.length - 2], last = rows[rows.length - 1]
  if (previous && last) {
    const previousDecoration = selected[rows.length - 2], lastDecoration = selected[rows.length - 1]
    const originalGaps = new Map(items.map((item) => [item.value, item.gapBefore]))
    const width = (row: ShelfPackingItem<T>[]) => row.reduce((sum, item) => sum + item.width + item.gapBefore, 0)
    while (previous.items.length > (previousDecoration ? 2 : 1)) {
      const moved = previous.items[previous.items.length - 1], first = last.items[0]
      const joiningGap = originalGaps.get(first.value) ?? 0
      const beforePrevious = width(previous.items), beforeLast = width(last.items)
      const afterPrevious = beforePrevious - moved.width - moved.gapBefore
      const afterLast = beforeLast + moved.width + joiningGap
      if (afterLast + (lastDecoration?.width ?? 0) > availableWidth || Math.abs(afterPrevious - afterLast) >= Math.abs(beforePrevious - beforeLast)) break
      previous.items.pop()
      last.items[0] = { ...first, gapBefore: joiningGap }
      last.items.unshift({ ...moved, gapBefore: 0 })
    }
  }
  const decorations = rows.map((row, index): ShelfGapDecoration | null => {
    const option = selected[index]
    if (!option) return null
    return { ...option, insertAt: 1 + numberFor(`${seed}:gap-position:${index}:${option.name}`) % (row.items.length - 1) }
  })
  return { rows, decorations }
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
