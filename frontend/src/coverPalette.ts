import { api } from './api'

export type BookPalette = { cover: string; ink: string; accent: string }

const cache = new Map<string, Promise<BookPalette | null>>()

function linear(channel: number) {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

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
  const luminance = .2126 * linear(rgb[0]) + .7152 * linear(rgb[1]) + .0722 * linear(rgb[2])
  const ink = (1.05 / (luminance + .05)) > ((luminance + .05) / .05) ? '#fffaf2' : '#241f1c'
  const cover = `#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`
  return { cover, ink, accent: ink }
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

export function paletteForCover(coverUrl: string, bookId: string): Promise<BookPalette | null> {
  if (!cache.has(coverUrl)) {
    let source = coverUrl
    try {
      const url = new URL(coverUrl, window.location.href)
      if (url.hostname === 'books.google.com') {
        source = api.coverForColorUrl(bookId)
      } else if (url.hostname === 'covers.openlibrary.org' && url.pathname.endsWith('-L.jpg')) {
        url.pathname = url.pathname.replace(/-L\.jpg$/, '-M.jpg')
        source = url.toString()
      }
    } catch { /* An unsupported link will fall back to a shelf color. */ }
    cache.set(coverUrl, sampleImage(source))
  }
  return cache.get(coverUrl)!
}
