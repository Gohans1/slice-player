// Runs the program in the page: hands it the mouse and the keyboard, and shows what it draws.
import { EV, BUTTON_SHIFT } from './ui/abi.js'
import { openWindow } from './ui/window.js'
import { semantics } from './ui/host.js'
import { Painter } from './paint.js'
import { Bridge } from './bridge.js'

const byId = id => document.getElementById(id)
const stage = byId('stage'), canvas = byId('picture'), access = byId('access'), accessOverlay = byId('access-overlay')

const CURSORS = ['default', 'text', 'grab', 'grabbing', 'not-allowed', 'pointer', 'ew-resize']
// `HOST_KEY_*` of `ui.engine`
const KEYS = {
  Tab: 9, Enter: 13, Escape: 27, Backspace: 127, ArrowUp: 63232, ArrowDown: 63233, ArrowLeft: 63234, ArrowRight: 63235,
  Delete: 63272, Home: 63273, End: 63275, PageUp: 63276, PageDown: 63277,
}
const FIRST_FUNCTION_KEY = 63236
const WHEEL_EASE_MS = 45
const FONTS = ['400', '500', '600', '700'].map(weight => `${weight} 13px 'Inter Variable'`).concat("400 13px 'JetBrains Mono'")

const isArea = node => node instanceof HTMLTextAreaElement
const isTyping = node => node instanceof HTMLInputElement || isArea(node)
const modsOf = e => (e.metaKey ? 1 : 0) | (e.shiftKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.ctrlKey ? 8 : 0)

function codeOf(key) {
  if (KEYS[key]) return KEYS[key]
  if (/^F\d+$/.test(key)) return FIRST_FUNCTION_KEY + Number(key.slice(1)) - 1
  return [...key].length === 1 ? key.toLowerCase().codePointAt(0) : 0
}

class Shell {
  constructor(ui) {
    this.ui = ui
    this.painter = new Painter(canvas)
    this.painter.onPicture = () => this.show()
    this.bridge = new Bridge(ui.wasm, () => this.step())
    this.frame = null
    this.isPointerLast = false
    this.wheel = 0
    this.asked = 0
    this.timer = 0
    this.isStale = false
    this.sync = semantics(access, accessOverlay, (kind, mods, a, b) => this.step(kind, mods, a, b), (...edit) => {
      const isTaken = this.ui.edit(performance.now(), ...edit)
      this.step()
      return isTaken
    }, () => this.isPointerLast)
    this.listen()
  }

  // Hands an event to the program, or nothing but the time, and shows the frame that comes of it.
  step(kind = 0, mods = 0, a = 0, b = 0) {
    if (this.ui.dead) return
    const frame = this.ui.step(performance.now(), kind, mods, a, b)
    frame.pointerFocus = this.isPointerLast
    this.frame = frame
    this.sync(frame, kind === EV.down)
    // The focus shows only to who moves it with the keyboard
    stage.classList.toggle('is-keyed', !this.isPointerLast)
    this.bridge.carryOutOrders()
    if (this.frame !== frame) return
    this.isStale = true
    this.showPointer()
    clearTimeout(this.timer)
    if (frame.wakeup.kind === 'at') this.timer = setTimeout(() => this.step(), Math.min(Math.max(frame.wakeup.deadline - performance.now(), 0), 2 ** 31 - 1))
    this.show()
  }

  show() {
    this.isStale = true
    if (!this.asked) this.asked = requestAnimationFrame(now => this.draw(now))
  }

  draw(now) {
    this.asked = 0
    if (this.ui.dead) return
    if (this.wheel) this.turnWheel(now)
    if (this.frame.wakeup.kind === 'now') this.step()
    const { painter } = this
    if (this.isStale) {
      // Reading orders can move the program's memory, and the frame with it
      if (this.frame.quads.buffer.byteLength === 0) this.step()
      this.isStale = false
      painter.paint(this.frame, now)
    } else {
      painter.paintMoving(now)
    }
    if (!this.asked && (this.wheel || this.frame.wakeup.kind === 'now' || painter.moving.length)) this.asked = requestAnimationFrame(at => this.draw(at))
  }

  // A notch of the wheel is a glide, not a jump.
  turnWheel(now) {
    const part = 1 - Math.exp(-Math.min(now - this.wheelAt, 50) / WHEEL_EASE_MS)
    this.wheelAt = now
    const dy = Math.abs(this.wheel) < 1 ? this.wheel : this.wheel * part
    this.wheel = Math.abs(this.wheel) < 1 ? 0 : this.wheel - dy
    this.step(EV.scroll, 0, 0, Math.round(-dy * 16))
  }

  showPointer() {
    const { exports, handle } = this.ui.wasm
    const cursor = CURSORS[exports.pointer_cursor(handle)] ?? 'default'
    if (stage.style.cursor !== cursor) stage.style.cursor = cursor
  }

  // The name of a control without one to read on it.
  showTip([x, y]) {
    let tip = ''
    for (const { rect, value, role } of this.frame.controls) {
      if (role !== 8 && x >= rect[0] && y >= rect[1] && x < rect[0] + rect[2] && y < rect[1] + rect[3]) tip = value
    }
    if (this.ui.wasm.exports.does_show_tip(this.ui.wasm.handle)) tip = ''
    if (stage.title !== tip) stage.title = tip
  }

  resize() {
    const { clientWidth: width, clientHeight: height } = stage
    if (!width || !height) return
    this.painter.resize(width, height, Math.min(devicePixelRatio || 1, 3))
    this.step(EV.resize, 0, Math.round(width * 16), Math.round(height * 16))
  }

  point(kind, e, mods = 0) { this.step(kind, mods | modsOf(e), Math.round(e.clientX * 16), Math.round(e.clientY * 16)) }

  listen() {
    stage.addEventListener('pointerdown', e => {
      this.isPointerLast = true
      if (isTyping(e.target)) {
        this.point(EV.down, e)
        this.step(EV.blur)
        return
      }
      e.preventDefault()
      if (this.pointer !== undefined) return
      this.pointer = e.pointerId
      this.button = e.button === 2 ? 1 : e.button === 1 ? 2 : 0
      stage.setPointerCapture(e.pointerId)
      this.point(EV.down, e, this.button << BUTTON_SHIFT)
      if (!stage.contains(document.activeElement) || (isTyping(document.activeElement) && !this.frame.focus)) stage.focus({ preventScroll: true })
    })
    stage.addEventListener('pointermove', e => {
      if (this.pointer !== undefined && this.pointer !== e.pointerId) return
      this.point(EV.move, e)
      this.showTip([e.clientX, e.clientY])
    })
    stage.addEventListener('pointerup', e => {
      if (this.pointer !== e.pointerId) return
      this.pointer = undefined
      this.point(EV.up, e, this.button << BUTTON_SHIFT)
    })
    const letGo = () => {
      if (this.pointer === undefined) return
      this.pointer = undefined
      this.step(EV.blur)
    }
    stage.addEventListener('pointercancel', letGo)
    stage.addEventListener('pointerleave', () => { if (this.pointer === undefined) this.step(EV.move, 0, -16, -16) })
    addEventListener('blur', letGo)
    stage.addEventListener('contextmenu', e => { if (!isTyping(e.target)) e.preventDefault() })
    stage.addEventListener('wheel', e => {
      if (isArea(e.target)) return
      const { exports, handle } = this.ui.wasm
      if (e.ctrlKey && !exports.does_wheel_zoom(handle)) return
      e.preventDefault()
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        this.step(EV.scroll, modsOf(e), Math.round(-e.deltaX * 16), Math.round(-e.deltaY * 16))
        return
      }
      if (!this.wheel) this.wheelAt = performance.now()
      this.wheel += e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? innerHeight : 1)
      if (!this.asked) this.asked = requestAnimationFrame(now => this.draw(now))
    }, { passive: false })
    addEventListener('keydown', e => this.pressKey(e))
    addEventListener('resize', () => this.resize())
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => this.resize(), { once: true })
  }

  pressKey(e) {
    if (e.defaultPrevented || e.isComposing) return
    const isChord = e.ctrlKey || e.metaKey
    // What is typed belongs to the field; the keys that do something there are Enter and the function keys
    if (isTyping(e.target) && !isChord && !/^(Enter|F\d+)$/.test(e.key)) return
    if (e.key === 'Enter' && isArea(e.target) && (e.shiftKey || this.ui.wasm.exports.does_enter_break_lines(this.ui.wasm.handle))) return
    // Of the chords the program has only this one, the rest are the browser's
    if (isChord && !(e.key.toLowerCase() === 'k' && !e.shiftKey && !e.altKey)) return
    const code = codeOf(e.key)
    if (!code || (code >= FIRST_FUNCTION_KEY && !['F2', 'F6'].includes(e.key))) return
    if (e.key === 'Tab') {
      this.isPointerLast = false
      return
    }
    e.preventDefault()
    if (e.repeat && !e.key.startsWith('Arrow') && !e.key.startsWith('Page')) return
    this.isPointerLast = false
    // `ui.web` moves the focus only within the stage
    if (document.activeElement === document.body) stage.focus({ preventScroll: true })
    this.step(EV.key, modsOf(e), code)
  }
}

async function run() {
  const [program] = await Promise.all([
    fetch('app.wasm').then(answer => {
      if (!answer.ok) throw Error(`app.wasm: ${answer.status}`)
      return answer.arrayBuffer()
    }),
    // The program measures text by the fonts' own numbers, so nothing is drawn before they are here
    ...FONTS.map(font => document.fonts.load(font, 'aă…')),
  ])
  const ui = await openWindow(program, innerWidth, innerHeight, matchMedia('(prefers-reduced-motion: reduce)').matches)
  const shell = new Shell(ui)
  shell.resize()
  shell.bridge.start()
  document.fonts.addEventListener('loadingdone', () => {
    shell.painter.lines.clear()
    shell.show()
  })
}

run().catch(error => {
  console.error(error)
  const notice = byId('notice')
  notice.textContent = `Slice Player could not start: ${error.message}`
  notice.hidden = false
})
