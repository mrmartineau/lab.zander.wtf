/** Synthesised putting sounds. No audio files: a short click and a cup rattle. */
let ctx: AudioContext | undefined

function audio() {
	try {
		ctx ??= new AudioContext()
		if (ctx.state === 'suspended') void ctx.resume()
		return ctx
	} catch {
		return undefined // no Web Audio: stay silent
	}
}

/** One decaying sine tone. */
function tone(c: AudioContext, freq: number, start: number, len: number, gain: number, type: OscillatorType = 'sine') {
	const o = c.createOscillator()
	const g = c.createGain()
	o.type = type
	o.frequency.setValueAtTime(freq, start)
	g.gain.setValueAtTime(gain, start)
	g.gain.exponentialRampToValueAtTime(0.0001, start + len)
	o.connect(g).connect(c.destination)
	o.start(start)
	o.stop(start + len)
}

/** Putter meets ball: a dry tick plus a short low thud. */
export function playHit() {
	const c = audio()
	if (!c) return
	const t = c.currentTime
	tone(c, 700, t, 0.03, 0.15, 'triangle')
	tone(c, 150, t, 0.1, 0.4)
}

/** Ball drops in the cup: a hollow plop, then a small rattle. */
export function playHole() {
	const c = audio()
	if (!c) return
	const t = c.currentTime
	tone(c, 200, t, 0.14, 0.4)
	tone(c, 110, t + 0.04, 0.2, 0.4)
	tone(c, 450, t + 0.14, 0.05, 0.08, 'triangle')
	tone(c, 350, t + 0.2, 0.05, 0.05, 'triangle')
}
