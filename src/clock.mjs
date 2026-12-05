// 确定性虚拟时钟：所有热插拔、EDID 上报、shown 确认都挂在这条时间线上，
// 不使用真实时间或随机数，保证同一场景可重复演练。

export class SimClock {
  #t = 0
  #queue = []
  #seq = 0

  now() {
    return this.#t
  }

  schedule(delayMs, fn, label = 'timer') {
    const id = ++this.#seq
    this.#queue.push({ id, seq: id, at: this.#t + Math.max(0, delayMs), fn, label })
    return id
  }

  advance(ms) {
    const stop = this.#t + ms
    for (;;) {
      this.#queue.sort((a, b) => a.at - b.at || a.seq - b.seq)
      const next = this.#queue[0]
      if (!next || next.at > stop) break
      this.#queue.shift()
      this.#t = next.at
      next.fn()
    }
    this.#t = stop
  }

  runTo(t) {
    this.advance(Math.max(0, t - this.#t))
  }

  pending() {
    return this.#queue.map(({ at, label }) => ({ at, label }))
  }
}
