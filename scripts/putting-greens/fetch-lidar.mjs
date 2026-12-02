// One-off: real green slopes from USGS 3DEP 1 m LiDAR (public domain).
// Writes src/components/putting-greens/lidar/<course>.json. Run by hand:
//   node scripts/putting-greens/fetch-lidar.mjs augusta [cacheDir]
// Needs greens.json with each hole's `at` (from fetch-greens.mjs).
// US courses only: Birkdale needs the Environment Agency's tiles instead.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SERVICE = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage'
const R = 6371008.8 // same sphere as fetch-greens.mjs, so local metres line up
const HALF = 80 // WORLD / 2 in green.ts
const MARGIN = 8 // metres of 1 m grid kept past the green's edge
const COARSE = 4 // metres between points of the grid for the whole square
const SIGMA = 1.5 // metres: blur that removes LiDAR noise (about 10 cm) but keeps tiers

const courseId = process.argv[2]
if (!courseId) throw new Error('Usage: fetch-lidar.mjs <course> [cacheDir]')
const cache = process.argv[3] ?? join(tmpdir(), 'putting-greens-lidar')
mkdirSync(cache, { recursive: true })

const greens = JSON.parse(readFileSync(new URL('../../src/components/putting-greens/greens.json', import.meta.url), 'utf8'))
const course = greens.courses.find((c) => c.id === courseId)
if (!course) throw new Error(`No course ${courseId}`)

/** Heights (m) on a 1 m grid over the square round the green, row 0 = south. */
async function square(hole) {
	const file = join(cache, `${courseId}-${hole.n}.bin`)
	const n = HALF * 2 + 1
	if (!existsSync(file)) {
		const [lat, lon] = hole.at
		const dy = ((HALF + 0.5) / R) * (180 / Math.PI)
		const dx = dy / Math.cos((lat * Math.PI) / 180)
		const q = new URLSearchParams({
			bbox: [lon - dx, lat - dy, lon + dx, lat + dy].join(','),
			bboxSR: '4326',
			imageSR: '4326',
			size: `${n},${n}`,
			format: 'bsq',
			pixelType: 'F32',
			noData: '-9999',
			interpolation: 'RSP_BilinearInterpolation',
			f: 'image',
		})
		for (let attempt = 0; ; attempt++) {
			const res = await fetch(`${SERVICE}?${q}`, { signal: AbortSignal.timeout(120_000) }).catch((e) => ({ ok: false, status: e.message }))
			if (res.ok) {
				writeFileSync(file, Buffer.from(await res.arrayBuffer()))
				break
			}
			if (attempt === 5) throw new Error(`hole ${hole.n}: 3DEP ${res.status}`)
			console.warn(`hole ${hole.n}: 3DEP ${res.status}, retrying`)
			await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt))
		}
	}
	// Raw float32, north row first, then a validity mask we don't need.
	const b = readFileSync(file)
	const raw = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + n * n * 4))
	const z = new Float64Array(n * n)
	for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) z[r * n + c] = raw[(n - 1 - r) * n + c]
	return { z, n }
}

function blur(z, n, sigma) {
	const rad = Math.ceil(sigma * 3)
	const k = Array.from({ length: rad * 2 + 1 }, (_, i) => Math.exp(-((i - rad) ** 2) / (2 * sigma * sigma)))
	const sum = k.reduce((a, b) => a + b)
	const pass = (src, horiz) => {
		const out = new Float64Array(n * n)
		for (let r = 0; r < n; r++)
			for (let c = 0; c < n; c++) {
				let s = 0
				for (let i = -rad; i <= rad; i++) {
					const rr = horiz ? r : Math.min(n - 1, Math.max(0, r + i))
					const cc = horiz ? Math.min(n - 1, Math.max(0, c + i)) : c
					s += src[rr * n + cc] * k[i + rad]
				}
				out[r * n + c] = s / sum
			}
		return out
	}
	return pass(pass(z, true), false)
}

function inside([x, y], poly) {
	let hit = false
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const [xi, yi] = poly[i]
		const [xj, yj] = poly[j]
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
	}
	return hit
}

const out = { source: 'USGS 3DEP 1 m DEM', holes: {} }
for (const hole of course.holes) {
	const { z: rawZ, n } = await square(hole)
	if (rawZ.some((v) => !(v > -1000))) {
		console.warn(`hole ${hole.n}: gaps in the LiDAR, keeping generated contours`)
		continue
	}
	const z = blur(rawZ, n, SIGMA)
	const at = (x, y) => z[(y + HALF) * n + (x + HALF)]

	// Heights relative to the green's mean, so the green sits near 0 like before.
	let sum = 0, count = 0
	const xs = hole.outline.map((p) => p[0])
	const ys = hole.outline.map((p) => p[1])
	const x0 = Math.max(-HALF, Math.floor(Math.min(...xs)) - MARGIN)
	const x1 = Math.min(HALF, Math.ceil(Math.max(...xs)) + MARGIN)
	const y0 = Math.max(-HALF, Math.floor(Math.min(...ys)) - MARGIN)
	const y1 = Math.min(HALF, Math.ceil(Math.max(...ys)) + MARGIN)
	const slopes = []
	for (let y = y0; y <= y1; y++)
		for (let x = x0; x <= x1; x++)
			if (inside([x, y], hole.outline)) {
				sum += at(x, y)
				count++
				if (x > -HALF && x < HALF && y > -HALF && y < HALF) slopes.push(Math.hypot(at(x + 1, y) - at(x - 1, y), at(x, y + 1) - at(x, y - 1)) / 2)
			}
	const base = sum / count
	const cm = (v) => Math.round((v - base) * 100)

	const fine = { x0, y0, step: 1, w: x1 - x0 + 1, h: y1 - y0 + 1, z: [] }
	for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) fine.z.push(cm(at(x, y)))
	const cn = (HALF * 2) / COARSE + 1
	const coarse = { x0: -HALF, y0: -HALF, step: COARSE, w: cn, h: cn, z: [] }
	for (let j = 0; j < cn; j++) for (let i = 0; i < cn; i++) coarse.z.push(cm(at(-HALF + i * COARSE, -HALF + j * COARSE)))

	slopes.sort((a, b) => a - b)
	const pct = (q) => (slopes[Math.floor(q * (slopes.length - 1))] * 100).toFixed(1)
	console.log(`hole ${hole.n}: green slope median ${pct(0.5)}%, p95 ${pct(0.95)}%, max ${pct(1)}%`)
	out.holes[hole.n] = { fine, coarse }
}

const dest = new URL(`../../src/components/putting-greens/lidar/${courseId}.json`, import.meta.url)
mkdirSync(new URL('.', dest), { recursive: true })
writeFileSync(dest, JSON.stringify(out))
console.log(`wrote ${dest.pathname} (${(readFileSync(dest).length / 1024).toFixed(0)} KB), ${Object.keys(out.holes).length} holes`)
