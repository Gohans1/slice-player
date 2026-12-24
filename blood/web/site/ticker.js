// Ticks while a song plays: browsers slow down the timers of a page in the background, not a worker's.
let timer = null
onmessage = ({ data }) => {
  clearInterval(timer)
  timer = data ? setInterval(() => postMessage(null), 25) : null
}
