const MAX_INPUT_BYTES = 15_000_000
const MAX_OUTPUT_BYTES = 900_000
const MAX_DIMENSION = 1200

/** Scale a user-selected image for the shelf without cropping the cover. */
export async function prepareCoverUpload(file: File): Promise<Blob> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Please choose a JPEG, PNG, or WebP image.')
  }
  if (file.size > MAX_INPUT_BYTES) throw new Error('Please choose an image smaller than 15 MB.')
  const source = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error('This image could not be opened. Please try another file.'))
      element.src = source
    })
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 80_000_000) {
      throw new Error('This image is too large to process. Please try a smaller file.')
    }
    const scale = Math.min(1, MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser could not prepare the image.')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [.84, .72, .6, .48]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
      if (blob && blob.size <= MAX_OUTPUT_BYTES) return blob
    }
    throw new Error('This image is still too large. Please choose a smaller one.')
  } finally {
    URL.revokeObjectURL(source)
  }
}
