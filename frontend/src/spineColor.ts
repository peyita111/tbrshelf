export type BookPalette = { cover: string; ink: string; accent: string }

function linear(channel: number) {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

export function paletteForColor(color: string | null | undefined): BookPalette | null {
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return null
  const rgb = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16))
  const luminance = .2126 * linear(rgb[0]) + .7152 * linear(rgb[1]) + .0722 * linear(rgb[2])
  const ink = (1.05 / (luminance + .05)) > ((luminance + .05) / .05) ? '#fffaf2' : '#241f1c'
  return { cover: color.toLowerCase(), ink, accent: ink }
}

/** Lift nearly black automatic colors while leaving a manually selected color exact. */
export function lightenDarkCoverColor(color: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color
  const rgb = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16))
  const brightness = .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]
  if (brightness >= 90) return color.toLowerCase()
  const mix = (90 - brightness) / (255 - brightness)
  return `#${rgb.map((channel) => Math.round(channel + (255 - channel) * mix).toString(16).padStart(2, '0')).join('')}`
}
