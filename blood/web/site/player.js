// Plays songs and slices of them. Orders come from the program and news goes back to it, in the terms
// of the package `playback`. Every cut has a fade of a few milliseconds, or it would click.

const SILENT = 0.0001
const FADE_IN = 0.015
const CUT = 0.015
const PAUSE = 0.012
const SEEK = 0.01
const END = 0.06
const LOAD_TIMEOUT_MS = 15000
const SEEK_TIMEOUT_MS = 1500

const streamOf = trackId => `/api/tracks/${encodeURIComponent(trackId)}/stream`

const wait = ms => new Promise(done => setTimeout(done, ms))
const safeVolume = volume => Number.isFinite(volume) ? Math.min(Math.max(volume, 0), 1) : 0.5
const curved = volume => safeVolume(volume) ** 2

// Equal power: the summed loudness of two songs crossing stays even.
function curve(isIn, from) {
  return Float32Array.from({ length: 64 }, (_, i) => {
    const angle = i / 63 * Math.PI / 2
    return isIn ? Math.sin(angle) : from * Math.cos(angle)
  })
}

// Resolves with the first of `names` to happen on `target`, or null after `ms`.
function eventOf(target, names, ms) {
  return new Promise(done => {
    const finish = event => {
      clearTimeout(timer)
      for (const name of names) target.removeEventListener(name, finish)
      done(event?.type ?? null)
    }
    const timer = setTimeout(() => finish(null), ms)
    for (const name of names) target.addEventListener(name, finish)
  })
}

function reasonOf(audio) {
  switch (audio.error?.code) {
    case MediaError.MEDIA_ERR_DECODE: return 'damaged'
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED: return 'unsupported'
    default: return 'unreadable'
  }
}

export class Player {
  // Phases of a song: loading, playing, paused, seeking, ended.
  constructor(tell, timeEventMs = 100) {
    this.tell = tell
    this.timeEventMs = timeEventMs
    this.context = null
    this.decks = []
    this.song = null
    this.fading = null
    // The next song, until a deck is free to load it
    this.upcoming = null
    this.crossfade = 0
    this.master = 0.5
    this.ticker = new Worker('ticker.js')
    this.ticker.onmessage = () => this.tick()
    // Sound is allowed only after the page was clicked or a key was pressed
    const allow = () => this.context?.resume()
    addEventListener('pointerdown', allow)
    addEventListener('keydown', allow)
  }

  open() {
    if (this.context) return
    this.context = new AudioContext()
    this.masterGain = this.context.createGain()
    this.masterGain.gain.value = curved(this.master)
    this.masterGain.connect(this.context.destination)
    this.decks = [this.makeDeck(), this.makeDeck()]
  }

  makeDeck() {
    const audio = new Audio()
    audio.preload = 'auto'
    const fade = this.context.createGain(), level = this.context.createGain()
    fade.gain.value = SILENT
    this.context.createMediaElementSource(audio).connect(fade).connect(level).connect(this.masterGain)
    const deck = { audio, fade, level, url: '', from: 0, isRetried: false }
    const isCurrent = () => this.song?.deck === deck
    // A download that stands still is started over once: a hidden page can wait for it until it's looked at again
    audio.addEventListener('stalled', () => {
      if (!deck.url || deck.isRetried || audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return
      if (isCurrent() && this.song.phase !== 'loading') return
      this.setSource(deck, deck.url, deck.from)
      deck.isRetried = true
    })
    audio.addEventListener('waiting', () => { if (isCurrent() && this.song.phase === 'playing') this.tell({ type: 'buffering', is_buffering: true }) })
    audio.addEventListener('playing', () => { if (isCurrent()) this.tell({ type: 'buffering', is_buffering: false }) })
    audio.addEventListener('ended', () => { if (isCurrent() && this.song.phase === 'playing') this.finish() })
    audio.addEventListener('error', () => {
      if (!isCurrent() || !deck.url || this.song.phase === 'loading') return
      this.fail(reasonOf(audio))
    })
    return deck
  }

  carryOut(order) {
    switch (order.type) {
      case 'play': return void this.play(order)
      case 'prepare': {
        this.upcoming = { url: streamOf(order.track_id), from: order.from }
        return this.prepare()
      }
      case 'pause': return this.pause()
      case 'resume': return void this.resume()
      case 'seek': return void this.seek(order.seconds)
      case 'set_slice': {
        if (this.song) Object.assign(this.song, { start: order.start, end: order.end })
        return
      }
      case 'set_crossfade': {
        this.crossfade = order.seconds > 0 ? order.seconds : 0
        return
      }
      case 'set_volume': {
        if (!this.song) return
        this.song.volume = order.volume
        this.setLevel(this.song)
        return
      }
      case 'set_master_volume': {
        this.master = order.volume
        if (this.context) this.masterGain.gain.setTargetAtTime(curved(order.volume), this.context.currentTime, 0.01)
        return
      }
      case 'unload': return this.unload()
    }
  }

  setLevel(song) {
    const loudness = song.soundCheck > 0 && Number.isFinite(song.soundCheck) ? song.soundCheck : 1
    song.deck.level.gain.setTargetAtTime(curved(song.volume) * loudness, this.context.currentTime, 0.01)
  }

  fadeTo(deck, value, seconds) {
    const now = this.context.currentTime, gain = deck.fade.gain
    const from = gain.value
    gain.cancelScheduledValues(now)
    gain.setValueAtTime(from, now)
    gain.linearRampToValueAtTime(value, now + seconds)
  }

  fadeAlong(deck, isIn, seconds) {
    const now = this.context.currentTime, gain = deck.fade.gain
    const from = gain.value
    gain.cancelScheduledValues(now)
    gain.setValueCurveAtTime(curve(isIn, from), now, seconds)
  }

  crossfadeOf(song) { return Math.min(this.crossfade, (song.end - song.start) / 2) }

  // Loads the next song into the deck that is free, once the song crossing out has left it.
  prepare() {
    if (!this.upcoming || !this.song || this.fading) return
    const { url, from } = this.upcoming
    this.upcoming = null
    const deck = this.decks.find(other => other !== this.song.deck)
    deck.audio.pause()
    if (deck.url !== url || deck.audio.error) this.setSource(deck, url, from)
    else deck.audio.currentTime = from
  }

  setSource(deck, url, from) {
    Object.assign(deck, { url, from, isRetried: false })
    deck.audio.src = url
    deck.audio.currentTime = from
  }

  // Resolves with what went wrong, or null once the deck can play.
  async load(deck, url, from) {
    const { audio } = deck
    if (deck.url !== url || audio.error) this.setSource(deck, url, from)
    if (audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return null
    const news = await eventOf(audio, ['canplay', 'error'], LOAD_TIMEOUT_MS)
    return news === 'canplay' ? null : news ? reasonOf(audio) : 'timed_out'
  }

  async play({ request, track_id, from, start, end, volume, sound_check_gain, is_crossfade }) {
    this.open()
    void this.context.resume()
    const before = this.song
    const crossing = is_crossfade && before?.phase === 'playing' ? this.crossfadeOf(before) : 0
    const url = streamOf(track_id)
    this.upcoming = null
    this.endFading(CUT)
    let deck = before?.deck ?? this.decks[0]
    const other = this.decks.find(one => one !== deck)
    if (crossing > 0) {
      const left = Math.max(before.end - deck.audio.currentTime, 0.05)
      this.fadeAlong(deck, false, left)
      this.fading = { deck, timer: setTimeout(() => this.endFading(0), left * 1000 + 20) }
      deck = other
    } else if (other.url === url && !other.audio.error) {
      this.silence(deck, CUT)
      deck = other
    }
    const song = { request, deck, start, end, volume, soundCheck: sound_check_gain, phase: 'loading', isPaused: false, isHeard: false, isCrossfadeAsked: false, isFadingOut: false, saidAt: 0 }
    this.song = song
    const { audio } = deck
    if (!crossing && !audio.paused) {
      this.fadeTo(deck, SILENT, CUT)
      await wait(CUT * 1000 + 1)
      if (this.song !== song) return
    }
    audio.pause()
    const error = await this.load(deck, url, from)
    if (this.song !== song) return
    if (error) return this.fail(error)
    await this.moveTo(song, from)
    if (this.song !== song) return
    this.setLevel(song)
    song.crossing = crossing
    if (song.isPaused) song.phase = 'paused'
    else await this.start(song)
  }

  // Goes on from where the song is, with the fade that starts it.
  async start(song) {
    const { deck } = song
    try {
      await deck.audio.play()
    } catch {
      if (this.song === song) this.fail(deck.audio.error ? reasonOf(deck.audio) : 'unreadable')
      return
    }
    if (this.song !== song) return
    if (song.isPaused) return void deck.audio.pause()
    song.phase = 'playing'
    song.isFadingOut = false
    if (song.crossing > 0) this.fadeAlong(deck, true, song.crossing)
    else this.fadeTo(deck, 1, FADE_IN)
    song.crossing = 0
    this.ticker.postMessage(true)
    if (!song.isHeard) {
      song.isHeard = true
      this.tell({ type: 'started', request: song.request })
    }
  }

  async moveTo(song, seconds) {
    const { audio } = song.deck
    const to = Math.min(Math.max(seconds, song.start), Math.max(song.end, song.start))
    if (Math.abs(audio.currentTime - to) <= 0.05) return
    const moved = eventOf(audio, ['seeked', 'error'], SEEK_TIMEOUT_MS)
    audio.currentTime = to
    await moved
  }

  pause() {
    const song = this.song
    if (!song || song.isPaused || song.phase === 'ended') return
    song.isPaused = true
    this.endFading(PAUSE)
    if (song.phase !== 'playing') return
    song.phase = 'paused'
    this.ticker.postMessage(false)
    this.tell({ type: 'time', request: song.request, seconds: song.deck.audio.currentTime })
    this.fadeTo(song.deck, SILENT, PAUSE)
    setTimeout(() => {
      if (song.isPaused && this.song === song) song.deck.audio.pause()
    }, 15)
  }

  async resume() {
    const song = this.song
    if (!song || song.phase === 'ended') return this.tell({ type: 'nothing_loaded' })
    song.isPaused = false
    void this.context.resume()
    if (song.phase === 'paused') await this.start(song)
  }

  async seek(seconds) {
    const song = this.song
    if (!song || !Number.isFinite(seconds) || song.phase === 'ended' || song.phase === 'loading') return
    this.endFading(PAUSE)
    song.isCrossfadeAsked = false
    const turn = song.turn = (song.turn ?? 0) + 1
    if (song.phase === 'playing') {
      song.phase = 'seeking'
      this.fadeTo(song.deck, SILENT, SEEK)
      await wait(SEEK * 1000)
      if (this.song !== song || song.turn !== turn) return
    }
    await this.moveTo(song, seconds)
    if (this.song !== song || song.turn !== turn || song.phase !== 'seeking') return
    song.phase = 'paused'
    if (song.isPaused) song.deck.audio.pause()
    else await this.start(song)
  }

  tick() {
    const song = this.song
    if (song?.phase !== 'playing') return
    const { audio } = song.deck
    if (audio.seeking) return
    const at = audio.currentTime, now = performance.now()
    if (now - song.saidAt >= this.timeEventMs - 5) {
      song.saidAt = now
      this.tell({ type: 'time', request: song.request, seconds: at })
      if (this.song !== song || song.phase !== 'playing') return
    }
    const crossing = this.crossfadeOf(song)
    if (crossing > 0 && !song.isCrossfadeAsked && at >= song.end - crossing) {
      song.isCrossfadeAsked = true
      this.tell({ type: 'crossfade_due', request: song.request })
      if (this.song !== song) return
    }
    if (at >= song.end - END && !song.isFadingOut) {
      song.isFadingOut = true
      this.fadeTo(song.deck, SILENT, Math.max(song.end - at, FADE_IN))
    }
    if (at >= song.end) this.finish()
  }

  finish() {
    const song = this.song
    song.phase = 'ended'
    this.ticker.postMessage(false)
    song.deck.audio.pause()
    this.tell({ type: 'ended', request: song.request })
  }

  fail(error) {
    const song = this.song
    const wasPlaying = song.isHeard
    song.phase = 'ended'
    song.deck.url = ''
    this.ticker.postMessage(false)
    this.tell({ type: 'failed', request: song.request, is_playing: wasPlaying, error })
  }

  // Ends the song that crosses out, if there is one.
  endFading(seconds) {
    if (!this.fading) return
    const { deck, timer } = this.fading
    this.fading = null
    clearTimeout(timer)
    if (seconds) return this.silence(deck, seconds)
    deck.audio.pause()
    this.prepare()
  }

  // Cuts off a deck whose song is over or was replaced.
  silence(deck, seconds) {
    this.fadeTo(deck, SILENT, seconds)
    setTimeout(() => {
      if (this.song?.deck === deck || this.fading?.deck === deck) return
      deck.audio.pause()
      this.prepare()
    }, seconds * 1000 + 5)
  }

  unload() {
    this.endFading(0)
    this.ticker.postMessage(false)
    this.song = null
    this.upcoming = null
    for (const deck of this.decks) {
      deck.url = ''
      deck.audio.pause()
      deck.audio.removeAttribute('src')
      deck.audio.load()
    }
  }
}
