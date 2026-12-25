import { api } from './api'
import { lightenDarkCoverColor, paletteForColor } from './spineColor'
import type { BookPalette } from './spineColor'

export type { BookPalette } from './spineColor'

const cache = new Map<string, Promise<BookPalette | null>>()

function paletteFromPixels(pixels: Uint8ClampedArray): BookPalette | null {
  const bins = new Map<number, { count: number; red: number; green: number; blue: number }>()
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue
    const red = pixels[i], green = pixels[i + 1], blue = pixels[i + 2]
    const key = (Math.floor(red / 32) << 6) | (Math.floor(green / 32) << 3) | Math.floor(blue / 32)
    const bin = bins.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 }
    bin.count += 1
    bin.red += red
    bin.green += green
    bin.blue += blue
    bins.set(key, bin)
  }
  const dominant = [...bins.values()].sort((a, b) => b.count - a.count)[0]
  if (!dominant) return null
  const rgb = [dominant.red, dominant.green, dominant.blue].map((value) => Math.round(value / dominant.count))
  const cover = `#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`
  return paletteForColor(lightenDarkCoverColor(cover))
}

function sampleImage(source: string): Promise<BookPalette | null> {
  return new Promise((resolve) => {
    const image = new Image()
    let settled = false
    const finish = (value: BookPalette | null) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      image.onload = null
      image.onerror = null
      resolve(value)
    }
    const timer = window.setTimeout(() => finish(null), 12_000)
    image.crossOrigin = 'anonymous'
    image.onerror = () => finish(null)
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 48
        canvas.height = 64
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) { finish(null); return }
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        finish(paletteFromPixels(context.getImageData(0, 0, canvas.width, canvas.height).data))
      } catch {
        finish(null)
      }
    }
    image.src = source
  })
}

export function coverSourceForSampling(coverUrl: string, bookId: string) {
  if (coverUrl.startsWith('/api/books/')) {
    // Keep canvas requests separate from a possibly cached, non-CORS display image.
    const url = new URL(api.coverUrl(coverUrl), window.location.href)
    url.searchParams.set('for_color', '1')
    return url.toString()
  }
  try {
    const url = new URL(coverUrl, window.location.href)
    if (url.hostname === 'books.google.com' || url.hostname === 'assets.literal.club' || url.hostname === 'images-us.bookshop.org' || url.hostname === 'd28hgpri8am2if.cloudfront.net' || url.hostname === 'oceano.mx') return api.coverForColorUrl(bookId)
    if (url.hostname === 'covers.openlibrary.org' && url.pathname.endsWith('-L.jpg')) {
      url.pathname = url.pathname.replace(/-L\.jpg$/, '-M.jpg')
      return url.toString()
    }
  } catch { /* An unsupported link will fall back to a shelf color. */ }
  return coverUrl
}

export function paletteForCover(coverUrl: string, bookId: string): Promise<BookPalette | null> {
  if (!cache.has(coverUrl)) cache.set(coverUrl, sampleImage(coverSourceForSampling(coverUrl, bookId)))
  return cache.get(coverUrl)!
}
