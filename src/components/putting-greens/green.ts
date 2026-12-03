/**
 * Pure putting logic: geometry, the green surface, pin and ball placement and
 * the rolling physics. No three.js, so green.check.ts can run it in Node.
 * Units are metres and seconds. x points east, y points north, h is height.
 */

export type Pt = [number, number]
export type Poly = Pt[]
export interface HoleData {
	n: number
	name?: string
	par: number | null
	area: number
	outline: Poly
	approach: Pt
	bunkers: Poly[]
	fairway: Poly[]
	water: Poly[]
	woods: Poly[]
	greens: Poly[]
	trees: Pt[]
	/** The green's centre, [lat, lon]: the origin of these local metres. */
	at?: [lat: number, lon: number]
	/** Surveyed heights, added at run time from lidar/<course>.json. */
	lidar?: { fine: Grid; coarse: Grid }
}
/** Heights in cm on a regular grid in local metres, row by row from (x0, y0). */
export interface Grid {
	x0: number
	y0: number
	step: number
	w: number
	h: number
	z: number[]
}
export interface CourseData {
	id: string
	name: string
	major: string
	stimp: number
	holes: HoleData[]
}

/** The game's rules: the leaderboard ranks rounds under the current rules apart (migrations/0002). */
export const RULES_VERSION = 2

export const CUP_R = 0.054
export const BALL_R = 0.02135
const G = 9.81
const ROLL = 5 / 7 // a rolling solid sphere feels 5/7 of the slope's pull
const FT = 0.3048
const STIMP_V = 1.83 // m/s, ball speed leaving a stimpmeter

// --- random ------------------------------------------------------------------
export function hash(s: string) {
	let h = 2166136261
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
	return h >>> 0
}
export function rng(seed: number) {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

// --- geometry ----------------------------------------------------------------
export function inside([x, y]: Pt, poly: Poly) {
	let c = false
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const [xi, yi] = poly[i]
		const [xj, yj] = poly[j]
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
	}
	return c
}
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
	const dx = bx - ax
	const dy = by - ay
	const l = dx * dx + dy * dy
	const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0
	return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}
/** Distance to the edge: negative inside the polygon, positive outside. */
export function signedDist(p: Pt, poly: Poly) {
	let d = Infinity
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		d = Math.min(d, segDist(p[0], p[1], poly[j][0], poly[j][1], poly[i][0], poly[i][1]))
	}
	return inside(p, poly) ? -d : d
}
export function bounds(poly: Poly) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
	for (const [x, y] of poly) {
		x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
	}
	return { x0, y0, x1, y1 }
}
const smooth = (e0: number, e1: number, x: number) => {
	const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
	return t * t * (3 - 2 * t)
}

/** Bilinear height in metres at (x, y), clamped to the grid. */
export function sampleGrid(g: Grid, x: number, y: number) {
	const fx = Math.max(0, Math.min(g.w - 1.0001, (x - g.x0) / g.step))
	const fy = Math.max(0, Math.min(g.h - 1.0001, (y - g.y0) / g.step))
	const i = Math.floor(fx)
	const j = Math.floor(fy)
	const tx = fx - i
	const ty = fy - j
	const z = (a: number, b: number) => g.z[(j + b) * g.w + i + a]
	return ((z(0, 0) * (1 - tx) + z(1, 0) * tx) * (1 - ty) + (z(0, 1) * (1 - tx) + z(1, 1) * tx) * ty) / 100
}

// --- pin and ball ------------------------------------------------------------
/** Steepest spot a pin may go: tour setups keep the cup on about 3% or less. */
const PIN_SLOPE = 0.03
const BALL_SLOPE = 0.08

/** How far past the green's edge the opening pitch starts, in metres. */
const PITCH_OFF = [10, 20]
/** Further off the green than this, a ball is lost. */
const LOST_OFF = 30

/**
 * A spot for the opening pitch: on fairway or rough PITCH_OFF metres off the
 * green, on the side the hole is played from (`from`, in the green's local
 * metres) where there is one.
 */
function pitchSpot(outline: Poly, from: Pt, rand: () => number, s: Surface): Pt | undefined {
	const { x0, y0, x1, y1 } = bounds(outline)
	const line = Math.atan2(from[1], from[0])
	const spots: { p: Pt; fair: boolean; ahead: boolean }[] = []
	for (let x = x0 - PITCH_OFF[1]; x <= x1 + PITCH_OFF[1]; x++)
		for (let y = y0 - PITCH_OFF[1]; y <= y1 + PITCH_OFF[1]; y++) {
			const e = s.edge(x, y)
			if (e < PITCH_OFF[0] || e > PITCH_OFF[1]) continue
			const lie = s.lie(x, y)
			if (lie !== 'fairway' && lie !== 'rough') continue
			// Long grass holds a ball on steep ground: keep within half what it takes to start it rolling.
			if (G * ROLL * Math.hypot(...slope(s, x, y)) > (s.friction * LIE_FRICTION[lie] * STATIC) / 2) continue
			const a = Math.atan2(y, x) - line
			spots.push({ p: [x, y], fair: lie === 'fairway', ahead: Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) < Math.PI / 3 })
		}
	// Fairway on the line of play, then any lie on it, then anywhere round the green.
	const pool = [spots.filter((c) => c.fair && c.ahead), spots.filter((c) => c.ahead), spots].find((p) => p.length)
	return pool?.[Math.floor(rand() * pool.length)].p
}

/**
 * Pin: a random spot at least 3 m inside the edge (less on tiny greens), and,
 * given the surface, no steeper than PIN_SLOPE where the green allows it.
 * Ball: given the surface and where the hole is played `from`, off the green
 * for a pitch (see pitchSpot). Otherwise on the green, as far from the pin as
 * the green allows, picked at random among spots within a metre of that
 * farthest distance.
 */
export function placeHole(outline: Poly, rand: () => number, surface?: Surface, from?: Pt) {
	const { x0, y0, x1, y1 } = bounds(outline)
	const cells: { p: Pt; d: number }[] = []
	for (let x = x0; x <= x1; x += 0.5)
		for (let y = y0; y <= y1; y += 0.5) {
			const p: Pt = [x, y]
			const d = signedDist(p, outline)
			if (d < -0.6) cells.push({ p, d })
		}
	const deepest = Math.min(...cells.map((c) => c.d))
	const margin = Math.max(deepest * 0.6, -3) // 3 m in, or 60% of the way in on narrow greens
	let pins = cells.filter((c) => c.d <= margin)
	if (surface) {
		const flat = pins.filter((c) => Math.hypot(...slope(surface, c.p[0], c.p[1])) <= PIN_SLOPE)
		if (flat.length >= 4) pins = flat
	}
	const pin = pins[Math.floor(rand() * pins.length)].p
	const off = surface && from && pitchSpot(outline, from, rand, surface)
	if (off) return { pin, ball: off, distance: Math.hypot(off[0] - pin[0], off[1] - pin[1]) }
	// The ball starts somewhere it can rest.
	let spots = cells
	if (surface) {
		const ok = cells.filter((c) => Math.hypot(...slope(surface, c.p[0], c.p[1])) <= BALL_SLOPE)
		if (ok.length) spots = ok
	}
	const far = spots.map((c) => ({ p: c.p, r: Math.hypot(c.p[0] - pin[0], c.p[1] - pin[1]) }))
	const max = Math.max(...far.map((f) => f.r))
	const pick = far.filter((f) => f.r >= max - 1)
	const ball = pick[Math.floor(rand() * pick.length)].p
	return { pin, ball, distance: Math.hypot(ball[0] - pin[0], ball[1] - pin[1]) }
}

// --- surface -----------------------------------------------------------------
export type Lie = 'green' | 'fringe' | 'fairway' | 'rough' | 'bunker' | 'water'
export interface Surface {
	height(x: number, y: number): number
	lie(x: number, y: number): Lie
	/** Distance past the green's edge (negative on the green). */
	edge(x: number, y: number): number
	friction: number
	seed: number
}

/** Rolling deceleration in m/s² for a stimp reading in feet. */
export const stimpDecel = (stimp: number) => (STIMP_V * STIMP_V) / (2 * stimp * FT)

/** Side of the square of ground modelled round each green, in metres. */
export const WORLD = 160
const HILLS: Record<string, number> = { birkdale: 3.5, augusta: 2, shinnecock: 1.6, aronimink: 1.2 }

const LIE_FRICTION: Record<Lie, number> = { green: 1, fringe: 3, fairway: 3.5, rough: 10, bunker: 30, water: 40 }

/**
 * The green's contours are made up but fixed per hole (seeded by course and
 * hole): an overall tilt, a few soft rolls, sometimes a tier. Off the green
 * the ground falls away, and bunkers are dug in.
 * With LiDAR (hole.lidar) the surveyed heights replace all of that.
 */
export function makeSurface(courseId: string, hole: HoleData, stimp: number, flat = false): Surface {
	const seed = hash(`${courseId}-${hole.n}`)
	const r = rng(seed)
	const { x0, y0, x1, y1 } = bounds(hole.outline)
	const size = Math.max(x1 - x0, y1 - y0)
	const ang = r() * Math.PI * 2
	const tilt = flat ? 0 : 0.006 + r() * 0.016
	const tx = Math.cos(ang) * tilt
	const ty = Math.sin(ang) * tilt
	const bumps = flat
		? []
		: Array.from({ length: 2 + Math.floor(r() * 3) }, () => ({
				x: x0 + r() * (x1 - x0),
				y: y0 + r() * (y1 - y0),
				a: (r() < 0.5 ? -1 : 1) * (0.06 + r() * 0.14),
				s2: (size * (0.12 + r() * 0.12)) ** 2,
			}))
	// A tier: a ridge across the green through a point near the middle.
	const tier =
		!flat && r() < 0.35
			? { a: r() * Math.PI * 2, o: (r() - 0.5) * size * 0.3, h: 0.15 + r() * 0.15, w: 2.5 + r() * 2 }
			: null
	const cx = (x0 + x1) / 2
	const cy = (y0 + y1) / 2

	// Rolling ground away from the green: dunes at Birkdale, hills elsewhere.
	const hillAmp = HILLS[courseId] ?? 1
	const hills = Array.from({ length: 3 }, () => ({
		a: r() * Math.PI * 2,
		k: (Math.PI * 2) / (25 + r() * 40),
		p: r() * Math.PI * 2,
	}))

	const edge = (x: number, y: number) => signedDist([x, y], hole.outline)
	const boxed = (polys: Poly[]) => polys.map((p) => ({ p, b: bounds(p) }))
	const bunkers = boxed(hole.bunkers)
	const water = boxed(hole.water)
	const fairway = boxed(hole.fairway)
	const near = (polys: { p: Poly; b: ReturnType<typeof bounds> }[], x: number, y: number) =>
		polys.filter(({ b }) => x > b.x0 - 2 && x < b.x1 + 2 && y > b.y0 - 2 && y < b.y1 + 2).map(({ p }) => p)

	const lidar = flat ? undefined : hole.lidar
	/** Surveyed ground: the 1 m grid near the green, the 4 m grid past it. */
	function surveyed(x: number, y: number) {
		const { fine, coarse } = lidar!
		// How far inside the fine grid's box, in metres; blend over its outer 3 m.
		const inBox = Math.min(x - fine.x0, fine.x0 + (fine.w - 1) * fine.step - x, y - fine.y0, fine.y0 + (fine.h - 1) * fine.step - y)
		const w = smooth(0, 3, inBox)
		let h = sampleGrid(coarse, x, y)
		if (w > 0) h += (sampleGrid(fine, x, y) - h) * w
		// Down to the far ground's level at the map's edge, so it meets the far ring.
		// ponytail: a steep bank where the real ground is far above or below -0.35.
		h = -0.35 + (h + 0.35) * smooth(WORLD / 2, WORLD / 2 - 14, Math.max(Math.abs(x), Math.abs(y)))
		for (const w of near(water, x, y)) h -= 0.6 * smooth(0.5, -1, signedDist([x, y], w))
		return h
	}

	function height(x: number, y: number) {
		if (lidar) return surveyed(x, y)
		const e = edge(x, y)
		let h = tx * x + ty * y
		for (const b of bumps) h += b.a * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.s2))
		if (tier) {
			const d = (x - cx) * Math.cos(tier.a) + (y - cy) * Math.sin(tier.a) - tier.o
			h += tier.h * smooth(-tier.w / 2, tier.w / 2, d)
		}
		// The green's own contours fade out away from it.
		h *= smooth(25, 8, e)
		// Greens sit up a touch: the ground rolls away past the collar.
		h -= 0.35 * smooth(1.2, 9, e)
		if (!flat) {
			let hh = 0
			for (const w of hills) hh += Math.sin((x * Math.cos(w.a) + y * Math.sin(w.a)) * w.k + w.p)
			// Flat again at the map's edge, so it meets the far ground.
			h += (hh / 3) * hillAmp * smooth(10, 30, e) * smooth(WORLD / 2 - 4, WORLD / 2 - 18, Math.max(Math.abs(x), Math.abs(y)))
		}
		for (const b of near(bunkers, x, y)) {
			const d = signedDist([x, y], b)
			h += 0.1 * smooth(1.5, 0.2, d) * smooth(-0.6, 0.2, d) // lip
			h -= 0.55 * smooth(0.2, -1.4, d)
		}
		for (const w of near(water, x, y)) h -= 0.6 * smooth(0.5, -1, signedDist([x, y], w))
		return h
	}

	function lie(x: number, y: number): Lie {
		const p: Pt = [x, y]
		const e = edge(x, y)
		if (e <= 0) return 'green'
		for (const w of near(water, x, y)) if (inside(p, w)) return 'water'
		for (const b of near(bunkers, x, y)) if (inside(p, b)) return 'bunker'
		if (e < 1.5) return 'fringe'
		for (const f of near(fairway, x, y)) if (inside(p, f)) return 'fairway'
		return 'rough'
	}

	return { height, lie, edge, friction: stimpDecel(stimp), seed }
}

export function slope(s: Surface, x: number, y: number): Pt {
	const e = 0.05
	return [(s.height(x + e, y) - s.height(x - e, y)) / (2 * e), (s.height(x, y + e) - s.height(x, y - e)) / (2 * e)]
}

// --- physics -----------------------------------------------------------------
export interface Ball {
	x: number
	y: number
	vx: number
	vy: number
	/** Height above the ground and climb speed, while a chip is in the air. */
	z?: number
	vz?: number
	/** The chip has landed once: the next landing ends the bounce. */
	bounced?: boolean
	/** A chip's backspin, 0 (a little) to 1 (a fair amount). */
	spin?: number
}
export type Roll = 'rolling' | 'stopped' | 'holed' | 'lost'

/** Speed that rolls a ball `d` metres on a flat green: the putter's power scale. */
export const speedFor = (s: Surface, d: number) => Math.sqrt(2 * s.friction * d)

/** Off the green and the fringe the ball is chipped, not putted. */
export const isChip = (lie: Lie) => lie !== 'green' && lie !== 'fringe'

const deg = (d: number) => Math.tan((d * Math.PI) / 180)
const LOFT: Partial<Record<Lie, number>> = { bunker: deg(60) } // a splash out of sand flies higher
const CHIP_LOFT = deg(40)
const BITE = 0.45 // share of the ground speed kept on landing
const BOUNCE = 0.2 // share of the fall speed kept for the one hop
// Backspin grips when the hop lands. Share of the ground speed kept, from a
// little spin (it releases) to a fair amount (it checks and draws back a touch).
const KEEP_LITTLE = 0.5
const KEEP_LOTS = -0.15
const keepFor = (spin: number) => KEEP_LITTLE + (KEEP_LOTS - KEEP_LITTLE) * spin
/** Mean of keep·|keep| over spin spread evenly from 0 to 1: the run-out the meter allows for. */
const KEEP2 = (KEEP_LITTLE ** 3 + KEEP_LOTS ** 3) / 3 / (KEEP_LITTLE - KEEP_LOTS)

/**
 * Launch for a chip from `lie` that carries, hops once and runs out to `d`
 * metres on a flat green, given average backspin. With t the loft's tangent:
 * flight 2h²t/G, hop 2h²·BITE·BOUNCE·t/G and roll (h·BITE·keep)²/2f all
 * scale with h², so h comes straight from d. The real spin moves the finish
 * about 10% short to 20% long.
 */
export function chipFor(s: Surface, d: number, lie: Lie) {
	const t = LOFT[lie] ?? CHIP_LOFT
	const k = ((2 * t) / G) * (1 + BITE * BOUNCE) + (BITE * BITE * KEEP2) / (2 * s.friction)
	const h = Math.sqrt(d / k)
	return { h, vz: h * t }
}

const CAPTURE = 1.3 // m/s: faster than this and the ball lips out
// A ball at rest sits down in the grass: it takes more slope to start it
// than to keep it rolling. About 9.5% at stimp 13, so it rests where real
// balls do on Augusta's steep greens.
const STATIC = 1.6

/**
 * Advance the ball by dt. Gravity pulls along the slope; friction slows it
 * by the lie. It drops when it crosses the cup slowly enough. Lost means it
 * went in water or ran far off the green.
 */
export function step(b: Ball, s: Surface, pin: Pt, dt: number, rand = Math.random): Roll {
	if (b.z || b.vz) {
		// In the air: no slope, no friction, no cup. Height is above the ground below.
		b.x += b.vx * dt
		b.y += b.vy * dt
		b.z = (b.z ?? 0) + b.vz! * dt - (G * dt * dt) / 2
		b.vz! -= G * dt
		if (b.z <= 0) {
			b.z = 0
			// Landed in the cup on the fly: the ground step only drops balls rolling in from outside it.
			if (Math.hypot(b.x - pin[0], b.y - pin[1]) < CUP_R) {
				b.x = pin[0]
				b.y = pin[1]
				b.vx = b.vy = b.vz = 0
				return 'holed'
			}
			// Into the water: no hopping back out.
			if (s.lie(b.x, b.y) === 'water') return 'lost'
			if (b.bounced) {
				b.vz = 0
				const keep = keepFor(b.spin ?? 0.5)
				b.vx *= keep
				b.vy *= keep
			} else {
				b.bounced = true
				b.vz = -b.vz! * BOUNCE
				b.vx *= BITE
				b.vy *= BITE
			}
		}
		return 'rolling'
	}
	const [gx, gy] = slope(s, b.x, b.y)
	const ax = -G * ROLL * gx
	const ay = -G * ROLL * gy
	const lie = s.lie(b.x, b.y)
	if (lie === 'water') return 'lost'
	const fr = s.friction * LIE_FRICTION[lie]
	const v = Math.hypot(b.vx, b.vy)

	if (v < 0.01) {
		// Resting: stays put unless the slope beats static friction.
		if (Math.hypot(ax, ay) <= fr * STATIC) {
			b.vx = b.vy = 0
			return 'stopped'
		}
	}
	const ux = v > 1e-6 ? b.vx / v : 0
	const uy = v > 1e-6 ? b.vy / v : 0
	let nvx = b.vx + (ax - fr * ux) * dt
	let nvy = b.vy + (ay - fr * uy) * dt
	// Friction can stop the ball but never reverse it within one step.
	if (v > 1e-6 && nvx * ux + nvy * uy < 0 && Math.hypot(ax, ay) <= fr * STATIC) nvx = nvy = 0
	const ox = b.x
	const oy = b.y
	b.x += ((b.vx + nvx) / 2) * dt
	b.y += ((b.vy + nvy) / 2) * dt
	b.vx = nvx
	b.vy = nvy

	// Cup: closest approach of this step's path to the pin.
	const dx = b.x - ox
	const dy = b.y - oy
	const l = dx * dx + dy * dy
	const t = l ? Math.max(0, Math.min(1, ((pin[0] - ox) * dx + (pin[1] - oy) * dy) / l)) : 0
	const cx = ox + t * dx - pin[0]
	const cy = oy + t * dy - pin[1]
	const miss = Math.hypot(cx, cy)
	// Only a ball entering the cup counts: one that just lipped out is still over it.
	if (miss < CUP_R && Math.hypot(ox - pin[0], oy - pin[1]) >= CUP_R) {
		const speed = Math.hypot(b.vx, b.vy)
		// A dead-centre ball can be going a bit quicker and still drop.
		if (speed < CAPTURE * (1 + 0.5 * (1 - miss / CUP_R))) {
			b.x = pin[0]
			b.y = pin[1]
			b.vx = b.vy = 0
			return 'holed'
		}
		// Lip out: turned away from the cup's centre and slowed.
		const turn = (miss / CUP_R) * 0.9 * (cx * b.vy - cy * b.vx > 0 ? -1 : 1) + (rand() - 0.5) * 0.2
		const c = Math.cos(turn)
		const sn = Math.sin(turn)
		const vx = b.vx * c - b.vy * sn
		b.vy = (b.vx * sn + b.vy * c) * 0.6
		b.vx = vx * 0.6
	}
	if (s.edge(b.x, b.y) > LOST_OFF) return 'lost'
	return Math.hypot(b.vx, b.vy) < 0.005 && Math.hypot(ax, ay) <= fr * STATIC ? 'stopped' : 'rolling'
}

/** Run a whole putt to the end. Returns where it finished and how. */
export function simulate(b: Ball, s: Surface, pin: Pt, dt = 1 / 240, max = 60) {
	let state: Roll = 'rolling'
	for (let t = 0; t < max && state === 'rolling'; t += dt) state = step(b, s, pin, dt)
	return state
}
