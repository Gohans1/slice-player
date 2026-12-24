// Paints the frames of the program on a canvas: shapes, outlines, pictures and text, in the order the
// frame gives them. Three pictures move by themselves, so a spinner costs no frame of the program.
import { STRIDE, QUAD, QUAD_KIND, QUAD_OVERLAY, QUAD_CLIP_INDEX, QUAD_FROST, RUN, RUN_BANDED, RUN_CLIP_INDEX, RUN_OVERLAY, NO_CLIP, CLIP, ICON_CLIP_INDEX, STROKE_KIND, PATH_FILL, ROLE } from './ui/abi.js'
import { decodeHalf, isSuppressedQuad } from './ui/render.js'
import { Pictures } from './pictures.js'

const SANS = "'Inter Variable', sans-serif"
const MONO = "'JetBrains Mono', monospace"
// The faces of `ui.fonts` by their number: weights, the same with digits of one width, and mono
const FIRST_FACE = 16
const WEIGHTS = [400, 500, 600, 700]
const DIGIT_WIDTHS = [1328, 1327, 1325, 1324].map(units => units / 2048)
const INTER = { ascent: 0.96875, descent: 0.2412109375 }
const JETBRAINS = { ascent: 1.02, descent: 0.3 }
const ICON_OVERLAY = 128
const STROKE_OVERLAY = 4
const KEPT_LINES = 4000

const CAP_DASH = 16
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })

function srgb(linear) {
  if (!(linear > 0)) return 0
  if (linear >= 1) return 255
  return Math.round(255 * (linear < 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055))
}

const view = (bytes, count, stride) => new DataView(bytes.buffer, bytes.byteOffset, count * stride)
const rectAt = (d, p) => [d.getFloat32(p, true), d.getFloat32(p + 4, true), d.getFloat32(p + 8, true), d.getFloat32(p + 12, true)]
const meet = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]

export class Painter {
  constructor(canvas) {
    this.canvas = canvas
    this.ink = canvas.getContext('2d', { alpha: false })
    this.behind = new OffscreenCanvas(1, 1)
    this.behindInk = this.behind.getContext('2d', { alpha: false })
    this.pictures = new Pictures(() => this.onPicture?.())
    this.onPicture = null
    this.lines = new Map()
    this.moving = []
    this.frame = null
  }

  resize(width, height, scale) {
    this.width = width
    this.height = height
    this.scale = scale
    this.pictures.scale = scale
    this.canvas.width = Math.round(width * scale)
    this.canvas.height = Math.round(height * scale)
  }

  // The frame's planes are views of the program's memory, good until its next step.
  paint(frame, now) {
    this.frame = frame
    this.moving = []
    this.layers = this.sort(frame)
    this.paintLayers([0, 0, this.width, this.height], now)
  }

  paintMoving(now) {
    // Painting a picture notes it again
    const areas = this.moving
    this.moving = []
    for (const area of areas) this.paintLayers(area, now)
    this.moving = areas
  }

  // What the frame shows by layer and band: a band lies over everything of the bands before it.
  sort(frame) {
    const layers = [[], []]
    const band = (overlay, n) => (layers[overlay ? 1 : 0][n] ??= { quads: [], strokes: [], icons: [], runs: [] })
    if (frame.count) {
      const d = this.quads = view(frame.quads, frame.count, STRIDE.quad)
      const focused = frame.focus ? frame.controls.find(c => c.id === frame.focus) : null
      const target = focused ? { rect: focused.rect, overlay: focused.overlay } : null
      const field = focused?.role === ROLE.textField ? target : null
      for (let p = 0; p < d.byteLength; p += STRIDE.quad) {
        if (target && isSuppressedQuad(d, p, field, frame.pointerFocus ? target : null)) continue
        const flags = d.getUint32(p + QUAD.flags, true)
        band(flags & QUAD_OVERLAY, (flags >>> 8) & 255).quads.push(p)
      }
    }
    if (frame.strokeCount) {
      const d = this.strokes = view(frame.strokes, frame.strokeCount, STRIDE.stroke)
      for (let p = 0; p < d.byteLength; p += STRIDE.stroke) {
        const flags = d.getUint32(p + 56, true)
        band(flags & STROKE_OVERLAY, (flags >>> 8) & 255).strokes.push(p)
        if (d.getUint32(p + 60, true) === STROKE_KIND.path) p += d.getUint32(p + 52, true) * STRIDE.stroke
      }
    }
    if (frame.iconCount) {
      const d = this.icons = view(frame.icons, frame.iconCount, STRIDE.icon)
      for (let p = 0; p < d.byteLength; p += STRIDE.icon) {
        const kind = d.getUint8(p + 42)
        band(kind & ICON_OVERLAY, ((kind >>> 2) & 15) | (d.getUint8(p + 43) & 0xf0)).icons.push(p)
      }
    }
    if (frame.runBytes.byteLength) {
      const d = this.runs = view(frame.runBytes, frame.runBytes.byteLength / STRIDE.run, STRIDE.run)
      const banded = RUN_BANDED | RUN_CLIP_INDEX
      for (let p = 0; p < d.byteLength; p += STRIDE.run) {
        const align = d.getUint8(p + RUN.align)
        band(align & RUN_OVERLAY, (align & banded) === banded ? d.getUint32(p + 20, true) & 255 : 0).runs.push(p)
      }
    }
    return layers
  }

  paintLayers(area, now) {
    const { ink, scale } = this
    const left = Math.floor(area[0] * scale), top = Math.floor(area[1] * scale)
    const right = Math.ceil((area[0] + area[2]) * scale), bottom = Math.ceil((area[1] + area[3]) * scale)
    this.area = [left / scale, top / scale, (right - left) / scale, (bottom - top) / scale]
    this.now = now
    ink.save()
    ink.setTransform(1, 0, 0, 1, 0, 0)
    ink.beginPath()
    ink.rect(left, top, right - left, bottom - top)
    ink.clip()
    ink.setTransform(scale, 0, 0, scale, 0, 0)
    for (const layer of this.layers) {
      for (const band of layer) {
        if (!band) continue
        for (const p of band.quads) this.paintQuad(p)
        for (const p of band.strokes) this.paintStroke(p)
        for (const p of band.icons) this.paintIcon(p)
        for (const p of band.runs) this.paintRun(p)
      }
    }
    ink.restore()
  }

  // Leaves the canvas saved and cut to a clip of the frame's list; false if nothing of it shows.
  clipTo(slot) {
    const { ink, frame } = this
    ink.save()
    if (slot === NO_CLIP) return true
    if (slot >= frame.clipCount) return false
    const d = this.clips(slot)
    const rect = rectAt(d, CLIP.rect)
    if (!rect[0] && !rect[1] && !rect[2] && !rect[3]) return true
    if (!meet(rect, this.area)) return false
    ink.beginPath()
    const radii = rectAt(d, CLIP.radii)
    if (radii.some(r => r > 0)) ink.roundRect(...rect, radii)
    else ink.rect(...rect)
    ink.clip()
    return true
  }

  clips(slot) { return new DataView(this.frame.clips.buffer, this.frame.clips.byteOffset + slot * STRIDE.clip, STRIDE.clip) }

  // For records that hold their clip themselves, all zeros meaning none.
  clipToRect(rect) {
    const { ink } = this
    ink.save()
    if (!rect[0] && !rect[1] && !rect[2] && !rect[3]) return true
    if (!meet(rect, this.area)) return false
    ink.beginPath()
    ink.rect(...rect)
    ink.clip()
    return true
  }

  // Colours come premultiplied and linear.
  color(d, p, times = 1) {
    const a = decodeHalf(d.getUint16(p + 6, true))
    if (!(a > 0)) return null
    const part = i => srgb(decodeHalf(d.getUint16(p + i, true)) / a)
    return `rgba(${part(0)},${part(2)},${part(4)},${Math.min(1, a * times)})`
  }

  paintQuad(p) {
    const { ink, scale } = this
    const d = this.quads
    const half = at => decodeHalf(d.getUint16(p + at, true))
    const kind = d.getUint32(p + QUAD.kind, true)
    const flags = d.getUint32(p + QUAD.flags, true)
    const [x, y, w, h] = rectAt(d, p + QUAD.rect)
    if (!(w > 0 && h > 0)) return
    const has = kind === QUAD_KIND.rect
    const blur = has ? half(QUAD.shadow) : 0, drop = has ? half(QUAD.shadow + 2) : 0
    const spread = has ? half(QUAD.shadow + 4) : 0, dark = has ? half(QUAD.shadow + 6) : 0
    const reach = dark > 0.001 ? 3 * blur + Math.abs(drop) + Math.max(spread, 0) : 0
    if (!meet([x - reach, y - reach, w + 2 * reach, h + 2 * reach], this.area)) return
    const isShown = flags & QUAD_CLIP_INDEX ? this.clipTo(flags >>> 16) : this.clipToRect(rectAt(d, p + QUAD.clip))
    if (isShown) {
      const radii = [0, 2, 4, 6].map(i => Math.min(Math.max(half(QUAD.radii + i), 0), w / 2, h / 2))
      const shape = new Path2D()
      shape.roundRect(x, y, w, h, radii)
      if (reach > 0) this.paintShadow([x, y, w, h], radii, shape, { blur, drop, spread, dark })
      if (flags & QUAD_FROST) this.paintFrost([x, y, w, h], shape, half(QUAD.border + 2))
      const border = half(QUAD.border)
      let edge = null
      if (kind === QUAD_KIND.gradient) {
        const fade = half(QUAD.shadow) > 0.5 ? ink.createLinearGradient(x, y, x, y + h) : ink.createLinearGradient(x, y, x + w, y)
        fade.addColorStop(0, this.color(d, p + QUAD.fill) ?? 'transparent')
        fade.addColorStop(1, this.color(d, p + QUAD.secondInk) ?? 'transparent')
        ink.fillStyle = fade
        ink.fill(shape)
      } else {
        const fill = this.color(d, p + QUAD.fill)
        if (fill) {
          ink.fillStyle = fill
          // On whole pixels a plain rectangle has no soft edge
          if (radii.every(r => r === 0)) this.fillRect(x, y, w, h)
          else ink.fill(shape)
        }
        edge = border > 0 ? this.color(d, p + QUAD.secondInk) : null
      }
      if (edge) {
        ink.clip(shape)
        ink.lineWidth = 2 * border
        ink.strokeStyle = edge
        ink.stroke(shape)
      }
    }
    ink.restore()
  }

  fillRect(x, y, w, h) {
    const { ink, scale } = this
    const left = Math.round(x * scale), top = Math.round(y * scale)
    const right = Math.max(Math.round((x + w) * scale), left + 1), bottom = Math.max(Math.round((y + h) * scale), top + 1)
    ink.fillRect(left / scale, top / scale, (right - left) / scale, (bottom - top) / scale)
  }

  // Only around the shape, as a browser's box shadow: a shape one can see through isn't darkened by it.
  paintShadow([x, y, w, h], radii, shape, { blur, drop, spread, dark }) {
    const { ink, scale } = this
    ink.save()
    const around = new Path2D(shape)
    around.rect(x - 1000, y - 1000, w + 2000, h + 2000)
    ink.clip(around, 'evenodd')
    // The shadow alone: what casts it is drawn far off the canvas
    const off = 10000
    ink.shadowColor = `rgba(0,0,0,${dark})`
    ink.shadowBlur = 2 * blur * scale
    ink.shadowOffsetX = off * scale
    ink.shadowOffsetY = drop * scale
    ink.fillStyle = '#000'
    ink.beginPath()
    ink.roundRect(x - off - spread, y - spread, Math.max(w + 2 * spread, 0), Math.max(h + 2 * spread, 0), radii.map(r => Math.max(r + spread, 0)))
    ink.fill()
    ink.restore()
  }

  // Blurs what lies behind the shape: only that part of the canvas, with as much around it as the blur reaches.
  paintFrost([x, y, w, h], shape, blur) {
    const { ink, canvas, scale } = this
    if (!(blur > 0)) return
    const reach = 2 * blur
    const left = Math.max(Math.floor((x - reach) * scale), 0), top = Math.max(Math.floor((y - reach) * scale), 0)
    const width = Math.min(Math.ceil((x + w + reach) * scale), canvas.width) - left
    const height = Math.min(Math.ceil((y + h + reach) * scale), canvas.height) - top
    if (width <= 0 || height <= 0) return
    if (this.behind.width < width || this.behind.height < height) {
      this.behind.width = Math.max(this.behind.width, width)
      this.behind.height = Math.max(this.behind.height, height)
    }
    const copy = this.behindInk
    copy.globalCompositeOperation = 'copy'
    copy.drawImage(canvas, left, top, width, height, 0, 0, width, height)
    ink.save()
    ink.clip(shape)
    ink.setTransform(1, 0, 0, 1, 0, 0)
    ink.filter = `blur(${blur * scale}px)`
    ink.drawImage(this.behind, 0, 0, width, height, left, top, width, height)
    ink.restore()
  }

  paintStroke(p) {
    const { ink } = this
    const d = this.strokes
    const kind = d.getUint32(p + 60, true)
    const [ax, ay, bx, by] = rectAt(d, p)
    const [endX, endY, halfWidth, angle] = rectAt(d, p + 16)
    const reach = kind === STROKE_KIND.path ? Math.hypot(bx, by) + halfWidth : 0
    if (kind === STROKE_KIND.path && !meet([ax - reach, ay - reach, 2 * reach, 2 * reach], this.area)) return
    const color = this.color(d, p + 40)
    if (color && this.clipTo(d.getUint32(p + 48, true))) {
      ink.lineCap = 'round'
      ink.lineJoin = 'round'
      ink.lineWidth = 2 * halfWidth
      ink.strokeStyle = color
      ink.fillStyle = color
      if (kind === STROKE_KIND.path) {
        ink.translate(ax, ay)
        if (angle) ink.rotate(angle)
        this.paintEdges(p + STRIDE.stroke, d.getUint32(p + 52, true), !!(d.getUint32(p + 56, true) & PATH_FILL), halfWidth > 0)
      } else {
        const period = decodeHalf(d.getUint16(p + 38, true))
        if (d.getUint32(p + 56, true) & CAP_DASH && period > 0) {
          const drawn = period * d.getUint32(p + 52, true) / 255
          ink.lineCap = 'butt'
          ink.setLineDash([drawn, period - drawn])
        }
        ink.beginPath()
        if (kind === 2) {
          // Its middle, the angles it goes from and to, and its radius
          ink.arc(ax, ay, endX, bx, by, by < bx)
        } else {
          ink.moveTo(ax, ay)
          if (kind === 1) ink.quadraticCurveTo(bx, by, endX, endY)
          else ink.lineTo(endX, endY)
        }
        ink.stroke()
      }
    }
    ink.restore()
  }

  paintEdges(first, count, isFilled, isStroked) {
    const { ink } = this
    const d = this.strokes
    const outline = new Path2D(), inside = new Path2D()
    let penX = NaN, penY = NaN
    for (let i = 0; i < count; i++) {
      const p = first + i * STRIDE.stroke
      const [x, y, cx, cy] = rectAt(d, p)
      const endX = d.getFloat32(p + 16, true), endY = d.getFloat32(p + 20, true)
      const isOnlyInside = d.getUint32(p + 52, true) === 1
      for (const path of isOnlyInside ? [inside] : [outline, inside]) {
        if (x !== penX || y !== penY) path.moveTo(x, y)
        path.quadraticCurveTo(cx, cy, endX, endY)
      }
      penX = endX
      penY = endY
    }
    if (isFilled) ink.fill(inside)
    if (isStroked) ink.stroke(outline)
  }

  paintIcon(p) {
    const { ink, frame } = this
    const d = this.icons
    const rect = rectAt(d, p)
    if (!meet(rect, this.area)) return
    const kind = d.getUint8(p + 42)
    const isShown = kind & ICON_CLIP_INDEX ? this.clipTo(d.getUint32(p + 16, true)) : this.clipToRect(rectAt(d, p + 16))
    if (isShown) {
      const from = d.getUint32(p + 32, true)
      const name = decoder.decode(frame.text.subarray(from, from + d.getUint32(p + 36, true)))
      const color = `rgba(${d.getUint8(p + 44)},${d.getUint8(p + 45)},${d.getUint8(p + 46)},${d.getUint8(p + 47) / 255})`
      if ((kind & 3) === 0) {
        this.moving.push(rect)
        if (name === 'spinner') paintSpinner(ink, rect, color, this.now)
        else paintEqualizer(ink, rect, color, this.now)
      } else {
        ink.globalAlpha = d.getUint8(p + 47) / 255
        this.pictures.paint(ink, name, rect)
      }
    }
    ink.restore()
  }

  paintRun(p) {
    const { ink, frame, scale } = this
    const d = this.runs
    let [x, y, w, h] = rectAt(d, p + RUN.rect)
    x += d.getFloat32(p + RUN.shift, true)
    y += d.getFloat32(p + RUN.shift + 4, true)
    if (!(w > 0 && h > 0) || !meet([x, y - 4, w, h + 8], this.area)) return
    const align = d.getUint8(p + RUN.align)
    const isIndexed = align & RUN_CLIP_INDEX
    if (isIndexed ? this.clipTo(d.getUint32(p + RUN.clip, true)) : this.clipToRect(rectAt(d, p + RUN.clip))) {
      const from = d.getUint32(p + RUN.byteOff, true)
      const text = decoder.decode(frame.text.subarray(from, from + d.getUint32(p + RUN.byteLen, true)))
      const size = d.getUint16(p + RUN.sizeMilli, true) / 16
      const lineHeight = isIndexed && align & RUN_BANDED ? d.getFloat32(p + 24, true) : 0
      const font = fontOf(d.getUint8(p + RUN.face), size)
      ink.font = font.css
      ink.textBaseline = 'alphabetic'
      ink.fillStyle = `rgba(${d.getUint8(p + 44)},${d.getUint8(p + 45)},${d.getUint8(p + 46)},${d.getUint8(p + 47) / 255})`
      const lines = this.linesOf(text, font, w, lineHeight > 0 ? Math.max(Math.floor((h + 1) / lineHeight), 1) : 1)
      const step = lineHeight > 0 ? lineHeight : h
      const side = (align & 3) / 2
      lines.forEach((line, i) => {
        const middle = y + step * (i + 0.5)
        const baseline = Math.round((middle + (font.ascent - font.descent) * size / 2) * scale) / scale
        this.write(line, x + (w - line.width) * side, baseline, font)
      })
    }
    ink.restore()
  }

  write(line, x, y, font) {
    const { ink } = this
    if (!font.digit) return ink.fillText(line.text, x, y)
    // A canvas can't be told to use digits of one width
    for (const part of line.text.match(/\d|\D+/g) ?? []) {
      const width = ink.measureText(part).width
      const room = part >= '0' && part <= '9' && part.length === 1 ? font.digit : width
      ink.fillText(part, x + (room - width) / 2, y)
      x += room
    }
  }

  measure(text, font) {
    let width = this.ink.measureText(text).width
    if (font.digit) for (const digit of text.match(/\d/g) ?? []) width += font.digit - this.ink.measureText(digit).width
    return width
  }

  // The lines a text is broken into, the last one cut short where there is no room for the rest.
  linesOf(text, font, room, most) {
    const key = `${font.css}|${font.digit}|${room}|${most}|${text}`
    const known = this.lines.get(key)
    if (known) return known
    const made = (most > 1 ? this.wrap(text, font, room, most) : [text]).map(line => this.cut(line, font, room))
    if (this.lines.size >= KEPT_LINES) this.lines.clear()
    this.lines.set(key, made)
    return made
  }

  wrap(text, font, room, most) {
    const lines = []
    for (const paragraph of text.split('\n')) {
      let line = ''
      for (let word of paragraph.split(' ')) {
        const longer = line ? `${line} ${word}` : word
        if (this.measure(longer, font) <= room + 0.5) { line = longer; continue }
        if (line) lines.push(line)
        while (this.measure(word, font) > room + 0.5 && word.length > 1) {
          const fit = this.fitting(word, font, room)
          lines.push(word.slice(0, fit))
          word = word.slice(fit)
        }
        line = word
      }
      lines.push(line)
    }
    // What is left over goes on the last line, to be cut there
    return lines.length > most ? [...lines.slice(0, most - 1), lines.slice(most - 1).join(' ')] : lines
  }

  cut(text, font, room) {
    const width = this.measure(text, font)
    if (width <= room + 1) return { text, width }
    const short = `${text.slice(0, this.fitting(text, font, room - this.measure('…', font))).trimEnd()}…`
    return { text: short, width: this.measure(short, font) }
  }

  fitting(text, font, room) {
    let low = 0, high = text.length
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (this.measure(text.slice(0, middle), font) <= room) low = middle
      else high = middle - 1
    }
    // Never half of a character made of two units
    if (low > 0 && low < text.length && text.charCodeAt(low - 1) >= 0xd800 && text.charCodeAt(low - 1) < 0xdc00) low--
    return Math.max(low, 1)
  }
}

const fonts = new Map()

function fontOf(face, size) {
  const key = face * 4096 + size
  let font = fonts.get(key)
  if (!font) {
    const n = Math.max(face - FIRST_FACE, 0)
    font = n >= 8
      ? { css: `${n === 8 ? 400 : 500} ${size}px ${MONO}`, digit: 0, ...JETBRAINS }
      : { css: `${WEIGHTS[n & 3]} ${size}px ${SANS}`, digit: n >= 4 ? DIGIT_WIDTHS[n & 3] * size : 0, ...INTER }
    fonts.set(key, font)
  }
  return font
}

const isStill = matchMedia('(prefers-reduced-motion: reduce)')

// Lucide's loader circle, a turn a second
const LOADER = new Path2D('M21 12a9 9 0 1 1-6.219-8.56')

function paintSpinner(ink, [x, y, w, h], color, now) {
  ink.translate(x + w / 2, y + h / 2)
  if (!isStill.matches) ink.rotate((now % 1000) / 1000 * 2 * Math.PI)
  ink.scale(w / 24, h / 24)
  ink.translate(-12, -12)
  ink.lineWidth = 2
  ink.lineCap = 'round'
  ink.strokeStyle = color
  ink.stroke(LOADER)
}

// Each bar's time for a round trip in ms, and its height at the ends and halfway
const BARS = [[750, 0.25, 1], [620, 1, 0.2], [880, 0.45, 0.9]]

function paintEqualizer(ink, [x, y, w, h], color, now) {
  ink.fillStyle = color
  const tall = 12, left = x + (w - 10) / 2, bottom = y + (h + tall) / 2
  BARS.forEach(([ms, ends, middle], i) => {
    const way = isStill.matches ? 0 : (now % ms) / ms
    const eased = 0.5 - Math.cos(2 * Math.PI * way) / 2
    const height = tall * (ends + (middle - ends) * eased)
    ink.beginPath()
    ink.roundRect(left + i * 4, bottom - height, 2, height, 1)
    ink.fill()
  })
}
