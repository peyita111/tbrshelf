import { MathUtils } from 'three'
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, WheelEvent } from 'react'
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

function numberFor(value: string) {
  return [...value].reduce((result, char) => ((result * 31) + char.charCodeAt(0)) >>> 0, 7)
}

function ShelfBook({ book, selected, compact, reducedMotion, onSelect }: {
  book: Book
  selected: boolean
  compact: boolean
  reducedMotion: boolean
  onSelect: () => void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const progress = useRef(selected ? 1 : 0)
  const [brokenSpine, setBrokenSpine] = useState(false)
  const [brokenCover, setBrokenCover] = useState(false)
  const number = numberFor(book.id)
  const palette = palettes[number % palettes.length]
  const height = (compact ? 228 : 290) + (number % (compact ? 28 : 45))
  const spineWidth = Math.round(MathUtils.clamp((compact ? 46 : 57) + (book.page_count ?? 260) / 30, compact ? 50 : 62, compact ? 66 : 82))
  const coverWidth = Math.round(height * 0.67)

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
      element.style.width = `${MathUtils.lerp(spineWidth, coverWidth, value)}px`
      element.style.setProperty('--spine-angle', `${-90 * value}deg`)
      element.style.setProperty('--cover-angle', `${75 * (1 - value)}deg`)
      element.style.setProperty('--cover-opacity', `${MathUtils.clamp((value - 0.2) / 0.6, 0, 1)}`)
      element.style.setProperty('--lift', `${-10 * value}px`)
      if (value !== target) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [selected, reducedMotion, spineWidth, coverWidth])

  const styles = {
    '--spine-width': `${spineWidth}px`,
    '--cover-width': `${coverWidth}px`,
    '--book-height': `${height}px`,
    '--book-color': palette.cover,
    '--book-ink': palette.ink,
    '--book-accent': palette.accent,
    width: `${selected ? coverWidth : spineWidth}px`,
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
            <span className="spine-title">{book.title}</span>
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

export default function BookShelf3D({ books, selectedId, onSelect, onStep }: {
  books: Book[]
  selectedId: string | null
  onSelect: (book: Book) => void
  onStep: (direction: number) => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const lastWheelAt = useRef(0)
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 600px)').matches)
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)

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
      const itemCenter = item.offsetLeft + item.offsetWidth / 2
      container.scrollTo({ left: itemCenter - container.clientWidth / 2, behavior: reducedMotion ? 'instant' : 'smooth' })
    }, reducedMotion ? 0 : 260)
    return () => window.clearTimeout(timer)
  }, [selectedId, reducedMotion, books.length])

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (Math.abs(event.deltaY) < 18 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    const now = Date.now()
    if (now - lastWheelAt.current < 450) return
    lastWheelAt.current = now
    onStep(event.deltaY > 0 ? 1 : -1)
  }

  return (
    <div ref={scrollRef} className="shelf-scroller" onWheel={handleWheel} aria-label="Books on your shelf">
      <div className="shelf-row">
        {books.map((book) => (
          <ShelfBook key={book.id} book={book} selected={book.id === selectedId} compact={compact} reducedMotion={reducedMotion} onSelect={() => onSelect(book)} />
        ))}
      </div>
    </div>
  )
}
