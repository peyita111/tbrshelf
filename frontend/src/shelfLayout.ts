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

export function shelfBookLayout(book: Pick<Book, 'id' | 'page_count'>, index: number, compact: boolean): ShelfBookLayout {
  const number = numberFor(book.id)
  const height = (compact ? 205 : 265) + (number % (compact ? 58 : 95))
  const spineWidth = Math.round(Math.max(compact ? 43 : 52, Math.min(compact ? 76 : 92, (compact ? 36 : 42) + (book.page_count ?? 260) / 17)))
  const lean = [-5, -5, 0, 4, 4, 0, -4, -4, 0, 5, 5, 0][index % 12]
  return { height, spineWidth, coverWidth: Math.round(height * 0.67), lean }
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
