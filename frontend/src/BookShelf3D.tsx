import { MathUtils } from 'three'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, WheelEvent } from 'react'
import { paletteForCover } from './coverPalette'
import type { BookPalette } from './coverPalette'
import { coverAngleFor, numberFor, shelfBookLayout, spacingBetween } from './shelfLayout'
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

function ShelfBook({ book, layout, marginLeft, selected, reducedMotion, onSelect, onSettled, onTitleWidth }: {
  book: Book
  layout: ShelfBookLayout
  marginLeft?: number
  selected: boolean
  reducedMotion: boolean
  onSelect: () => void
  onSettled: (id: string) => void
  onTitleWidth: (id: string, width: number) => void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const titleRef = useRef<HTMLSpanElement>(null)
  const progress = useRef(selected ? 1 : 0)
  const [brokenSpine, setBrokenSpine] = useState(false)
  const [brokenCover, setBrokenCover] = useState(false)
  const [coverPalette, setCoverPalette] = useState<BookPalette | null>(null)
  const number = numberFor(book.id)
  const palette = coverPalette ?? palettes[number % palettes.length]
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
  }, [book.id, book.title, book.spine_image, brokenSpine, height, onTitleWidth])

  useEffect(() => setBrokenSpine(false), [book.spine_image])
  useEffect(() => setBrokenCover(false), [book.cover_url])
  useEffect(() => {
    let current = true
    setCoverPalette(null)
    if (book.cover_url) {
      void paletteForCover(book.cover_url, book.id).then((result) => {
        if (current) setCoverPalette(result)
      })
    }
    return () => { current = false }
  }, [book.cover_url, book.id])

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
    '--base-lean': `${lean}deg`,
    '--base-rise': `${-Math.abs(spineWidth * Math.sin(lean * Math.PI / 180) / 2)}px`,
    ...(marginLeft === undefined ? {} : { marginLeft: `${marginLeft}px` }),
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
        {book.spine_image && !brokenSpine ? (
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
          <img src={book.cover_url} alt="" onError={() => setBrokenCover(true)} />
        ) : (
          <span className="cover-fallback"><span>✳</span><strong>{book.title}</strong><small>{book.authors[0] || 'A story for later'}</small></span>
        )}
      </span>
    </button>
  )
}

function InlineDetails({ children }: { children: ReactNode }) {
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

  return <div ref={containerRef} className="shelf-inline-details">{children}<p className="details-scroll-hint" aria-hidden="true">{hasMore ? 'Scroll for full details ↓' : '\u00a0'}</p></div>
}

export default function BookShelf3D({ books, selectedId, details, onSelect, onStep }: {
  books: Book[]
  selectedId: string | null
  details: ReactNode
  onSelect: (book: Book) => void
  onStep: (direction: number) => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const lastWheelAt = useRef(0)
  const previousSelectedId = useRef(selectedId)
  const [movingIds, setMovingIds] = useState<Set<string>>(() => new Set())
  const [titleWidths, setTitleWidths] = useState<Record<string, number>>({})
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 600px)').matches)
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const layouts = books.map((book, index) => {
    const layout = shelfBookLayout(book, index, compact)
    return { ...layout, spineWidth: Math.max(layout.spineWidth, titleWidths[book.id] ?? 0) }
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
    const container = scrollRef.current
    if (!container || !selectedId) return
    const item = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-book-id]'))
      .find((element) => element.dataset.bookId === selectedId)
    if (!item) return
    const timer = window.setTimeout(() => {
      const detail = item.nextElementSibling as HTMLElement | null
      const detailStyle = detail?.classList.contains('shelf-inline-details') ? window.getComputedStyle(detail) : null
      const detailWidth = detailStyle && detail ? detail.offsetWidth + (parseFloat(detailStyle.marginLeft) || 0) + (parseFloat(detailStyle.marginRight) || 0) : 0
      const groupCenter = item.offsetLeft + (item.offsetWidth + detailWidth) / 2
      container.scrollTo({ left: groupCenter - container.clientWidth / 2, behavior: reducedMotion ? 'instant' : 'smooth' })
    }, reducedMotion ? 0 : 260)
    return () => window.clearTimeout(timer)
  }, [selectedId, reducedMotion, compact, books.length])

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (!selectedId || (event.target instanceof Element && event.target.closest('.book-details'))) return
    if (Math.abs(event.deltaY) < 18 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    const now = Date.now()
    if (now - lastWheelAt.current < 450) return
    lastWheelAt.current = now
    onStep(event.deltaY > 0 ? 1 : -1)
  }

  return (
    <div ref={scrollRef} className="shelf-scroller" onWheel={handleWheel} aria-label="Books on your shelf">
      <div className="shelf-row">
        {books.map((book, index) => {
          const previous = books[index - 1]
          const motion = (id: string): ShelfMotion => movingIds.has(id) ? 'moving' : id === selectedId ? 'open' : 'closed'
          const marginLeft = previous && previous.id !== selectedId
            ? spacingBetween(layouts[index - 1], layouts[index], motion(previous.id), motion(book.id))
            : undefined
          return <Fragment key={book.id}>
            <ShelfBook book={book} layout={layouts[index]} marginLeft={marginLeft} selected={book.id === selectedId} reducedMotion={reducedMotion} onSelect={() => onSelect(book)} onSettled={finishMoving} onTitleWidth={updateTitleWidth} />
            {book.id === selectedId && details && <InlineDetails>{details}</InlineDetails>}
          </Fragment>
        })}
      </div>
    </div>
  )
}
