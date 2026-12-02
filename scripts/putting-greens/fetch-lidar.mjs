// One-off: real green slopes from 1 m LiDAR. US courses use USGS 3DEP
// (public domain); Birkdale uses the Environment Agency's composite DTM
// (Open Government Licence). Writes src/components/putting-greens/lidar/<course>.json:
//   node scripts/putting-greens/fetch-lidar.mjs augusta [cacheDir]
// Needs greens.json with each hole's `at` (from fetch-greens.mjs).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SERVICE = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage'
const EA_WCS = 'https://environment.data.gov.uk/spatialdata/lidar-composite-digital-terrain-model-dtm-1m/wcs'
const EA_COVERAGE = '13787b9a-26a4-4775-8523-806d13af58fc__Lidar_Composite_Elevation_DTM_1m'
const SOURCES = { birkdale: 'Environment Agency LiDAR composite DTM 1 m' }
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

async function download(url, file, label) {
	for (let attempt = 0; ; attempt++) {
		const res = await fetch(url, { signal: AbortSignal.timeout(120_000) }).catch((e) => ({ ok: false, status: e.message }))
		if (res.ok) return writeFileSync(file, Buffer.from(await res.arrayBuffer()))
		if (attempt === 5) throw new Error(`${label}: ${res.status}`)
		console.warn(`${label}: ${res.status}, retrying`)
		await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt))
	}
}

/** An uncompressed float32 GeoTIFF (strips or tiles, either byte order) in lat/lon. */
function readTiff(b) {
	const le = b.toString('latin1', 0, 2) === 'II'
	const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o))
	const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o))
	const f64 = (o) => (le ? b.readDoubleLE(o) : b.readDoubleBE(o))
	const f32 = (o) => (le ? b.readFloatLE(o) : b.readFloatBE(o))
	const ifd = u32(4)
	const tags = {}
	for (let i = 0; i < u16(ifd); i++) {
		const e = ifd + 2 + i * 12
		const type = u16(e + 2)
		const count = u32(e + 4)
		const size = { 3: 2, 4: 4, 12: 8 }[type]
		if (!size) continue
		const at = count * size <= 4 ? e + 8 : u32(e + 8)
		tags[u16(e)] = Array.from({ length: count }, (_, k) => (type === 3 ? u16(at + k * 2) : type === 4 ? u32(at + k * 4) : f64(at + k * 8)))
	}
	if (tags[259]?.[0] !== 1 || tags[258]?.[0] !== 32 || tags[339]?.[0] !== 3) throw new Error('Expected an uncompressed float32 TIFF')
	const [w, h] = [tags[256][0], tags[257][0]]
	const tw = tags[322]?.[0] ?? w
	const th = tags[323]?.[0] ?? tags[278]?.[0] ?? h
	const offsets = tags[324] ?? tags[273]
	const across = Math.ceil(w / tw)
	const value = (r, c) => {
		const t = Math.floor(r / th) * across + Math.floor(c / tw)
		return f32(offsets[t] + ((r % th) * tw + (c % tw)) * 4)
	}
	// ModelTransformation: lon = a*col + lon0, lat = e*row + lat0 (pixel corners).
	const m = tags[34264]
	if (!m) throw new Error('No ModelTransformation in the TIFF')
	return { w, h, value, dlon: m[0], lon0: m[3], dlat: m[5], lat0: m[7] }
}

/** EA heights on the local 1 m grid, bilinear from a padded lat/lon raster. */
async function squareEA(hole) {
	const file = join(cache, `${courseId}-${hole.n}.tif`)
	const n = HALF * 2 + 1
	const [lat, lon] = hole.at
	const mPerLat = (R * Math.PI) / 180
	const mPerLon = mPerLat * Math.cos((lat * Math.PI) / 180)
	if (!existsSync(file)) {
		// Padded, because the server reprojects from the British National Grid
		// and leaves the corners of a lat/lon box empty.
		const pad = HALF + 25
		const q = [
			'service=WCS',
			'version=2.0.1',
			'request=GetCoverage',
			`coverageId=${EA_COVERAGE}`,
			'subsettingCrs=http://www.opengis.net/def/crs/EPSG/0/4326',
			'outputCrs=http://www.opengis.net/def/crs/EPSG/0/4326',
			`subset=Lat(${lat - pad / mPerLat},${lat + pad / mPerLat})`,
			`subset=Long(${lon - pad / mPerLon},${lon + pad / mPerLon})`,
			'format=image/tiff',
		].join('&')
		await download(`${EA_WCS}?${q}`, file, `hole ${hole.n}: EA`)
	}
	const t = readTiff(readFileSync(file))
	const z = new Float64Array(n * n)
	for (let r = 0; r < n; r++)
		for (let c = 0; c < n; c++) {
			// Pixel centres sit half a pixel in from the corners.
			const fc = (lon + (c - HALF) / mPerLon - t.lon0) / t.dlon - 0.5
			const fr = (lat + (r - HALF) / mPerLat - t.lat0) / t.dlat - 0.5
			const c0 = Math.floor(fc)
			const r0 = Math.floor(fr)
			if (c0 < 0 || r0 < 0 || c0 + 1 >= t.w || r0 + 1 >= t.h) {
				z[r * n + c] = NaN
				continue
			}
			const tx = fc - c0
			const ty = fr - r0
			const v = (rr, cc) => t.value(rr, cc)
			z[r * n + c] = (v(r0, c0) * (1 - tx) + v(r0, c0 + 1) * tx) * (1 - ty) + (v(r0 + 1, c0) * (1 - tx) + v(r0 + 1, c0 + 1) * tx) * ty
		}
	return { z, n }
}

/** Heights (m) on a 1 m grid over the square round the green, row 0 = south. */
async function square(hole) {
	if (courseId === 'birkdale') return squareEA(hole)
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
		await download(`${SERVICE}?${q}`, file, `hole ${hole.n}: 3DEP`)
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

const out = { source: SOURCES[courseId] ?? 'USGS 3DEP 1 m DEM', holes: {} }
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
