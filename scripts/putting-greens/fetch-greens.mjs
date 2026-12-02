// One-off: pull the greens of the 2026 major venues from OpenStreetMap and
// write src/components/putting-greens/greens.json. Run by hand:
//   node scripts/putting-greens/fetch-greens.mjs [cacheDir]
// Raw Overpass answers are cached in cacheDir (default: a temp dir) so a rerun
// only reprocesses. Data © OpenStreetMap contributors, ODbL.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const OVERPASS = [
	'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
	'https://overpass-api.de/api/interpreter',
	'https://overpass.private.coffee/api/interpreter',
]
const COURSES = [
	{ id: 'augusta', name: 'Augusta National', major: 'The Masters', osm: 'way(871993734)', stimp: 13 },
	{ id: 'aronimink', name: 'Aronimink', major: 'PGA Championship', osm: 'rel(9474270)', stimp: 12 },
	{ id: 'shinnecock', name: 'Shinnecock Hills', major: 'U.S. Open', osm: 'way(689056680)', stimp: 12 },
	{ id: 'birkdale', name: 'Royal Birkdale', major: 'The Open', osm: 'way(25720345)', stimp: 11 },
]
const AROUND = 45 // metres of surroundings kept round each green

const cache = process.argv[2] ?? join(tmpdir(), 'putting-greens-osm')
mkdirSync(cache, { recursive: true })

async function overpass(query) {
	for (let attempt = 0; attempt < 6; attempt++) {
		const url = OVERPASS[attempt % OVERPASS.length]
		try {
			const res = await fetch(url, {
				method: 'POST',
				headers: { 'User-Agent': 'lab-putting-greens/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({ data: query }),
				signal: AbortSignal.timeout(180_000),
			})
			if (res.ok) return await res.json()
			console.warn(`${url} → ${res.status}`)
		} catch (e) {
			console.warn(`${url} → ${e.message}`)
		}
		await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt))
	}
	throw new Error('Overpass failed')
}

async function raw(course) {
	const file = join(cache, `${course.id}.json`)
	if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
	const q = `[out:json][timeout:170];
${course.osm};map_to_area->.c;
way(area.c)[golf=green]->.g;
(
  way(area.c)[golf~"^(green|hole|bunker|fairway)$"];
  relation(area.c)[golf~"^(green|bunker|fairway)$"];
  node(around.g:${AROUND + 15})[natural=tree];
  way(around.g:${AROUND + 15})[natural~"^(wood|water|scrub)$"];
  way(around.g:${AROUND + 15})[landuse=forest];
  way(around.g:${AROUND + 15})[golf=water_hazard];
  way(around.g:${AROUND + 15})[golf=lateral_water_hazard];
);
out geom;`
	const data = await overpass(q)
	writeFileSync(file, JSON.stringify(data))
	return data
}

// --- geometry --------------------------------------------------------------
const R = 6371008.8
const project = (c) => ({ lat, lon }) => [
	+(((lon - c.lon) * Math.PI) / 180 * R * Math.cos((c.lat * Math.PI) / 180)).toFixed(2),
	// y points north, scene maps it to -z
	+(((lat - c.lat) * Math.PI) / 180 * R).toFixed(2),
]
const area = (p) => Math.abs(p.reduce((s, [x, y], i) => { const [x2, y2] = p[(i + 1) % p.length]; return s + x * y2 - x2 * y }, 0) / 2)
const centroid = (geom) => {
	const n = geom.length - (geom[0].lat === geom.at(-1).lat && geom[0].lon === geom.at(-1).lon ? 1 : 0)
	let lat = 0, lon = 0
	for (let i = 0; i < n; i++) { lat += geom[i].lat; lon += geom[i].lon }
	return { lat: lat / n, lon: lon / n }
}
const inside = ([x, y], poly) => {
	let c = false
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const [xi, yi] = poly[i], [xj, yj] = poly[j]
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
	}
	return c
}
const segDist = ([px, py], [ax, ay], [bx, by]) => {
	const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy
	const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0
	return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}
const polyDist = (p, poly) => inside(p, poly) ? 0 : Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length])))
// Douglas–Peucker
function simplify(pts, tol) {
	if (pts.length < 3) return pts
	let max = 0, idx = 0
	for (let i = 1; i < pts.length - 1; i++) {
		const d = segDist(pts[i], pts[0], pts.at(-1))
		if (d > max) { max = d; idx = i }
	}
	if (max <= tol) return [pts[0], pts.at(-1)]
	return [...simplify(pts.slice(0, idx + 1), tol).slice(0, -1), ...simplify(pts.slice(idx), tol)]
}
const ring = (geom, proj, tol = 0.3) => {
	let p = geom.map(proj)
	if (p.length > 1 && p[0][0] === p.at(-1)[0] && p[0][1] === p.at(-1)[1]) p = p.slice(0, -1)
	// simplify open ring by splitting at the far point so the closure survives
	const s = simplify([...p, p[0]], tol).slice(0, -1)
	return s.length >= 3 ? s : p
}
// Polygons of a way or (outer members of) a relation, as lat/lon rings.
const rings = (e) =>
	e.type === 'way' ? [e.geometry] : (e.members ?? []).filter((m) => m.role !== 'inner' && m.geometry).map((m) => m.geometry)

// --- per course ------------------------------------------------------------
const out = { attribution: '© OpenStreetMap contributors (ODbL)', courses: [] }
for (const course of COURSES) {
	const { elements } = await raw(course)
	const tag = (e, k, v) => e.tags?.[k] === v
	const greens = elements.filter((e) => tag(e, 'golf', 'green')).flatMap((e) => rings(e).map((g) => ({ e, g, c: centroid(g) })))
	const holes = elements.filter((e) => tag(e, 'golf', 'hole') && e.geometry)
	const extra = {
		bunker: elements.filter((e) => tag(e, 'golf', 'bunker')).flatMap(rings),
		fairway: elements.filter((e) => tag(e, 'golf', 'fairway')).flatMap(rings),
		water: elements.filter((e) => tag(e, 'natural', 'water') || tag(e, 'golf', 'water_hazard') || tag(e, 'golf', 'lateral_water_hazard')).flatMap(rings),
		woods: elements.filter((e) => tag(e, 'natural', 'wood') || tag(e, 'landuse', 'forest') || tag(e, 'natural', 'scrub')).flatMap(rings),
	}
	const trees = elements.filter((e) => e.type === 'node' && tag(e, 'natural', 'tree'))

	const byHole = new Map()
	for (const h of holes) {
		const n = parseInt(h.tags.ref, 10)
		if (!(n >= 1 && n <= 18) || byHole.has(n)) continue
		// The green the hole line ends on: nearest to its last node.
		const end = h.geometry.at(-1)
		const proj = project(end)
		let best = null, bestD = Infinity
		for (const gr of greens) {
			const d = polyDist([0, 0], gr.g.map(proj))
			if (d < bestD) { bestD = d; best = gr }
		}
		if (best && bestD < 40) byHole.set(n, { h, gr: best })
		else console.warn(`${course.id} hole ${n}: no green within 40 m of the hole line end (${bestD.toFixed(0)} m)`)
	}

	const outHoles = []
	for (const [n, { h, gr }] of [...byHole].sort((a, b) => a[0] - b[0])) {
		const proj = project(gr.c)
		const outline = ring(gr.g, proj)
		const near = (polys, tol = 0.6) =>
			polys
				.map((g) => ring(g, proj, tol))
				.filter((p) => p.some(([x, y]) => Math.hypot(x, y) < AROUND + 30) && !(area(p) === area(outline) && p[0][0] === outline[0][0]))
				// skip the green itself showing up as a fairway/bunker overlap
				.filter((p) => !(Math.abs(area(p) - area(outline)) < 1 && Math.hypot(p[0][0] - outline[0][0], p[0][1] - outline[0][1]) < 1))
		// Where the approach comes from: the hole line's second-last point.
		const from = proj(h.geometry.at(-2) ?? h.geometry[0])
		const otherGreens = greens.filter((o) => o !== gr).map((o) => ring(o.g, proj)).filter((p) => p.some(([x, y]) => Math.hypot(x, y) < AROUND + 20))
		outHoles.push({
			n,
			...(h.tags.name ? { name: h.tags.name } : {}),
			par: parseInt(h.tags.par, 10) || null,
			// The green's centre: the origin of its local metres (for LiDAR).
			at: [+gr.c.lat.toFixed(7), +gr.c.lon.toFixed(7)],
			area: Math.round(area(outline)),
			outline,
			approach: [+(from[0]).toFixed(1), +(from[1]).toFixed(1)],
			bunkers: near(extra.bunker, 0.4),
			fairway: near(extra.fairway, 0.8),
			water: near(extra.water, 0.8),
			woods: near(extra.woods, 1),
			greens: otherGreens,
			trees: trees.map(proj).filter(([x, y]) => Math.hypot(x, y) < AROUND + 15),
		})
	}
	const missing = Array.from({ length: 18 }, (_, i) => i + 1).filter((n) => !byHole.has(n))
	if (missing.length) throw new Error(`${course.id}: missing holes ${missing.join(', ')}`)
	console.log(`${course.id}: ${outHoles.length} holes`)
	const { osm, ...meta } = course
	out.courses.push({ ...meta, holes: outHoles })
}

const dest = new URL('../../src/components/putting-greens/greens.json', import.meta.url)
mkdirSync(new URL('.', dest), { recursive: true })
writeFileSync(dest, JSON.stringify(out))
console.log(`wrote ${dest.pathname} (${(readFileSync(dest).length / 1024).toFixed(0)} KB)`)
