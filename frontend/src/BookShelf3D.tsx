import { MathUtils } from 'three'
import { api } from './api'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { paletteForCover } from './coverPalette'
import type { BookPalette } from './coverPalette'
import { paletteForColor } from './spineColor'
import { coverAngleFor, expandShelfGroups, groupBooksForShelf, horizontalBookHeight, horizontalStackBookWidths, horizontalTitleSize, numberFor, ornamentsCanGoOnStack, packShelfRows, planForegroundDecorations, planShelfDecorations, planStackDecorations, pyramidStack, shelfBookLayout, shelfDecorationPlacement, spacingBetween, spineTitleScale, spineTitleSize, spineWidthForTitle } from './shelfLayout'
import type { ShelfBookLayout, ShelfMotion } from './shelfLayout'
import type { Book } from './types'

const palettes = [
  { cover: '#6b3542', ink: '#f8ead6', accent: '#d6ae87' },
  { cover: '#52674c', ink: '#f7f1df', accent: '#d1ba83' },
  { cover: '#c36b4b', ink: '#fff4e7', accent: '#f1d1ad' },
  { cover: '#293e51', ink: '#f7efdc', accent: '#c5a773' },
  { cover: '#d0b37c', ink: '#3d342c', accent: '#725b43' },
  { cover: '#7e545e', ink: '#fff1e7', accent: '#e9c4b1' },
  { cover: '#4c5952', ink: '#f6f0de', accent: '#e0c5a0' },
  { cover: '#b88b87', ink: '#342725', accent: '#f3dad1' },
]

function useBookPalette(book: Book, elementRef: RefObject<HTMLElement | null>) {
  const [coverPalette, setCoverPalette] = useState<BookPalette | null>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const element = elementRef.current
    if (!element || typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect() }
    }, { rootMargin: '350px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [elementRef])
  useEffect(() => {
    let current = true
    setCoverPalette(null)
    if (visible && book.cover_url && !book.spine_color) {
      void paletteForCover(book.cover_url, book.id).then((result) => {
        if (current) setCoverPalette(result)
      })
    }
    return () => { current = false }
  }, [book.cover_url, book.id, book.spine_color, visible])
  return paletteForColor(book.spine_color) ?? coverPalette ?? palettes[numberFor(book.id) % palettes.length]
}

function ShelfBook({ book, layout, compact, titleWidth, selected, reducedMotion, onSelect, onSettled, onTitleWidth }: {
  book: Book
  layout: ShelfBookLayout
  compact: boolean
  titleWidth: number
  selected: boolean
  reducedMotion: boolean
  onSelect: () => void
  onSettled: (id: string) => void
  onTitleWidth: (id: string, width: number) => void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const titleRef = useRef<HTMLSpanElement>(null)
  const progress = useRef(0)
  const [brokenSpine, setBrokenSpine] = useState(false)
  const [brokenCover, setBrokenCover] = useState(false)
  const palette = useBookPalette(book, buttonRef)
  const { height, spineWidth, coverWidth, lean } = layout

  useLayoutEffect(() => {
    const title = titleRef.current
    const face = title?.parentElement
    if (!title || !face) {
      onTitleWidth(book.id, 0)
      return
    }
    let active = true
    const measure = () => {
      if (!active) return
      const style = window.getComputedStyle(face)
      const inset = ['padding-left', 'padding-right', 'border-left-width', 'border-right-width']
        .reduce((sum, property) => sum + (parseFloat(style.getPropertyValue(property)) || 0), 4)
      onTitleWidth(book.id, Math.ceil(Math.max(title.offsetWidth, title.scrollWidth) + inset))
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(title)
    window.addEventListener('resize', measure)
    void document.fonts?.ready.then(measure)
    return () => {
      active = false
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [book.id, book.title, book.spine_image, book.spine_color, brokenSpine, height, onTitleWidth])

  useEffect(() => setBrokenSpine(false), [book.spine_image])
  useEffect(() => setBrokenCover(false), [book.cover_url])
  useEffect(() => {
    const element = buttonRef.current
    if (!element) return
    let frame = 0
    let previous = 0
    const target = selected ? 1 : 0
    const draw = (time: number) => {
      const delta = previous ? Math.min((time - previous) / 1000, 0.05) : 1 / 60
      previous = time
      progress.current = reducedMotion ? target : MathUtils.damp(progress.current, target, 11, delta)
      if (Math.abs(progress.current - target) < 0.002) progress.current = target
      const value = progress.current
      const width = MathUtils.lerp(spineWidth, coverWidth, value)
      const angle = MathUtils.lerp(lean, 0, value)
      element.style.width = `${width}px`
      element.style.setProperty('--spine-angle', `${-90 * value}deg`)
      element.style.setProperty('--cover-angle', `${coverAngleFor(layout, value)}deg`)
      element.style.setProperty('--cover-opacity', `${MathUtils.clamp((value - 0.2) / 0.6, 0, 1)}`)
      element.style.setProperty('--lift', `${-10 * value}px`)
      element.style.setProperty('--lean', `${angle}deg`)
      element.style.setProperty('--lean-rise', `${-Math.abs(width * Math.sin(angle * Math.PI / 180) / 2)}px`)
      if (value !== target) frame = requestAnimationFrame(draw)
      else onSettled(book.id)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [selected, reducedMotion, spineWidth, coverWidth, lean, onSettled, book.id])

  const styles = {
    '--spine-width': `${spineWidth}px`,
    '--cover-width': `${coverWidth}px`,
    '--book-height': `${height}px`,
    '--book-color': palette.cover,
    '--book-ink': palette.ink,
    '--book-accent': palette.accent,
    '--spine-title-size': `${spineTitleSize(book.title, compact)}px`,
    '--spine-title-scale': spineTitleScale(titleWidth, spineWidth),
    '--base-lean': `${lean}deg`,
    '--base-rise': `${-Math.abs(spineWidth * Math.sin(lean * Math.PI / 180) / 2)}px`,
  } as CSSProperties

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`shelf-book${selected ? ' selected' : ''}`}
      style={styles}
      onClick={onSelect}
      aria-label={`${book.title}${book.authors.length ? ` by ${book.authors.join(', ')}` : ''}`}
      aria-pressed={selected}
      title={book.title}
      data-book-id={book.id}
    >
      <span className="spine-face" aria-hidden="true">
        {book.spine_image && !book.spine_color && !brokenSpine ? (
          <img src={book.spine_image} alt="" onError={() => setBrokenSpine(true)} />
        ) : (
          <>
            <span className="spine-ornament">✳</span>
            <span ref={titleRef} className="spine-title">{book.title}</span>
            <span className="spine-author">{book.authors[0] || 'TBR SHELF'}</span>
            <span className="spine-rule" />
          </>
        )}
      </span>
      <span className="cover-face" aria-hidden="true">
        {book.cover_url && !brokenCover ? (
          <img src={api.coverUrl(book.cover_url)} alt="" loading="lazy" onError={() => setBrokenCover(true)} />
        ) : (
          <span className="cover-fallback"><span>✳</span><strong>{book.title}</strong><small>{book.authors[0] || 'A story for later'}</small></span>
        )}
      </span>
    </button>
  )
}

function InlineDetails({ children, width }: { children: ReactNode; width: number }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [hasMore, setHasMore] = useState(false)

  useEffect(() => {
    const content = containerRef.current?.querySelector<HTMLElement>('.book-details')
    if (!content) return
    let active = true
    const update = () => {
      if (active) setHasMore(content.scrollHeight - content.scrollTop - content.clientHeight > 4)
    }
    content.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(content)
    const frame = requestAnimationFrame(update)
    void document.fonts?.ready.then(update)
    return () => {
      active = false
      cancelAnimationFrame(frame)
      content.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      observer?.disconnect()
    }
  }, [children])

  return <div ref={containerRef} className="shelf-inline-details" style={{ width, '--details-width': `${width}px` } as CSSProperties}>{children}<p className="details-scroll-hint" aria-hidden="true">{hasMore ? 'Scroll for full details ↓' : '\u00a0'}</p></div>
}

function HorizontalBook({ book, compact, width, thickness, onSelect }: { book: Book; compact: boolean; width: number; thickness: number; onSelect: () => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const palette = useBookPalette(book, buttonRef)
  const style = {
    '--book-color': palette.cover,
    '--book-ink': palette.ink,
    '--book-accent': palette.accent,
    '--stack-thickness': `${thickness}px`,
    '--stack-width': `${width}px`,
    '--stack-title-size': `${horizontalTitleSize(book.title, compact)}px`,
    alignSelf: 'center',
  } as CSSProperties
  return <button ref={buttonRef} type="button" className="stack-book" style={style} onClick={onSelect}
    aria-label={`${book.title}${book.authors.length ? ` by ${book.authors.join(', ')}` : ''}`}
    aria-pressed={false} title={book.title} data-book-id={book.id}>
    <span aria-hidden="true">✳</span><span className="stack-book-title">{book.title}</span>
  </button>
}

const ornamentNames = [
  'candle-blue', 'greyhound', 'candle', 'apple', 'candle-pink', 'candle-arch',
  'ladybug', 'star', 'caterpillar', 'mushrooms', 'die', 'yarn', 'kettle', 'bird-stamp', 'pen',
  'orchid', 'hummingbird-vase', 'plant-spotted',
] as const
const smallOrnaments = new Set<string>(['apple', 'ladybug', 'star', 'caterpillar', 'mushrooms', 'die', 'yarn', 'bird-stamp', 'pen'])

function ornamentWidth(name: string, compact: boolean) {
  if (name === 'orchid' || name === 'plant-spotted') return compact ? 150 : 190
  if (name === 'greyhound') return compact ? 150 : 170
  if (name === 'hummingbird-vase') return compact ? 140 : 160
  if (name === 'kettle' || name === 'pen') return compact ? 125 : 145
  if (name === 'candle-arch') return compact ? 132 : 155
  if (name.startsWith('candle')) return compact ? 95 : 115
  if (name === 'mushrooms') return compact ? 116 : 138
  if (name === 'caterpillar') return compact ? 110 : 130
  if (name === 'ladybug') return compact ? 72 : 86
  if (name === 'yarn') return compact ? 130 : 155
  if (name === 'die' || name === 'bird-stamp') return compact ? 90 : 110
  return compact ? 100 : 120
}

function ShelfForegroundOrnament({ name, compact, lazy }: { name: string; compact: boolean; lazy: boolean }) {
  return <span className={`shelf-foreground-ornament shelf-foreground-ornament--${name}`} style={{ width: ornamentWidth(name, compact) }} aria-hidden="true">
    {name === 'pen' ? <ShelfPen length={ornamentWidth(name, compact)} lazy={lazy} /> : <img src={`/trinkets/${name}.png`} alt="" loading={lazy ? 'lazy' : 'eager'} />}
  </span>
}

function ShelfPen({ length, lazy }: { length: number; lazy: boolean }) {
  return <span className="shelf-pen" style={{ '--pen-length': `${length}px` } as CSSProperties}>
    <img src="/trinkets/pen.png" alt="" loading={lazy ? 'lazy' : 'eager'} />
  </span>
}

function ShelfOrnament({ ornaments, width, onStack, lazy }: { ornaments: readonly string[]; width: number; onStack: boolean; lazy: boolean }) {
  const small = ornaments.every((ornament) => smallOrnaments.has(ornament))
  const availableWidth = width - (onStack ? 16 : small ? 18 : 44) - 4 * (ornaments.length - 1)
  const weightFor = (ornament: string) => ornament === 'greyhound' ? 4 : ornament === 'orchid' || ornament === 'hummingbird-vase' ? 3 : ornament.startsWith('candle') ? 2 : ornament === 'mushrooms' ? 1.5 : 1
  const totalWeight = ornaments.reduce((total, ornament) => total + weightFor(ornament), 0)
  return <div className={`shelf-ornament${onStack ? ' shelf-ornament--on-stack' : ''}${small ? ' shelf-ornament--small' : ''}`} style={{ width }} aria-hidden="true">
    {ornaments.map((ornament, index) => ornament === 'pen'
      ? <ShelfPen key={`${ornament}-${index}`} length={Math.max(1, Math.min(145, availableWidth))} lazy={lazy} />
      : <img key={`${ornament}-${index}`} className={`shelf-ornament--${ornament}`} src={`/trinkets/${ornament}.png`} style={{ maxWidth: Math.floor(availableWidth * weightFor(ornament) / totalWeight) }} alt="" loading={lazy ? 'lazy' : 'eager'} />)}
  </div>
}

type ShelfUnit =
  | { kind: 'book'; book: Book; layout: ShelfBookLayout; selected: boolean; width: number; detailsWidth: number }
  | { kind: 'stack'; books: Book[]; widths: number[]; thicknesses: number[]; width: number }

export default function BookShelf3D({ books, selectedId, details, expandedSynopsis, onSelect }: {
  books: Book[]
  selectedId: string | null
  details: ReactNode
  expandedSynopsis?: ReactNode
  onSelect: (book: Book) => void
}) {
  const shelvesRef = useRef<HTMLDivElement>(null)
  const previousSelectedId = useRef(selectedId)
  const [movingIds, setMovingIds] = useState<Set<string>>(() => new Set())
  const [titleWidths, setTitleWidths] = useState<Record<string, number>>({})
  const [shelfWidth, setShelfWidth] = useState(0)
  const [decorationSeed] = useState(() => Math.random().toString(36).slice(2))
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 600px)').matches)
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  useLayoutEffect(() => {
    const element = shelvesRef.current
    if (!element) return
    const measure = () => setShelfWidth(element.clientWidth)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(element)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  const availableWidth = Math.max(220, (shelfWidth || Math.min(window.innerWidth - 36, 1100)) - (compact ? 44 : 52))
  const maxSpineWidth = Math.max(48, Math.min(compact ? 165 : 190, availableWidth - 24))
  const layouts = books.map((book, index) => {
    const layout = shelfBookLayout(book, index, compact)
    const spineWidth = spineWidthForTitle(layout.spineWidth, titleWidths[book.id] ?? 0, maxSpineWidth)
    const coverWidth = Math.min(layout.coverWidth, availableWidth - 152)
    return { ...layout, spineWidth, coverWidth }
  })

  const updateTitleWidth = useCallback((id: string, width: number) => {
    setTitleWidths((current) => current[id] === width ? current : { ...current, [id]: width })
  }, [])

  useLayoutEffect(() => {
    const previous = previousSelectedId.current
    previousSelectedId.current = selectedId
    if (previous !== selectedId) {
      const changed = [previous, selectedId].filter((id): id is string => Boolean(id) && books.some((book) => book.id === id))
      if (changed.length) setMovingIds((current) => {
        const next = new Set(current)
        changed.forEach((id) => next.add(id))
        return next
      })
    }
  }, [books, selectedId])

  const finishMoving = useCallback((id: string) => {
    setMovingIds((current) => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }, [])

  useEffect(() => {
    const size = window.matchMedia('(max-width: 600px)')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => { setCompact(size.matches); setReducedMotion(motion.matches) }
    size.addEventListener('change', update)
    motion.addEventListener('change', update)
    return () => { size.removeEventListener('change', update); motion.removeEventListener('change', update) }
  }, [])

  useEffect(() => {
    const container = shelvesRef.current
    if (!container || !selectedId) return
    const item = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-book-id]'))
      .find((element) => element.dataset.bookId === selectedId)
    if (!item) return
    const timer = window.setTimeout(() => {
      const group = item.closest<HTMLElement>('.shelf-book-group') ?? item
      group.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' })
    }, reducedMotion ? 0 : 460)
    return () => window.clearTimeout(timer)
  }, [selectedId, reducedMotion, compact, books.length])

  const isMoving = (id: string) => movingIds.has(id) || (previousSelectedId.current === id && selectedId !== id)
  const motion = (id: string): ShelfMotion => isMoving(id) ? 'moving' : id === selectedId ? 'open' : 'closed'
  const makeBookUnit = (book: Book, layout: ShelfBookLayout, closed = false): ShelfUnit => {
    const selected = !closed && book.id === selectedId
    const detailsWidth = Math.max(120, Math.min(compact ? 230 : 360, availableWidth - layout.coverWidth - 12))
    const width = selected && details
      ? layout.coverWidth + 12 + detailsWidth
      : !closed && isMoving(book.id) ? Math.max(layout.spineWidth, layout.coverWidth) : layout.spineWidth
    return { kind: 'book', book, layout, selected, width, detailsWidth }
  }
  const layoutsById = new Map(books.map((book, index) => [book.id, layouts[index]]))
  const units: ShelfUnit[] = []
  let bookIndex = 0
  for (const group of groupBooksForShelf(books)) {
    if (group.length > 1) {
      const widths = horizontalStackBookWidths(group, compact).map((width) => Math.min(availableWidth, width))
      const thicknesses = group.map((book, index) => Math.max(horizontalBookHeight(book.page_count, compact, book.id), layouts[bookIndex + index].spineWidth))
      const ordered = pyramidStack(group, widths, thicknesses)
      units.push({ kind: 'stack', books: ordered.map((item) => item.book), widths: ordered.map((item) => item.width), thicknesses: ordered.map((item) => item.thickness), width: Math.max(...widths) })
      bookIndex += group.length
      continue
    }
    for (const book of group) {
      units.push(makeBookUnit(book, layouts[bookIndex], true))
      bookIndex += 1
    }
  }

  const leanAllowance = (unit: ShelfUnit) => unit.kind === 'book'
    ? Math.ceil(unit.layout.height * Math.abs(Math.sin(unit.layout.lean * Math.PI / 180))) : 0
  const gapBetween = (previous: ShelfUnit | undefined, unit: ShelfUnit, closed: boolean) => {
    if (!previous) return 0
    return previous.kind === 'book' && unit.kind === 'book' && !previous.selected
      ? spacingBetween(previous.layout, unit.layout, closed ? 'closed' : motion(previous.book.id), closed ? 'closed' : motion(unit.book.id))
      : 8 + leanAllowance(previous) + leanAllowance(unit)
  }
  const entries = units.map((unit, index) => ({ value: unit, width: unit.width, gapBefore: gapBetween(units[index - 1], unit, true) }))
  const rows = packShelfRows(entries, availableWidth, 0)
  const decorationRows = rows.map((row) => ({
    bookCount: row.items.reduce((count, { value }) => count + (value.kind === 'stack' ? value.books.length : 1), 0),
    usedWidth: row.items.reduce((width, item) => width + item.width + item.gapBefore, 0),
    stackIndices: row.items.flatMap(({ value }, index) => value.kind === 'stack' ? [index] : []),
  }))
  const decorationOptions = ornamentNames.filter((name) => !smallOrnaments.has(name)).map((name) => ({ name, width: ornamentWidth(name, compact), canStack: ornamentsCanGoOnStack([name]) }))
  const decorations = planShelfDecorations(decorationRows, availableWidth, decorationOptions, decorationSeed)
  const kettle = decorationOptions.find((item) => item.name === 'kettle')
  if (books.length >= 4 && kettle) {
    const roomiest = decorationRows.map((row, index) => ({ index, spare: availableWidth - row.usedWidth, row }))
      .filter(({ row, spare }) => row.bookCount >= 2 && spare >= kettle.width).sort((a, b) => b.spare - a.spare)[0]
    if (roomiest) {
      decorations.forEach((item, index) => { if (item?.name === 'kettle') decorations[index] = null })
      decorations[roomiest.index] = { name: 'kettle', width: kettle.width, stackIndex: null }
    } else if (!decorations.some((item) => item?.name === 'kettle')) {
      const stackRow = decorationRows.findIndex((row) => row.stackIndices.length > 0)
      if (stackRow >= 0) decorations[stackRow] = { name: 'kettle', width: kettle.width, stackIndex: decorationRows[stackRow].stackIndices[0] }
    }
  }
  const foreground = planForegroundDecorations(rows.map((row) => ({ uprightIndices: row.items.flatMap(({ value }, index) => value.kind === 'book' ? [index] : []) })), books.length, ornamentNames.filter((name) => smallOrnaments.has(name)), decorationSeed)
  const reservedNames = [...foreground.flatMap((item) => item ? [item.name] : []), ...decorations.flatMap((item) => item ? [item.name] : [])]
  const stackRows = decorationRows.map((row, index) => ({ stackIndices: row.stackIndices.filter((stackIndex) => decorations[index]?.stackIndex !== stackIndex) }))
  const stackOptions = ornamentNames.map((name) => ({ name, width: ornamentWidth(name, compact), canStack: ornamentsCanGoOnStack([name]) }))
  const stackDecorations = planStackDecorations(stackRows, books.length, stackOptions, reservedNames, decorationSeed)
  const openIds = new Set(books.filter((book) => book.id === selectedId || isMoving(book.id)).map((book) => book.id))

  return (
    <div ref={shelvesRef} className="shelf-rows" aria-label="Books on your shelf">
      {rows.map((row, rowIndex) => {
        const ornament = decorations[rowIndex]
        const frontOrnament = foreground[rowIndex]
        const first = row.items[0].value
        const rowKey = first.kind === 'book' ? first.book.id : first.books[0].id
        const placement = shelfDecorationPlacement(`${decorationSeed}:${rowKey}`, row.items.length, [], -1)
        const decoration = (width: number, onStack: boolean) => ornament && <ShelfOrnament ornaments={[ornament.name]} width={width} onStack={onStack} lazy={rowIndex > 1} />
        // Pack the closed shelf first. Opening a book only expands its own row,
        // so its neighbors never jump to another shelf during the animation.
        const displayUnits = expandShelfGroups(row.items.map(({ value }) => value.kind === 'book' ? [value.book] : value.books), openIds).map(({ books: group, baseIndex }) => {
          const value = row.items[baseIndex].value
          let unit: ShelfUnit
          if (value.kind === 'stack' && !group.some((book) => openIds.has(book.id))) {
            const indices = group.map((book) => value.books.findIndex((item) => item.id === book.id))
            const widths = indices.map((index) => value.widths[index])
            unit = { kind: 'stack', books: group, widths, thicknesses: indices.map((index) => value.thicknesses[index]), width: Math.max(...widths) }
          } else unit = group.length === 1 ? makeBookUnit(group[0], layoutsById.get(group[0].id)!) : value
          return { unit, baseIndex }
        })
        const scrollable = displayUnits.some(({ unit }) => unit.kind === 'book' && (unit.selected || isMoving(unit.book.id)))
        const items = displayUnits.map(({ unit, baseIndex }, index) => {
          const previous = displayUnits[index - 1]
          const spacing = gapBetween(previous?.unit, unit, false)
          const gapBefore = spacing
          const isFirstStack = displayUnits.findIndex((item) => item.baseIndex === baseIndex && item.unit.kind === 'stack') === index
          const stackOrnament = isFirstStack ? stackDecorations[rowIndex].find((item) => item.stackIndex === baseIndex) : undefined
          return unit.kind === 'stack'
          ? <div className="shelf-stack" key={unit.books[0].id} style={{ width: unit.width, marginLeft: gapBefore }}>
              {isFirstStack && ornament?.stackIndex === baseIndex && decoration(unit.width, true)}
              {stackOrnament && <ShelfOrnament ornaments={[stackOrnament.name]} width={unit.width} onStack lazy={rowIndex > 1} />}
              {unit.books.map((book, index) => <HorizontalBook key={book.id} book={book} compact={compact} width={unit.widths[index]} thickness={unit.thicknesses[index]} onSelect={() => onSelect(book)} />)}
            </div>
          : <div className="shelf-book-group" key={unit.book.id} style={{ width: unit.width, marginLeft: gapBefore }}>
              <ShelfBook book={unit.book} layout={unit.layout} compact={compact} titleWidth={titleWidths[unit.book.id] ?? 0} selected={unit.selected} reducedMotion={reducedMotion} onSelect={() => onSelect(unit.book)} onSettled={finishMoving} onTitleWidth={updateTitleWidth} />
              {frontOrnament && frontOrnament.itemIndex === baseIndex && !scrollable && <ShelfForegroundOrnament name={frontOrnament.name} compact={compact} lazy={rowIndex > 1} />}
              {unit.selected && details && <InlineDetails width={unit.detailsWidth}>{details}</InlineDetails>}
            </div>
        })
        if (ornament && ornament.stackIndex === null) {
          const insertAt = ornament.name === 'kettle' ? row.items.length : placement.insertAt
          const position = displayUnits.findIndex(({ baseIndex }) => baseIndex >= insertAt)
          items.splice(position < 0 ? items.length : position, 0, <div key="ornament">{decoration(ornament.width, false)}</div>)
        }
        return <Fragment key={rowKey}><div className={`shelf-row${scrollable ? ' shelf-row--scrollable' : ''}`}>
          <div className="shelf-row-viewport" role={scrollable ? 'region' : undefined} tabIndex={scrollable ? 0 : undefined} aria-label={scrollable ? 'Scroll to see the open book and its shelf' : undefined}>
            <div className="shelf-row-content" style={{ justifyContent: 'flex-start' }}>
              {items}
            </div>
          </div>
        </div>{compact && selectedId && row.items.some(({ value }) => value.kind === 'book' ? value.book.id === selectedId : value.books.some((book) => book.id === selectedId)) && expandedSynopsis}</Fragment>
      })}
    </div>
  )
}
