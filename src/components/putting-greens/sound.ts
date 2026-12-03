/** Synthesised putting sounds. No audio files: a short click and a cup rattle. */
let ctx: AudioContext | undefined

function audio() {
	try {
		ctx ??= new AudioContext()
		// 'suspended' before a first gesture, 'interrupted' (Safari) after a call or device change.
		if (ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {}) // still blocked: stay silent
		return ctx
	} catch {
		return undefined // no Web Audio: stay silent
	}
}

/** One decaying sine tone. */
interface ToneOptions {
	freq: number
	start: number
	len: number
	gain: number
	type?: OscillatorType
}

function tone(c: AudioContext, { freq, start, len, gain, type = 'sine' }: ToneOptions) {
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
	tone(c, { freq: 700, start: t, len: 0.03, gain: 0.15, type: 'triangle' })
	tone(c, { freq: 150, start: t, len: 0.1, gain: 0.4 })
}

/** Wedge nips a chip: a crisp, brighter click with a short whoosh of turf. */
export function playChip() {
	const c = audio()
	if (!c) return
	const t = c.currentTime
	tone(c, { freq: 1400, start: t, len: 0.025, gain: 0.12, type: 'triangle' })
	tone(c, { freq: 260, start: t, len: 0.06, gain: 0.3 })
	const o = c.createOscillator()
	const g = c.createGain()
	o.type = 'sawtooth'
	o.frequency.setValueAtTime(900, t + 0.01)
	o.frequency.exponentialRampToValueAtTime(250, t + 0.16)
	g.gain.setValueAtTime(0.0001, t)
	g.gain.exponentialRampToValueAtTime(0.03, t + 0.03)
	g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16)
	o.connect(g).connect(c.destination)
	o.start(t)
	o.stop(t + 0.17)
}

/** Ball comes down on the turf: a soft low thud, louder the harder it falls. */
export function playLand(speed: number) {
	const c = audio()
	if (!c) return
	const t = c.currentTime
	const k = Math.min(1, speed / 8)
	tone(c, { freq: 90, start: t, len: 0.12, gain: 0.15 + 0.4 * k })
	tone(c, { freq: 180, start: t, len: 0.05, gain: 0.1 * k })
}

/** Ball drops in the cup: a hollow plop, then a small rattle. */
export function playHole() {
	const c = audio()
	if (!c) return
	const t = c.currentTime
	tone(c, { freq: 200, start: t, len: 0.14, gain: 0.4 })
	tone(c, { freq: 110, start: t + 0.04, len: 0.2, gain: 0.4 })
	tone(c, { freq: 450, start: t + 0.14, len: 0.05, gain: 0.08, type: 'triangle' })
	tone(c, { freq: 350, start: t + 0.2, len: 0.05, gain: 0.05, type: 'triangle' })
}
