// Covers, loaded once and kept at the sizes they are shown in.

const KEPT = 800
const YOUTUBE = /^(https:\/\/i\.ytimg\.com\/vi(?:_webp)?\/[^/]+\/)[^/.]+(\.(?:jpg|webp))/
// What YouTube sends in place of a picture it doesn't have
const isPlaceholder = image => image.naturalWidth === 120 && image.naturalHeight === 90
// Lucide's disc
const DISC = [new Path2D('M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0'), new Path2D('M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0')]

// The addresses to try for a cover, best first.
function addressesOf(url, isLarge) {
  if (url.startsWith('/api/thumbs/')) return [`${url}${url.includes('?') ? '&' : '?'}size=${isLarge ? 'large' : 'small'}`]
  const parts = YOUTUBE.exec(url)
  if (!parts) return [url]
  const [, folder, ending] = parts
  return isLarge ? [url, `${folder}hqdefault${ending}`] : [`${folder}mqdefault${ending}`, url, `${folder}hqdefault${ending}`]
}

async function load(url, isLarge) {
  for (const address of addressesOf(url, isLarge)) {
    const image = new Image()
    image.src = address
    try {
      await image.decode()
    } catch {
      continue
    }
    if (!isPlaceholder(image)) return image
  }
  return null
}

export class Pictures {
  constructor(onLoaded) {
    this.onLoaded = onLoaded
    this.images = new Map()
    this.scaled = new Map()
    this.scale = 1
  }

  // `name` is the size wanted and the address, or empty for a song without a cover.
  paint(ink, name, rect) {
    const space = name.indexOf(' ')
    const url = space < 0 ? '' : name.slice(space + 1)
    const image = url ? this.imageOf(url, name.startsWith('large')) : null
    if (image === undefined) return
    const [x, y, w, h] = rect
    const picture = image ? this.scaledTo(image, name, Math.round(w * this.scale), Math.round(h * this.scale)) : null
    if (picture) ink.drawImage(picture, x, y, w, h)
    else if (image === null) paintDisc(ink, rect)
  }

  // Undefined while it loads, null when there is none.
  imageOf(url, isLarge) {
    const key = `${isLarge} ${url}`
    if (!this.images.has(key)) {
      this.images.set(key, undefined)
      load(url, isLarge).then(image => {
        this.images.set(key, image)
        this.onLoaded()
      })
    }
    return this.images.get(key)
  }

  // Cut to the shape it is shown in, and scaled down once instead of in every frame.
  scaledTo(image, name, width, height) {
    if (!(width > 0 && height > 0)) return null
    const key = `${width}x${height} ${name}`
    const known = this.scaled.get(key)
    if (known !== undefined) return known
    if (this.scaled.size >= KEPT) {
      for (const [old, picture] of this.scaled) {
        picture?.close()
        this.scaled.delete(old)
        if (this.scaled.size < KEPT / 2) break
      }
    }
    this.scaled.set(key, null)
    const { naturalWidth, naturalHeight } = image
    const k = Math.min(naturalWidth / width, naturalHeight / height)
    const cutW = Math.max(Math.round(width * k), 1), cutH = Math.max(Math.round(height * k), 1)
    createImageBitmap(image, Math.round((naturalWidth - cutW) / 2), Math.round((naturalHeight - cutH) / 2), cutW, cutH, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
      .then(picture => {
        this.scaled.set(key, picture)
        this.onLoaded()
      })
      .catch(() => {})
    return null
  }
}

function paintDisc(ink, [x, y, w, h]) {
  const size = Math.min(w >= 160 ? 40 : 24, w * 0.6)
  ink.save()
  ink.globalAlpha *= 0.4
  ink.translate(x + (w - size) / 2, y + (h - size) / 2)
  ink.scale(size / 24, size / 24)
  ink.lineWidth = 2
  ink.strokeStyle = '#9f9d96'
  for (const circle of DISC) ink.stroke(circle)
  ink.restore()
}
