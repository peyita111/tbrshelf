import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { coverSourceForSampling, paletteForCover } from './coverPalette'
import type { Book } from './types'

type Point = { x: number; y: number }

export default function CoverColorPicker({ book, value, onChange, compact = false, actions }: {
  book: Pick<Book, 'id' | 'title' | 'cover_url'>
  value: string | null
  onChange: (color: string | null) => void
  compact?: boolean
  actions?: ReactNode
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [autoColor, setAutoColor] = useState<string | null>(null)
  const [point, setPoint] = useState<Point | null>(null)

  useEffect(() => {
    let active = true
    setPoint(null)
    setAutoColor(null)
    if (!book.cover_url) { setStatus('unavailable'); return () => { active = false } }
    const coverUrl = book.cover_url
    setStatus('loading')
    void paletteForCover(coverUrl, book.id).then((palette) => { if (active) setAutoColor(palette?.cover ?? null) })
    const image = new Image()
    image.crossOrigin = 'anonymous'
    const timeout = window.setTimeout(() => { if (active) setStatus('unavailable') }, 12_000)
    image.onerror = () => { if (active) { window.clearTimeout(timeout); setStatus('unavailable') } }
    image.onload = () => {
      if (!active) return
      window.clearTimeout(timeout)
      const canvas = canvasRef.current
      const context = canvas?.getContext('2d', { willReadFrequently: true })
      if (!canvas || !context || !image.naturalWidth || !image.naturalHeight) { setStatus('unavailable'); return }
      const scale = Math.min(1, 480 / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      try {
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        context.getImageData(0, 0, 1, 1)
        setStatus('ready')
      } catch { setStatus('unavailable') }
    }
    image.src = coverSourceForSampling(coverUrl, book.id)
    return () => { active = false; window.clearTimeout(timeout); image.onload = null; image.onerror = null }
  }, [book.id, book.cover_url])

  function sample(next: Point) {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d', { willReadFrequently: true })
    if (!canvas || !context || status !== 'ready') return
    const x = Math.min(canvas.width - 1, Math.max(0, Math.floor(next.x * canvas.width)))
    const y = Math.min(canvas.height - 1, Math.max(0, Math.floor(next.y * canvas.height)))
    const pixel = context.getImageData(x, y, 1, 1).data
    if (pixel[3] < 128) return
    setPoint(next)
    onChange(`#${[pixel[0], pixel[1], pixel[2]].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`)
  }

  function chooseFromCover(event: MouseEvent<HTMLButtonElement>) {
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect || !rect.width || !rect.height) return
    const next = event.detail === 0 ? point ?? { x: .5, y: .5 } : {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    }
    sample(next)
  }

  function movePoint(event: KeyboardEvent<HTMLButtonElement>) {
    const directions: Record<string, Point> = { ArrowLeft: { x: -.05, y: 0 }, ArrowRight: { x: .05, y: 0 }, ArrowUp: { x: 0, y: -.05 }, ArrowDown: { x: 0, y: .05 } }
    const direction = directions[event.key]
    if (!direction) return
    event.preventDefault()
    setPoint((current) => ({ x: Math.max(0, Math.min(1, (current?.x ?? .5) + direction.x)), y: Math.max(0, Math.min(1, (current?.y ?? .5) + direction.y)) }))
  }

  return <fieldset className={`spine-color-picker${compact ? ' spine-color-picker--compact' : ''}`}>
    <legend>Spine color</legend>
    <p>Tap the cover or choose a color.</p>
    <div className="cover-color-layout">
      <div>
        <button type="button" className="cover-color-target" onClick={chooseFromCover} onKeyDown={movePoint} disabled={status !== 'ready'}
          aria-label={`Pick a spine color from the cover of ${book.title}. Use arrow keys to move, then press Enter.`}>
          <canvas ref={canvasRef} aria-hidden="true" />
          {point && status === 'ready' && <span className="cover-color-marker" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} aria-hidden="true" />}
        </button>
      </div>
      <div className="cover-color-controls">
        <label>{compact ? 'Color' : 'Choose a color'}<input type="color" aria-label="Choose a custom spine color" value={value ?? autoColor ?? '#b88b87'} onChange={(event) => onChange(event.target.value)} /></label>
        <button type="button" className="text-button" onClick={() => { onChange(null); setPoint(null) }} disabled={value === null}>{compact ? 'Automatic color' : 'Use automatic cover color'}</button>
        {actions}
        {status !== 'ready' && <small>{status === 'loading' ? 'Loading cover…' : 'This image cannot be sampled. You can choose a color here, or upload the cover.'}</small>}
        <small>{value ? `Selected ${value.toUpperCase()}` : autoColor ? 'Using the cover color' : 'Using an automatic shelf color'}</small>
      </div>
    </div>
  </fieldset>
}
