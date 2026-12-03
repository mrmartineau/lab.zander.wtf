// Run: node --experimental-strip-types src/components/putting-greens/green.check.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { type Ball, type CourseData, chipFor, makeSurface, placeHole, rng, sampleGrid, signedDist, simulate, slope, speedFor, step, stimpDecel } from './green.ts'

const { courses } = JSON.parse(readFileSync(new URL('./greens.json', import.meta.url), 'utf8')) as { courses: CourseData[] }
assert.equal(courses.length, 4)
for (const c of courses) assert.deepEqual(c.holes.map((h) => h.n), Array.from({ length: 18 }, (_, i) => i + 1), c.id)

// Ball and pin are on the green, and the ball is (near enough) the farthest spot from the pin.
for (const c of courses)
	for (const h of c.holes) {
		const { pin, ball, distance } = placeHole(h.outline, rng(h.n))
		assert.ok(signedDist(pin, h.outline) < 0 && signedDist(ball, h.outline) < 0, `${c.id} ${h.n} on green`)
		for (const p of h.outline) assert.ok(Math.hypot(p[0] - pin[0], p[1] - pin[1]) < distance + 2.5, `${c.id} ${h.n} farthest`)
	}

// Flat green: a ball at stimpmeter speed rolls the stimp distance.
const hole = courses[0].holes[0]
const flat = makeSurface('x', hole, 13, true)
const start = placeHole(hole.outline, rng(1))
assert.ok(Math.abs(stimpDecel(13) - 0.42) < 0.01)
{
	const b: Ball = { x: -5, y: 0, vx: 1.83, vy: 0 }
	assert.equal(simulate(b, flat, [100, 100]), 'stopped')
	const rolled = b.x + 5
	assert.ok(Math.abs(rolled - 13 * 0.3048) < 0.2, `stimp roll ${rolled}`)
}
// speedFor matches: a ball hit for 3 m stops about 3 m away.
{
	const b: Ball = { x: 0, y: 0, vx: speedFor(flat, 3), vy: 0 }
	assert.equal(simulate(b, flat, [100, 100]), 'stopped')
	assert.ok(Math.abs(b.x - 3) < 0.1, `speedFor ${b.x}`)
}
// chipFor matches: a pitch carries most of the way, and with average backspin
// stops about d away. A little spin runs on past d; a fair amount checks it short.
for (const lie of ['fairway', 'bunker'] as const)
for (const d of [5, 15]) {
	const ends = Array.from({ length: 21 }, (_, i) => {
		const { h, vz } = chipFor(flat, d, lie)
		const b: Ball = { x: 0, y: 0, vx: h, vy: 0, vz, spin: i / 20 }
		let landed = 0
		for (let t = 0; t < 60 && !landed; t += 1 / 240) {
			simulate(b, flat, [100, 100], 1 / 240, 1 / 240)
			if (b.bounced) landed = b.x
		}
		assert.ok(landed / d > 0.75 && landed / d < 0.95, `${lie} ${d} carry ${landed}`)
		assert.equal(simulate(b, flat, [100, 100]), 'stopped')
		return b.x
	})
	const mean = ends.reduce((s, x) => s + x, 0) / ends.length
	assert.ok(Math.abs(mean - d) < d * 0.05, `${lie} ${d} mean ${mean}`)
	assert.ok(ends[0] > d * 1.05 && ends[0] < d * 1.3, `${lie} ${d} little spin ${ends[0]}`)
	assert.ok(ends[20] > d * 0.85 && ends[20] < d * 0.97, `${lie} ${d} lots of spin ${ends[20]}`)
}
// A chip flies over the cup rather than dropping in.
{
	const { h, vz } = chipFor(flat, 10, 'rough')
	const b: Ball = { x: start.pin[0] - 1, y: start.pin[1], vx: h, vy: 0, vz }
	assert.notEqual(simulate(b, flat, start.pin), 'holed')
}
// A chip that comes down in the cup stays in.
{
	const b: Ball = { x: start.pin[0], y: start.pin[1], vx: 2, vy: 0, z: 0.01, vz: -3 }
	assert.equal(simulate(b, flat, start.pin), 'holed')
}
// A chip that comes down in water is lost, even with a hop left.
{
	const h = courses.flatMap((c) => c.holes).find((h) => h.water.length)!
	const s = makeSurface('x', h, 13, true)
	const [wx, wy] = h.water[0].reduce(([x, y], p) => [x + p[0] / h.water[0].length, y + p[1] / h.water[0].length], [0, 0])
	assert.equal(s.lie(wx, wy), 'water', 'water centre')
	const b: Ball = { x: wx, y: wy, vx: 2, vy: 0, z: 0.01, vz: -5 }
	assert.equal(step(b, s, [1e3, 1e3], 1 / 240), 'lost', 'lost on landing')
}
// Cup: a slow ball dead at it drops; a fast one does not.
{
	const pin = start.pin
	const slow: Ball = { x: pin[0] - 1, y: pin[1], vx: speedFor(flat, 1.3), vy: 0 }
	assert.equal(simulate(slow, flat, pin), 'holed')
	const fast: Ball = { x: pin[0] - 1, y: pin[1] + 0.03, vx: speedFor(flat, 8), vy: 0 }
	assert.notEqual(simulate(fast, flat, pin), 'holed')
}
// Sloped greens: a ball left on the green settles and never runs forever.
for (const h of courses[1].holes) {
	const s = makeSurface('aronimink', h, 12)
	const { ball } = placeHole(h.outline, rng(7))
	const b: Ball = { x: ball[0], y: ball[1], vx: 0, vy: 0 }
	assert.equal(simulate(b, s, [1e3, 1e3]), 'stopped', `hole ${h.n} settles`)
}
// LiDAR: the sampler interpolates, and pins go on spots of 3% or less.
{
	const g = { x0: 0, y0: 0, step: 2, w: 2, h: 2, z: [0, 100, 200, 300] }
	assert.ok(Math.abs(sampleGrid(g, 1, 1) - 1.5) < 1e-9, 'bilinear centre')
	assert.ok(Math.abs(sampleGrid(g, 9, -9) - 1) < 1e-3, 'clamped corner')
	for (const c of courses) {
		const lidar = JSON.parse(readFileSync(new URL(`./lidar/${c.id}.json`, import.meta.url), 'utf8')).holes
		for (const h of c.holes) {
			h.lidar = lidar[h.n]
			const s = makeSurface(c.id, h, c.stimp)
			const { pin, ball } = placeHole(h.outline, rng(3), s, h.approach)
			assert.ok(Math.hypot(...slope(s, ...pin)) <= 0.03, `${c.id} ${h.n} pin on a gentle spot`)
			const lie = s.lie(...ball)
			assert.ok((lie === 'fairway' || lie === 'rough') && s.edge(...ball) >= 10 && s.edge(...ball) <= 20, `${c.id} ${h.n} ball starts off the green (${lie})`)
			const b: Ball = { x: ball[0], y: ball[1], vx: 0, vy: 0 }
			assert.equal(simulate(b, s, [1e3, 1e3]), 'stopped', `${c.id} ${h.n} ball rests at the start`)
			assert.ok(Math.hypot(b.x - ball[0], b.y - ball[1]) < 0.01, `${c.id} ${h.n} ball stays on its spot`)
		}
	}
}
console.log('green.check ok')
