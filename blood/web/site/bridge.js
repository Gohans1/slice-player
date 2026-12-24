// Carries out what the program asks for: requests to the server, its live news, timers, the clipboard
// and sound. What comes of it goes back to the program as a message.
import { Player } from './player.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export class Bridge {
  // `stepAfter` draws what a message changed.
  constructor(wasm, stepAfter) {
    this.wasm = wasm
    this.stepAfter = stepAfter
    this.buffer = { at: 0, size: 0 }
    this.isCarryingOut = false
    // The files the program knows by a number, and the requests that can be broken off
    this.files = new Map()
    this.transfers = new Map()
    this.player = new Player(news => this.tell({ type: 'played', news }))
    this.studioPlayer = new Player(news => this.tell({ type: 'studio_played', news }), 50)
    this.listenForMediaKeys()
    this.listenForFiles()
  }

  start() {
    this.tell({
      type: 'start', languages: [...navigator.languages], seed: Math.floor(Math.random() * 2 ** 48),
      utc_offset_minutes: -new Date().getTimezoneOffset(), unix_ms: Date.now(),
    })
    addEventListener('beforeunload', e => { if (this.wasm.exports.is_busy(this.wasm.handle)) e.preventDefault() })
    addEventListener('pagehide', () => {
      this.isLeaving = true
      this.tell({ type: 'leaving' })
    })
  }

  room(size) {
    const { exports } = this.wasm
    if (this.buffer.size < size) {
      if (this.buffer.at) exports.blood_free(this.buffer.at, this.buffer.size)
      this.buffer = { at: exports.blood_alloc(size * 2, 16) >>> 0, size: size * 2 }
    }
    return this.buffer.at
  }

  tell(message) { this.tellText(JSON.stringify(message)) }

  tellText(text) {
    const { exports, handle, guard } = this.wasm
    const bytes = encoder.encode(text)
    const at = this.room(bytes.length)
    new Uint8Array(exports.memory.buffer, at, bytes.length).set(bytes)
    const isRead = guard(() => exports.tell(handle, BigInt(Math.round(performance.now() * 1e6)), at, bytes.length))
    if (!isRead) console.error('The program could not read a message', text.slice(0, 400))
    this.stepAfter()
  }

  carryOutOrders() {
    // An order can be answered at once, and its answer bring more orders: these wait for their turn
    if (this.isCarryingOut) return
    this.isCarryingOut = true
    try {
      for (let orders = this.takeOrders(); orders.length; orders = this.takeOrders()) {
        for (const order of orders) this.carryOut(order)
      }
    } finally {
      this.isCarryingOut = false
    }
  }

  takeOrders() {
    const { exports, handle, guard } = this.wasm
    const size = guard(() => exports.orders_len(handle)) >>> 0
    if (!size) return []
    const at = this.room(size)
    guard(() => exports.read_orders(handle, at, size))
    return decoder.decode(new Uint8Array(exports.memory.buffer, at, size)).trimEnd().split('\n').map(line => JSON.parse(line))
  }

  carryOut(order) {
    switch (order.type) {
      case 'ask': return void this.ask(order.id, order.request)
      case 'start_timer': return void setTimeout(() => this.tell({ type: 'elapsed', id: order.id }), order.after_ms)
      case 'copy_text': return void navigator.clipboard?.writeText(order.text).then(() => this.tell({ type: 'copied', id: order.id }), console.warn)
      case 'abandon': return this.transfers.get(order.id)?.abort()
      case 'pick_files': return this.pickFiles(order.purpose)
      case 'connect': return this.connect()
      case 'player': return this.player.carryOut(order.order)
      case 'studio_player': return this.studioPlayer.carryOut(order.order)
      case 'show_media': return this.showMedia(order)
    }
  }

  async ask(id, request) {
    let answer, body
    const transfer = new AbortController()
    this.transfers.set(id, transfer)
    try {
      if (request.type === 'export_library') {
        answer = await fetch('/api/library/export', { signal: transfer.signal })
        if (answer.ok) {
          await this.download(answer)
          body = '{"type":"done"}'
        }
      } else {
        const { url, options } = this.sending(request)
        answer = await fetch(url, { method: 'POST', signal: transfer.signal, ...options })
      }
      body ??= await answer.text()
    } catch (error) {
      if (transfer.signal.aborted) return
      return this.tell({ type: 'unreachable', id, reason: String(error?.message ?? error) })
    } finally {
      this.transfers.delete(id)
    }
    if (answer.ok) return this.tellText(`{"type":"replied","id":${id},"reply":${body}}`)
    let message = body
    try { message = JSON.parse(body).error ?? body } catch {}
    this.tell({ type: 'refused', id, status: answer.status, message })
  }

  // Files go as the body of a request of their own.
  sending(request) {
    const [url, picked] = request.type === 'upload_tracks' ? ['/api/upload', request.files[0]]
      : request.type === 'restore_library' ? ['/api/library/import', request.file] : ['/api/request']
    if (!picked) {
      const body = JSON.stringify(request)
      // What is sent while the page closes arrives only if it's kept alive, and browsers keep 64 KB
      return { url, options: { headers: { 'Content-Type': 'application/json' }, body, keepalive: this.isLeaving && body.length < 20_000 } }
    }
    return {
      url: `${url}?name=${encodeURIComponent(picked.name)}`,
      options: { headers: { 'Content-Type': 'application/octet-stream' }, body: this.files.get(picked.source) },
    }
  }

  async download(answer) {
    const name = /filename="([^"]+)"/.exec(answer.headers.get('Content-Disposition'))?.[1] ?? 'slice-player-backup.tar.gz'
    const link = document.createElement('a')
    link.href = URL.createObjectURL(await answer.blob())
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  }

  numbered(files) {
    return [...files].map(file => {
      const source = String(this.files.size)
      this.files.set(source, file)
      return { name: file.name, size: file.size, source }
    })
  }

  pickFiles(purpose) {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = purpose === 'songs'
    input.accept = purpose === 'songs' ? '.flac,audio/flac,.mp3,.m4a,.wav,.ogg,.opus,.webm,.aac,.mp4,video/mp4' : '.tar.gz,.tar,application/gzip,application/x-tar'
    input.onchange = () => { if (input.files.length) this.tell({ type: 'picked', purpose, files: this.numbered(input.files) }) }
    input.click()
  }

  listenForFiles() {
    let areOver = false
    const tellOver = now => {
      if (now === areOver) return
      areOver = now
      this.tell({ type: 'files_over', are_over: now })
    }
    const holdsFiles = e => e.dataTransfer?.types.includes('Files')
    addEventListener('dragover', e => {
      if (!holdsFiles(e)) return
      e.preventDefault()
      tellOver(true)
    })
    addEventListener('dragleave', e => { if (!e.relatedTarget) tellOver(false) })
    addEventListener('drop', e => {
      if (!holdsFiles(e)) return
      e.preventDefault()
      areOver = false
      this.tell({ type: 'dropped', files: this.numbered(e.dataTransfer.files) })
    })
  }

  connect() {
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
    let isOpen = false
    socket.onmessage = ({ data }) => {
      if (!isOpen) {
        isOpen = true
        this.tell({ type: 'connected' })
        if (JSON.parse(data).type === 'connected') return
      }
      this.tellText(`{"type":"happened","event":${data}}`)
    }
    socket.onclose = () => this.tell({ type: 'disconnected' })
  }

  showMedia({ title, artist, cover_url: src, is_playing: isPlaying }) {
    const { mediaSession } = navigator
    if (!mediaSession) return
    mediaSession.metadata = title ? new MediaMetadata({ title, artist, artwork: src ? [{ src }] : [] }) : null
    mediaSession.playbackState = !title ? 'none' : isPlaying ? 'playing' : 'paused'
  }

  listenForMediaKeys() {
    const { mediaSession } = navigator
    if (!mediaSession) return
    const keys = { play: 'play', pause: 'pause', nexttrack: 'next', previoustrack: 'previous' }
    for (const [action, key] of Object.entries(keys)) mediaSession.setActionHandler(action, () => this.tell({ type: 'media', key }))
  }
}
