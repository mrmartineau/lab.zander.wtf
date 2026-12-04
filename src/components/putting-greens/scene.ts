/**
 * The 3D green: terrain, sky, trees, pin and ball, the camera and the putt
 * input. Game rules live in the Solid UI; physics lives in green.ts.
 * World axes: x east, z south (so north y is -z), y up.
 * The 3D world uses literal nature colours, not ZUI tokens: grass and sand
 * should not follow the site theme.
 */
import * as THREE from 'three'
import { Sky } from 'three/examples/jsm/objects/Sky.js'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
	BALL_R,
	type Ball,
	CUP_R,
	type CourseData,
	type HoleData,
	type Poly,
	type Pt,
	type Roll,
	type Surface,
	WORLD,
	bounds,
	chipFor,
	hash,
	isChip,
	inside,
	makeSurface,
	rng,
	signedDist,
	slope,
	speedFor,
	step,
} from './green'

const MOBILE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
const DT = 1 / 240
/** Size, in px, of the ring that marks the ball on the screen. */
const RING = MOBILE ? 56 : 44

// Grass, sand and water per course. Augusta's sand is famously white.
const PALETTE = {
	green: ['#5c9e3e', '#4f8f35'],
	fringe: '#4b8a31',
	firstCut: '#467f2c',
	fairway: ['#76ab4f', '#6ca246'], // lighter than the green, so you can tell where it starts
	rough: '#3d6d27',
	water: '#2c5560',
	sand: { augusta: '#f1ece0', birkdale: '#d9c69c', default: '#e2d2a6' } as Record<string, string>,
	under: { augusta: '#7c5530', default: '#34591f' } as Record<string, string>, // pine straw at Augusta
	flag: { augusta: '#f2c200', aronimink: '#c8102e', shinnecock: '#1c3f8f', birkdale: '#f2c200' } as Record<string, string>,
}

/** A tree: where it stands (three.js x, z), its height range and reach. */
type Tree = { x: number; z: number; foot: number; top: number; r: number }

export interface SceneEvents {
	/** The player struck a putt, or a chip from off the green. */
	onStroke(chip: boolean): void
	/** A chip came down, falling at `speed` m/s. */
	onLand(speed: number): void
	/** The ball finished rolling. */
	onRest(state: Exclude<Roll, 'rolling'>, ball: Pt): void
	/** Once a frame while the ball rolls or flies. */
	onMove(ball: Pt): void
	/**
	 * While aiming: the flat-green roll the current pull would give, or null.
	 * `left` is true when the pull started on the left half of the screen.
	 */
	onAim(metres: number | null, left?: boolean): void
}

interface Orbit {
	target: THREE.Vector3
	yaw: number
	pitch: number
	dist: number
}

export class GreenScene {
	private renderer: THREE.WebGLRenderer
	private scene = new THREE.Scene()
	private camera = new THREE.PerspectiveCamera(50, 1, 0.05, 4000)
	private holeGroup = new THREE.Group()
	private sun = new THREE.DirectionalLight('#fff6e5', 3.2)
	private clouds: THREE.Sprite[] = []
	private ball: THREE.Mesh
	private ballShadow: THREE.Mesh
	private aimLine: THREE.Mesh
	/** Ring on the screen round the ball, so it is easy to find. */
	private target = document.createElement('div')
	/** Line on the screen from where the press started to the pointer: the pull. */
	private pull = document.createElement('div')
	private pulling = false
	private handleKey = (_: KeyboardEvent) => {}
	private handleKeyUp = (_: KeyboardEvent) => {}
	private handleBlur = () => {}
	/** Arrow keys held down: they walk the camera around the green. */
	private keys = new Set<string>()
	private reaim: () => void = () => {}
	private flag!: THREE.Mesh
	private flagBase!: Float32Array
	private cup!: THREE.Group
	private slopeLines: THREE.Mesh | null = null
	/** The trees, and see-through copies of any between the camera and the ball. */
	private trees: {
		trunks: THREE.InstancedMesh
		crowns: THREE.InstancedMesh
		ghostTrunks: THREE.InstancedMesh
		ghostCrowns: THREE.InstancedMesh
		near: Tree[]
		trunkM: Float32Array
		crownM: Float32Array
		key: string
	} | null = null
	surface!: Surface
	private hole!: HoleData
	private course!: CourseData
	private pin: Pt = [0, 0]
	private state: Ball = { x: 0, y: 0, vx: 0, vy: 0 }
	private rolling = false
	private sinking = 0
	private view: Orbit = { target: new THREE.Vector3(), yaw: 0, pitch: 0.3, dist: 10 }
	private goal: Orbit | null = null
	private frameScratch = { cam: new THREE.PerspectiveCamera(), top: new THREE.Vector3(), ball: new THREE.Vector3(), v: new THREE.Vector3() }
	private top = false
	private showSlope = false
	private raf = 0
	private last = 0
	private acc = 0
	private active = 1 // seconds left at full frame rate
	private disposed = false
	private ro: ResizeObserver
	private canPutt = true

	constructor(
		private container: HTMLElement,
		private events: SceneEvents,
	) {
		this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
		this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
		this.renderer.toneMapping = THREE.ACESFilmicToneMapping
		this.renderer.toneMappingExposure = 0.55
		this.renderer.shadowMap.enabled = true
		this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
		this.renderer.domElement.style.touchAction = 'none'
		this.renderer.domElement.style.display = 'block'
		container.append(this.renderer.domElement)

		this.buildSky()
		this.scene.add(this.holeGroup)

		const ballMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.35, bumpMap: dimples(), bumpScale: 0.6 })
		this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 32, 16), ballMat)
		this.ball.castShadow = true
		this.scene.add(this.ball)
		this.ballShadow = new THREE.Mesh(
			new THREE.CircleGeometry(BALL_R * 1.6, 24),
			new THREE.MeshBasicMaterial({ map: radial('rgba(0,0,0,0.55)', 'rgba(0,0,0,0)'), transparent: true, depthWrite: false }),
		)
		this.ballShadow.rotation.x = -Math.PI / 2
		this.scene.add(this.ballShadow)

		// Aim line: a flat strip on the grass with an arrowhead, fading towards the tip.
		this.aimLine = new THREE.Mesh(
			new THREE.BufferGeometry(),
			new THREE.MeshBasicMaterial({
				vertexColors: true,
				transparent: true,
				depthWrite: false,
				side: THREE.DoubleSide,
				toneMapped: false,
				fog: false,
				polygonOffset: true,
				polygonOffsetFactor: -4,
			}),
		)
		this.aimLine.visible = false
		this.aimLine.renderOrder = 2
		this.scene.add(this.aimLine)

		this.target.className = 'pg-target'
		this.target.style.setProperty('--hit', `${RING}px`)
		this.target.setAttribute('aria-hidden', 'true')
		this.pull.className = 'pg-pull'
		this.pull.hidden = true
		this.pull.setAttribute('aria-hidden', 'true')
		container.append(this.target, this.pull)
		this.bindInput()
		this.ro = new ResizeObserver(() => this.resize())
		this.ro.observe(container)
		this.resize()
		this.raf = requestAnimationFrame(this.frame)
	}

	// --- world ---------------------------------------------------------------
	private buildSky() {
		const sky = new Sky()
		sky.scale.setScalar(10000)
		const u = sky.material.uniforms
		u.turbidity.value = 2.5
		u.rayleigh.value = 3.2
		u.mieCoefficient.value = 0.003
		u.mieDirectionalG.value = 0.8
		const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(50), THREE.MathUtils.degToRad(215))
		u.sunPosition.value.copy(sunDir)
		this.scene.add(sky)

		// Image-based light from the sky, so the ball and water pick it up.
		const pmrem = new THREE.PMREMGenerator(this.renderer)
		const env = new THREE.Scene()
		env.add(sky.clone())
		this.scene.environment = pmrem.fromScene(env, 0.02).texture
		this.scene.environmentIntensity = 0.6
		pmrem.dispose()

		this.sun.position.copy(sunDir).multiplyScalar(120)
		this.sun.castShadow = true
		const s = MOBILE ? 1024 : 2048
		this.sun.shadow.mapSize.set(s, s)
		const c = this.sun.shadow.camera
		c.left = c.bottom = -60
		c.right = c.top = 60
		c.near = 1
		c.far = 300
		this.sun.shadow.bias = -0.0004
		this.sun.shadow.normalBias = 0.03
		this.sun.shadow.radius = 3
		this.scene.add(this.sun, this.sun.target)
		this.scene.add(new THREE.HemisphereLight('#bcd8ff', '#3b5e25', 0.9))
		this.scene.fog = new THREE.Fog('#b9d2ea', 220, 1400)

		// Clouds: soft billboards far off, drifting.
		const r = rng(42)
		const tex = cloudTexture()
		for (let i = 0; i < 14; i++) {
			const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0.8 + r() * 0.2, fog: false, depthWrite: false, toneMapped: false }))
			const a = r() * Math.PI * 2
			const d = 500 + r() * 900
			sp.position.set(Math.cos(a) * d, 140 + r() * 220, Math.sin(a) * d)
			const w = 260 + r() * 340
			sp.scale.set(w, w * (0.35 + r() * 0.15), 1)
			this.clouds.push(sp)
			this.scene.add(sp)
		}
	}

	/** Build a hole. Returns nothing: the ball and pin are set by place(). */
	load(course: CourseData, hole: HoleData) {
		this.course = course
		this.hole = hole
		this.surface = makeSurface(course.id, hole, course.stimp)
		for (const o of [...this.holeGroup.children]) {
			this.holeGroup.remove(o)
			o.traverse((m) => {
				const mesh = m as THREE.Mesh
				mesh.geometry?.dispose()
				const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
				for (const mat of mats) {
					for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose()
					mat.dispose()
				}
			})
		}
		this.slopeLines = null
		this.trees = null
		this.buildTerrain()
		this.buildWater()
		this.buildTrees()
		this.buildPin()
		if (this.showSlope) this.setSlope(true)
		this.wake()
	}

	private buildTerrain() {
		const seg = Math.round(WORLD / (MOBILE ? 0.6 : 0.45))
		const geo = new THREE.PlaneGeometry(WORLD, WORLD, seg, seg)
		const pos = geo.attributes.position
		for (let i = 0; i < pos.count; i++) pos.setZ(i, this.surface.height(pos.getX(i), pos.getY(i)))
		geo.rotateX(-Math.PI / 2)
		geo.computeVertexNormals()
		const mat = new THREE.MeshStandardMaterial({
			map: this.groundTexture(),
			roughness: 0.95,
			bumpMap: grassBump(),
			bumpScale: 0.5,
		})
		mat.bumpMap!.repeat.set(WORLD / 1.5, WORLD / 1.5)
		const mesh = new THREE.Mesh(geo, mat)
		mesh.receiveShadow = true
		this.holeGroup.add(mesh)

		// Ground out to the horizon, just under the edge of the modelled square.
		// It starts inside the square's corners, where the terrain is flat at
		// about -0.35, and never under the green, where bunkers dig deeper.
		const far = new THREE.Mesh(
			new THREE.RingGeometry(WORLD / 2 - 1, 3000, 96, 1),
			new THREE.MeshStandardMaterial({ color: PALETTE.rough, roughness: 1 }),
		)
		far.rotation.x = -Math.PI / 2
		far.position.y = -0.38
		far.receiveShadow = true
		this.holeGroup.add(far)
	}

	/** The current hole's painted lie map, metres to pixels as in groundTexture(). */
	ground!: HTMLCanvasElement

	/** Paint the lie map: rough, fairway, first cut, fringe, striped green, sand, water. */
	private groundTexture() {
		// 160 m wide: desktop 4096 is 25 px per metre, up from 12 (1920 px). Mobile stays at 8 (1280 px).
		const px = Math.min(MOBILE ? WORLD * 8 : 4096, this.renderer.capabilities.maxTextureSize)
		const k = px / WORLD
		const cv = document.createElement('canvas')
		cv.width = cv.height = px
		const ctx = cv.getContext('2d')!
		ctx.setTransform(k, 0, 0, -k, px / 2, px / 2) // metres, y north up
		const h = this.hole
		const id = this.course.id
		const path = (p: Poly) => {
			ctx.beginPath()
			p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
			ctx.closePath()
		}
		const fill = (p: Poly, c: string) => {
			path(p)
			ctx.fillStyle = c
			ctx.fill()
		}
		const stripes = (p: Poly, cols: string[], w: number, ang: number) => {
			ctx.save()
			path(p)
			ctx.clip()
			ctx.rotate(ang)
			for (let i = -WORLD; i < WORLD; i += w) {
				ctx.fillStyle = cols[Math.abs(Math.round(i / w)) % 2]
				ctx.fillRect(i, -WORLD, w, WORLD * 2)
			}
			ctx.restore()
		}
		const half = WORLD / 2
		ctx.fillStyle = PALETTE.rough
		ctx.fillRect(-half, -half, WORLD, WORLD)
		const under = PALETTE.under[id] ?? PALETTE.under.default
		for (const w of h.woods) fill(w, under)
		const approachAng = Math.atan2(h.approach[1], h.approach[0])
		for (const f of h.fairway) stripes(f, PALETTE.fairway, 5, approachAng)
		for (const g of [h.outline, ...h.greens]) {
			ctx.lineJoin = 'round'
			path(g)
			ctx.strokeStyle = PALETTE.firstCut
			ctx.lineWidth = 6
			ctx.stroke()
			ctx.strokeStyle = PALETTE.fringe
			ctx.lineWidth = 3
			ctx.stroke()
			// Crosshatched mowing on the putting surface.
			stripes(g, PALETTE.green, 0.9, approachAng)
			ctx.save()
			ctx.globalAlpha = 0.35
			stripes(g, PALETTE.green, 0.9, approachAng + Math.PI / 2)
			ctx.restore()
		}
		const sand = PALETTE.sand[id] ?? PALETTE.sand.default
		for (const b of h.bunkers) {
			path(b)
			ctx.strokeStyle = '#38631f'
			ctx.lineWidth = 0.8
			ctx.stroke()
			fill(b, sand)
			ctx.save()
			path(b)
			ctx.clip()
			ctx.strokeStyle = 'rgba(120,95,60,0.25)'
			ctx.lineWidth = 1.2
			ctx.stroke()
			ctx.restore()
		}
		for (const w of h.water) fill(w, PALETTE.water)

		// Grain: per-pixel noise so nothing reads as flat colour.
		ctx.setTransform(1, 0, 0, 1, 0, 0)
		const img = ctx.getImageData(0, 0, px, px)
		const d = img.data
		const r = rng(hash(id + h.n))
		for (let i = 0; i < d.length; i += 4) {
			const n = (r() - 0.5) * 14
			d[i] += n
			d[i + 1] += n
			d[i + 2] += n * 0.6
		}
		ctx.putImageData(img, 0, 0)
		this.ground = cv
		const tex = new THREE.CanvasTexture(cv)
		tex.colorSpace = THREE.SRGBColorSpace
		tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy()
		return tex
	}

	private buildWater() {
		const lim = WORLD / 2 - 0.5
		for (const raw of this.hole.water) {
			if (raw.length < 3) continue
			// Clamp to the modelled square; sit at the lowest edge so it fills dips, not hillsides.
			const w = raw.map(([x, y]) => [THREE.MathUtils.clamp(x, -lim, lim), THREE.MathUtils.clamp(y, -lim, lim)] as Pt)
			const shape = new THREE.Shape(w.map(([x, y]) => new THREE.Vector2(x, y)))
			const geo = new THREE.ShapeGeometry(shape)
			geo.rotateX(-Math.PI / 2)
			const level = Math.min(...w.map(([x, y]) => this.surface.height(x, y))) - 0.05
			const mesh = new THREE.Mesh(
				geo,
				new THREE.MeshStandardMaterial({ color: '#2a5966', roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.9 }),
			)
			mesh.position.y = level
			this.holeGroup.add(mesh)
		}
	}

	private buildTrees() {
		const h = this.hole
		const id = this.course.id
		const r = rng(hash(`trees-${id}-${h.n}`))
		const okSpot = (p: Pt, clear = 7) =>
			Math.abs(p[0]) < WORLD / 2 - 2 &&
			Math.abs(p[1]) < WORLD / 2 - 2 &&
			signedDist(p, h.outline) > clear &&
			!h.greens.some((g) => signedDist(p, g) < clear) &&
			!h.bunkers.some((b) => signedDist(p, b) < 2) &&
			!h.fairway.some((f) => inside(p, f)) &&
			!h.water.some((w) => inside(p, w))
		const spots: Pt[] = h.trees.filter((p) => okSpot(p, 4))
		for (const w of h.woods) {
			// Some woods run for a kilometre; only scan the part inside the square.
			const b = bounds(w)
			const e = WORLD / 2
			for (let x = Math.max(b.x0, -e); x < Math.min(b.x1, e); x += 6)
				for (let y = Math.max(b.y0, -e); y < Math.min(b.y1, e); y += 6) {
					const p: Pt = [x + (r() - 0.5) * 4, y + (r() - 0.5) * 4]
					if (inside(p, w) && okSpot(p)) spots.push(p)
				}
		}
		// ponytail: made-up tree line where OSM maps few trees near the green.
		// Leaves a gap towards the approach so the hole still opens up.
		const links = id === 'birkdale'
		if (spots.length < 25) {
			const appr = Math.atan2(h.approach[1], h.approach[0])
			for (let i = 0; i < (links ? 30 : 90); i++) {
				const a = r() * Math.PI * 2
				const gap = Math.abs(Math.atan2(Math.sin(a - appr), Math.cos(a - appr)))
				if (gap < 0.7) continue
				const d = 26 + r() * 45
				const p: Pt = [Math.cos(a) * d, Math.sin(a) * d]
				if (okSpot(p, 14)) spots.push(p)
			}
		}
		// Distant tree line for the horizon.
		const ring: Pt[] = []
		if (!links)
			for (let i = 0; i < 160; i++) {
				const a = r() * Math.PI * 2
				const d = WORLD * 0.62 + r() * 110
				ring.push([Math.cos(a) * d, Math.sin(a) * d])
			}

		const kind = links ? 'bush' : id === 'augusta' ? 'pine' : 'broad'
		const all = [...spots.map((p) => ({ p, far: false })), ...ring.map((p) => ({ p, far: true }))]
		const trunkGeo = new THREE.CylinderGeometry(0.18, 0.3, 1, 7).translate(0, 0.5, 0)
		const crownGeo = lumpy(new THREE.IcosahedronGeometry(1, 2), 7)
		const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: '#5b4632', roughness: 1 }), all.length)
		const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ roughness: 0.9 }), all.length * 2)
		const m = new THREE.Matrix4()
		const q = new THREE.Quaternion()
		const c = new THREE.Color()
		let ci = 0
		const near: Tree[] = []
		all.forEach(({ p, far }, i) => {
			const [x, y] = p
			const ground = far ? -0.38 : this.surface.height(x, y)
			const s = far ? 1.4 : 1
			let trunkH: number, crownR: number, crownY: number, squash: number
			if (kind === 'pine') {
				trunkH = (7 + r() * 6) * s
				crownR = (3 + r() * 1.8) * s
				crownY = trunkH + crownR * 0.2
				squash = 0.7
			} else if (kind === 'broad') {
				trunkH = (3 + r() * 3) * s
				crownR = (3.2 + r() * 2.6) * s
				crownY = trunkH + crownR * 0.6
				squash = 0.85
			} else {
				trunkH = 0.01
				crownR = 0.8 + r() * 1.2
				crownY = crownR * 0.35
				squash = 0.6
			}
			near.push({ x, z: -y, foot: ground, top: ground + crownY + crownR * squash, r: crownR * 1.2 })
			q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * Math.PI * 2)
			m.compose(new THREE.Vector3(x, ground - 0.1, -y), q, new THREE.Vector3(s, trunkH + 0.2, s))
			trunks.setMatrixAt(i, m)
			for (let k = 0; k < 2; k++) {
				const off = k ? crownR * 0.45 : 0
				const rr = crownR * (k ? 0.75 : 1)
				m.compose(
					new THREE.Vector3(x + (r() - 0.5) * off * 2, ground + crownY + (k ? -crownR * 0.25 : 0), -y + (r() - 0.5) * off * 2),
					q,
					new THREE.Vector3(rr, rr * squash, rr),
				)
				crowns.setMatrixAt(ci, m)
				const base = kind === 'bush' ? (r() < 0.25 ? '#8a8a2a' : '#4a5f2c') : kind === 'pine' ? '#2e4a22' : '#35562a'
				crowns.setColorAt(ci++, c.set(base).offsetHSL((r() - 0.5) * 0.04, 0, (r() - 0.5) * 0.08))
			}
		})
		crowns.count = ci
		// See-through copies, filled by fadeTrees(). They still cast a full shadow.
		const ghost = (im: THREE.InstancedMesh) => {
			const mat = (im.material as THREE.MeshStandardMaterial).clone()
			mat.transparent = true
			mat.opacity = 0.2
			mat.depthWrite = false
			const g = new THREE.InstancedMesh(im.geometry, mat, Math.max(1, near.length * (im === crowns ? 2 : 1)))
			if (im === crowns) g.setColorAt(0, c)
			g.count = 0
			g.frustumCulled = false
			return g
		}
		const ghostTrunks = ghost(trunks)
		const ghostCrowns = ghost(crowns)
		for (const im of [trunks, crowns, ghostTrunks, ghostCrowns]) {
			im.castShadow = true
			im.receiveShadow = true
			im.instanceMatrix.needsUpdate = true
			this.holeGroup.add(im)
		}
		const trunkM = trunks.instanceMatrix.array.slice() as Float32Array
		const crownM = crowns.instanceMatrix.array.slice() as Float32Array
		this.trees = { trunks, crowns, ghostTrunks, ghostCrowns, near, trunkM, crownM, key: '' }
	}

	/**
	 * Swap any tree standing between the camera and the ball for its
	 * see-through copy, so the ball is never hidden behind one.
	 */
	private fadeTrees() {
		const tr = this.trees
		if (!tr) return
		const cam = this.camera.position
		const b = this.ball.position
		const dx = b.x - cam.x
		const dz = b.z - cam.z
		const l = dx * dx + dz * dz
		const hide: number[] = []
		tr.near.forEach((t, i) => {
			// Where the line from the camera to the ball, seen from above, passes closest to the trunk.
			const u = l ? ((t.x - cam.x) * dx + (t.z - cam.z) * dz) / l : 0
			if (u >= 1 && Math.hypot(b.x - t.x, b.z - t.z) > t.r) return // wholly behind the ball
			// Right by the camera, a crown fills the screen even off the line.
			if (Math.hypot(cam.x - t.x, cam.z - t.z) < t.r + 6) return hide.push(i)
			const k = Math.max(0, u)
			const h = cam.y + (b.y - cam.y) * k
			if (Math.hypot(cam.x + dx * k - t.x, cam.z + dz * k - t.z) < t.r + 2 && h < t.top && h > t.foot - 1) hide.push(i)
		})
		const key = hide.join()
		if (key === tr.key) return
		tr.key = key
		const { trunks, crowns, ghostTrunks, ghostCrowns } = tr
		;(trunks.instanceMatrix.array as Float32Array).set(tr.trunkM)
		;(crowns.instanceMatrix.array as Float32Array).set(tr.crownM)
		const m = new THREE.Matrix4()
		const none = new THREE.Matrix4().makeScale(0, 0, 0)
		const c = new THREE.Color()
		hide.forEach((i, k) => {
			ghostTrunks.setMatrixAt(k, m.fromArray(tr.trunkM, i * 16))
			trunks.setMatrixAt(i, none)
			for (const j of [0, 1]) {
				const ci = i * 2 + j
				ghostCrowns.setMatrixAt(k * 2 + j, m.fromArray(tr.crownM, ci * 16))
				crowns.getColorAt(ci, c)
				ghostCrowns.setColorAt(k * 2 + j, c)
				crowns.setMatrixAt(ci, none)
			}
		})
		ghostTrunks.count = hide.length
		ghostCrowns.count = hide.length * 2
		for (const im of [trunks, crowns, ghostTrunks, ghostCrowns]) im.instanceMatrix.needsUpdate = true
		if (ghostCrowns.instanceColor) ghostCrowns.instanceColor.needsUpdate = true
	}

	private buildPin() {
		this.cup = new THREE.Group()
		const hole = new THREE.Mesh(new THREE.CircleGeometry(CUP_R, 32), new THREE.MeshBasicMaterial({ color: '#0d0f0a' }))
		const liner = new THREE.Mesh(
			new THREE.RingGeometry(CUP_R * 0.86, CUP_R, 32),
			new THREE.MeshStandardMaterial({ color: '#f4f4f0', roughness: 0.6 }),
		)
		for (const m of [hole, liner]) {
			m.rotation.x = -Math.PI / 2
			m.material.polygonOffset = true
			m.material.polygonOffsetFactor = -4
			this.cup.add(m)
		}
		const stick = new THREE.Mesh(
			new THREE.CylinderGeometry(0.02, 0.02, 2.13, 10).translate(0, 1.065, 0),
			new THREE.MeshStandardMaterial({ color: '#f5f5f2', roughness: 0.4 }),
		)
		stick.castShadow = true
		this.cup.add(stick)
		const flagGeo = new THREE.PlaneGeometry(0.5, 0.35, 12, 4).translate(0.25, 0, 0)
		this.flagBase = Float32Array.from(flagGeo.attributes.position.array)
		this.flag = new THREE.Mesh(
			flagGeo,
			new THREE.MeshStandardMaterial({
				map: flagTexture(this.hole.n, PALETTE.flag[this.course.id] ?? '#f2c200'),
				side: THREE.DoubleSide,
				roughness: 0.8,
			}),
		)
		this.flag.position.set(0.02, 1.95, 0)
		this.flag.castShadow = true
		this.cup.add(this.flag)
		this.holeGroup.add(this.cup)
	}

	// --- hole state ------------------------------------------------------------
	/** Put the pin and ball down and frame the putt. */
	place(pin: Pt, ball: Pt) {
		this.pin = pin
		this.cup.position.set(pin[0], this.surface.height(pin[0], pin[1]) + 0.002, -pin[1])
		this.setBall(ball)
		this.frameAddress(true)
	}

	setBall([x, y]: Pt) {
		this.state = { x, y, vx: 0, vy: 0 }
		this.rolling = false
		this.sinking = 0
		this.canPutt = true
		this.ball.visible = true
		this.placeBallMesh()
		this.frameAddress(false)
	}

	/** No more putts on this hole (picked up, or a new course is loading). Stops a roll, so it can't report. */
	lock() {
		this.canPutt = false
		this.rolling = false
		this.sinking = 0
		this.state.vx = this.state.vy = this.state.vz = this.state.z = 0
		this.wake()
	}

	get ballPos(): Pt {
		return [this.state.x, this.state.y]
	}
	get pinPos(): Pt {
		return this.pin
	}
	lieAt(p: Pt) {
		return this.surface.lie(p[0], p[1])
	}

	private visScale() {
		// Real size up close; a little larger far away so it stays readable on a phone.
		const d = this.camera.position.distanceTo(this.ball.position)
		return THREE.MathUtils.clamp(d / 4.5, 1, 4)
	}

	private placeBallMesh() {
		const s = this.visScale()
		const { x, y } = this.state
		const g = this.surface.height(x, y)
		this.ball.scale.setScalar(s)
		this.ball.position.set(x, g + (this.state.z ?? 0) + BALL_R * s - this.sinking * 0.12, -y)
		this.ballShadow.scale.setScalar(s)
		this.ballShadow.position.set(x, g + 0.004, -y)
		this.ballShadow.visible = !this.sinking
		// The cup grows with the ball so the two stay in proportion; the stick does not.
		const cs = Math.min(s, 1.6)
		this.cup?.children[0].scale.setScalar(cs)
		this.cup?.children[1].scale.setScalar(cs)
	}

	/** Keep the ring on the ball; hide it when there is no putt to play. */
	private placeTarget() {
		const show = this.canPutt && !this.rolling && this.ball.visible && !this.sinking
		this.target.hidden = !show
		this.target.dataset.state = this.pulling ? 'grab' : 'idle'
		this.renderer.domElement.style.cursor = show ? (this.pulling ? 'grabbing' : 'grab') : ''
		if (!show) return
		const v = this.ball.position.clone().project(this.camera)
		const el = this.renderer.domElement
		this.target.style.translate = `${((v.x + 1) / 2) * el.clientWidth}px ${((1 - v.y) / 2) * el.clientHeight}px`
	}

	private strike(vx: number, vy: number, vz = 0) {
		this.state.vx = vx
		this.state.vy = vy
		this.state.vz = vz
		this.state.bounced = false
		// Every chip comes off with its own backspin, from a little to a fair amount.
		this.state.spin = Math.random()
		this.rolling = true
		this.canPutt = false
		this.events.onStroke(vz > 0)
		this.wake()
	}

	// --- camera ---------------------------------------------------------------
	private frameAddress(snap: boolean) {
		if (!this.surface) return
		const [bx, by] = [this.state.x, this.state.y]
		const [px, py] = this.pin
		const dx = px - bx
		const dy = py - by
		const dist = Math.hypot(dx, dy) || 1
		let t = Math.min(0.45, 5 / dist)
		const target = new THREE.Vector3(bx + dx * t, this.surface.height(bx + dx * t, by + dy * t), -(by + dy * t))
		const goal: Orbit = {
			target,
			// The camera sits on the far side of the target from the pin, i.e. behind the ball.
			yaw: Math.atan2(-dx, dy),
			pitch: THREE.MathUtils.clamp(0.3 + dist * 0.008, 0.3, 0.55),
			dist: dist * t + 3.5 + dist * 0.32,
		}
		if (this.top) Object.assign(goal, this.topView())
		else {
			// From far out the pin can sit off the top of the screen. Look further
			// along until the top of the stick clears the top HUD, and back off
			// while the ball sits behind the bottom one.
			// Runs every frame while the ball rolls, so it reuses its scratch objects.
			const { cam, top, ball, v } = this.frameScratch
			cam.copy(this.camera, false)
			top.set(px, this.surface.height(px, py) + 2.13, -py)
			ball.set(bx, this.surface.height(bx, by), -by)
			for (let i = 0; i < 30; i++) {
				cam.position.copy(goal.target).add(v.setFromSphericalCoords(goal.dist, Math.PI / 2 - goal.pitch, goal.yaw))
				cam.lookAt(goal.target)
				cam.updateMatrixWorld()
				const pinOk = v.copy(top).project(cam).y < 0.6
				const ballOk = v.copy(ball).project(cam).y > -0.6
				if (pinOk && ballOk) break
				if (!pinOk && t < 0.45) {
					const step = Math.min(0.05, 0.45 - t)
					goal.target.x += dx * step
					goal.target.z -= dy * step
					goal.target.y = this.surface.height(goal.target.x, -goal.target.z)
					t += step
				} else goal.dist *= 1.08
			}
		}
		if (snap) {
			this.view = goal
			this.goal = null
		} else this.goal = goal
		this.wake()
	}

	private topView(): Orbit {
		const b = bounds(this.hole.outline)
		const size = Math.max(b.x1 - b.x0, b.y1 - b.y0) + 16
		const fit = size / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / Math.min(1, this.camera.aspect)
		const cx = (b.x0 + b.x1) / 2
		const cy = (b.y0 + b.y1) / 2
		return {
			target: new THREE.Vector3(cx, this.surface.height(cx, cy), -cy),
			yaw: Math.atan2(-(this.pin[0] - this.state.x), this.pin[1] - this.state.y),
			pitch: 1.5,
			dist: fit,
		}
	}

	setTop(on: boolean) {
		this.top = on
		this.frameAddress(false)
	}

	setSlope(on: boolean) {
		this.showSlope = on
		if (this.slopeLines) {
			this.holeGroup.remove(this.slopeLines)
			this.slopeLines.geometry.dispose()
			;(this.slopeLines.material as THREE.Material).dispose()
			this.slopeLines = null
		}
		if (on) {
			// Fall-line arrows on the green: solid flat shapes with a dark edge,
			// longer and warmer where it's steeper.
			const pts: number[] = []
			const cols: number[] = []
			const dark = new THREE.Color('#0b1a08')
			const b = bounds(this.hole.outline)
			const c = new THREE.Color()
			for (let x = b.x0; x <= b.x1; x += 1.6)
				for (let y = b.y0; y <= b.y1; y += 1.6) {
					if (signedDist([x, y], this.hole.outline) > -0.3) continue
					const [gx, gy] = slope(this.surface, x, y)
					const m = Math.hypot(gx, gy)
					if (m < 0.002) continue
					const ux = -gx / m
					const uy = -gy / m
					const len = THREE.MathUtils.clamp(m * 35, 0.5, 1.2)
					const ex = x + ux * len
					const ey = y + uy * len
					c.setHSL(THREE.MathUtils.clamp(0.55 - m * 6, 0, 0.55), 0.95, 0.6)
					// Side vector, then the arrow as a shaft quad plus a head triangle.
					const sx = -uy
					const sy = ux
					const arrow = (grow: number, lift: number, col: THREE.Color) => {
						const w = 0.045 + grow
						const hw = 0.16 + grow * 1.6
						const head = 0.28 + grow * 1.6
						const bx = x - ux * grow
						const by = y - uy * grow
						const nx = ex - ux * head + ux * grow * 0.5
						const ny = ey - uy * head + uy * grow * 0.5
						const tx = ex + ux * grow * 1.6
						const ty = ey + uy * grow * 1.6
						const v = (px: number, py: number) => {
							pts.push(px, this.surface.height(px, py) + 0.03 + lift, -py)
							cols.push(col.r, col.g, col.b)
						}
						const tri = (a: Pt, b: Pt, d: Pt) => {
							v(...a)
							v(...b)
							v(...d)
						}
						const p1: Pt = [bx + sx * w, by + sy * w]
						const p2: Pt = [bx - sx * w, by - sy * w]
						const p3: Pt = [nx + sx * w, ny + sy * w]
						const p4: Pt = [nx - sx * w, ny - sy * w]
						tri(p1, p2, p3)
						tri(p2, p4, p3)
						tri([nx + sx * hw, ny + sy * hw], [nx - sx * hw, ny - sy * hw], [tx, ty])
					}
					arrow(0.025, 0, dark) // outline
					arrow(0, 0.004, c)
				}
			const geo = new THREE.BufferGeometry()
			geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
			geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3))
			this.slopeLines = new THREE.Mesh(
				geo,
				new THREE.MeshBasicMaterial({
					vertexColors: true,
					fog: false,
					toneMapped: false,
					side: THREE.DoubleSide,
					polygonOffset: true,
					polygonOffsetFactor: -3,
				}),
			)
			this.holeGroup.add(this.slopeLines)
		}
		this.wake()
	}

	/** The terrain point under a screen position, or null. Re-aims the plane at the terrain height twice to follow slopes. */
	private groundAt(sx: number, sy: number): THREE.Vector3 | null {
		const r = this.renderer.domElement.getBoundingClientRect()
		const ndc = new THREE.Vector2(((sx - r.left) / r.width) * 2 - 1, -((sy - r.top) / r.height) * 2 + 1)
		const ray = new THREE.Raycaster()
		this.camera.updateMatrixWorld()
		ray.setFromCamera(ndc, this.camera)
		const lim = WORLD / 2 - 0.01
		let h = this.view.target.y
		const hit = new THREE.Vector3()
		for (let i = 0; i < 3; i++) {
			if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -h), hit)) return null
			h = this.surface.height(THREE.MathUtils.clamp(hit.x, -lim, lim), THREE.MathUtils.clamp(-hit.z, -lim, lim))
		}
		return hit
	}

	/** Pin the ground point `p`, which was under the fingers, back under the fingers at `m`. */
	private holdGround(p: THREE.Vector3 | null, m: { x: number; y: number }) {
		// Terrain may still be loading.
		if (!this.surface) return
		this.applyCamera()
		const q = p && this.groundAt(m.x, m.y)
		if (!p || !q) return
		const t = this.view.target
		const lim = WORLD / 2 - 1
		t.x = THREE.MathUtils.clamp(t.x + p.x - q.x, -lim, lim)
		t.z = THREE.MathUtils.clamp(t.z + p.z - q.z, -lim, lim)
		t.y = this.surface.height(t.x, -t.z)
		// Keep the camera in step, so the next touch move starts from the new view.
		this.applyCamera()
	}

	/** Back behind the ball, looking at the pin. */
	recenter() {
		this.frameAddress(false)
	}

	private applyCamera() {
		const v = this.view
		const off = new THREE.Vector3().setFromSphericalCoords(v.dist, Math.PI / 2 - v.pitch, v.yaw)
		this.camera.position.copy(v.target).add(off)
		// Never under the ground.
		const gx = this.camera.position.x
		const gy = -this.camera.position.z
		const floor = (Math.abs(gx) < WORLD / 2 && Math.abs(gy) < WORLD / 2 ? this.surface.height(gx, gy) : -0.4) + 0.5
		if (this.camera.position.y < floor) this.camera.position.y = floor
		this.camera.lookAt(v.target)
	}

	// --- input ------------------------------------------------------------------
	/** Draw the aim strip from the ball along (ux, uy), `len` metres long. */
	private drawAim(ux: number, uy: number, len: number) {
		const k = this.visScale()
		const w = 0.035 * k // half width
		const head = Math.min(0.45 * k, len * 0.4)
		const t0 = BALL_R * k * 2.2 // start just in front of the ball
		const t1 = Math.max(t0 + 0.05, len - head)
		const nx = -uy
		const ny = ux
		const pos: number[] = []
		const col: number[] = []
		const idx: number[] = []
		const at = (t: number, side: number, a: number) => {
			const x = this.state.x + ux * t + nx * side
			const y = this.state.y + uy * t + ny * side
			pos.push(x, this.surface.height(x, y) + 0.015, -y)
			col.push(1, 1, 1, a)
		}
		const N = 32
		for (let i = 0; i <= N; i++) {
			const t = t0 + ((t1 - t0) * i) / N
			const a = 0.95 - 0.35 * (i / N)
			at(t, -w, a)
			at(t, w, a)
			if (i) {
				const b = (i - 1) * 2
				idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2)
			}
		}
		const h = pos.length / 3
		at(t1, -w * 3, 0.6)
		at(t1, w * 3, 0.6)
		at(t1 + head, 0, 0.6)
		idx.push(h, h + 1, h + 2)
		const geo = new THREE.BufferGeometry()
		geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
		geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4))
		geo.setIndex(idx)
		this.aimLine.geometry.dispose()
		this.aimLine.geometry = geo
		this.aimLine.visible = true
	}

	/**
	 * Mouse: left-drag anywhere pulls back a putt, right- or middle-drag looks
	 * around, the wheel zooms. Touch: one finger putts, two fingers look
	 * around and pinch to zoom. The pull is measured from where the press
	 * started, so it works from any part of the screen.
	 */
	private bindInput() {
		const el = this.renderer.domElement
		const pointers = new Map<number, { x: number; y: number }>()
		let mode: 'putt' | 'orbit' | 'pinch' | null = null
		let start = { x: 0, y: 0 }
		let pinch0 = 0
		let dist0 = 0
		let mid0 = { x: 0, y: 0 }
		let ang0 = 0
		let aim: { vx: number; vy: number; d: number } | null = null
		const mid = () => {
			const [a, b] = [...pointers.values()]
			return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
		}
		const clearAim = () => {
			aim = null
			this.pulling = false
			this.aimLine.visible = false
			this.pull.hidden = true
			this.events.onAim(null)
		}

		let last = { x: 0, y: 0 }
		const updateAim = (cur: { x: number; y: number }) => {
			const dx = cur.x - start.x
			const dy = cur.y - start.y
			const pull = Math.hypot(dx, dy)
			const short = Math.min(el.clientWidth, el.clientHeight)
			const power = THREE.MathUtils.clamp((pull - 12) / (short * 0.45), 0, 1)
			// The pull line on the screen, from the press to the pointer.
			const r = el.getBoundingClientRect()
			this.pull.hidden = pull < 4
			this.pull.style.translate = `${start.x - r.left}px ${start.y - r.top}px`
			this.pull.style.width = `${pull}px`
			this.pull.style.rotate = `${Math.atan2(dy, dx)}rad`
			this.pull.style.setProperty('--power', power.toFixed(3))
			if (power <= 0) {
				aim = null
				this.aimLine.visible = false
				this.events.onAim(null)
			} else {
				// Aim the opposite way to the pull, like a slingshot. Screen up is
				// the camera's forward along the ground, screen right its right.
				const f = { x: -Math.sin(this.view.yaw), y: Math.cos(this.view.yaw) }
				const rt = { x: f.y, y: -f.x }
				let ux = f.x * dy - rt.x * dx
				let uy = f.y * dy - rt.y * dx
				const l = Math.hypot(ux, uy) || 1
				ux /= l
				uy /= l
				const max = Math.max(20, Math.hypot(this.pin[0] - this.state.x, this.pin[1] - this.state.y) * 1.6)
				const d = power ** 1.6 * max
				aim = { vx: ux, vy: uy, d }
				this.drawAim(ux, uy, Math.min(d, 6))
				this.events.onAim(d, start.x - r.left < r.width / 2)
			}
		}
		// Arrow keys move the camera mid-pull; the aim follows the camera.
		this.reaim = () => mode === 'putt' && updateAim(last)

		el.addEventListener('contextmenu', (e) => e.preventDefault())
		el.addEventListener('pointerdown', (e) => {
			el.setPointerCapture(e.pointerId)
			pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
			this.goal = null
			if (pointers.size === 2) {
				const [a, b] = [...pointers.values()]
				mode = 'pinch'
				pinch0 = Math.hypot(a.x - b.x, a.y - b.y)
				dist0 = this.view.dist
				mid0 = mid()
				ang0 = Math.atan2(b.y - a.y, b.x - a.x)
				clearAim()
				return
			}
			if (pointers.size > 2) return
			const looking = e.pointerType === 'mouse' && e.button !== 0
			if (!looking && this.canPutt && !this.rolling) {
				mode = 'putt'
				start = { x: e.clientX, y: e.clientY }
				last = start
				this.pulling = true
			} else mode = 'orbit'
			this.wake()
		})
		el.addEventListener('pointermove', (e) => {
			const prev = pointers.get(e.pointerId)
			if (!prev) return
			const cur = { x: e.clientX, y: e.clientY }
			pointers.set(e.pointerId, cur)
			if (mode === 'pinch' && pointers.size === 2) {
				const [a, b] = [...pointers.values()]
				const m = mid()
				const ang = Math.atan2(b.y - a.y, b.x - a.x)
				let dAng = ang - ang0
				dAng = Math.atan2(Math.sin(dAng), Math.cos(dAng))
				ang0 = ang
				// Zoom, pan and twist about the fingers: the ground under them stays under them.
				const p = this.surface ? this.groundAt(mid0.x, mid0.y) : null
				this.view.dist = THREE.MathUtils.clamp((dist0 * pinch0) / Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), 1.2, 140)
				this.view.yaw -= dAng
				this.holdGround(p, m)
				mid0 = m
			} else if (mode === 'orbit') {
				this.view.yaw -= (cur.x - prev.x) * 0.005
				this.view.pitch = THREE.MathUtils.clamp(this.view.pitch + (cur.y - prev.y) * 0.004, 0.05, 1.5)
			} else if (mode === 'putt') {
				last = cur
				updateAim(cur)
			}
			this.wake()
		})
		const up = (e: PointerEvent) => {
			pointers.delete(e.pointerId)
			if (mode === 'putt' && aim) {
				// Off the green and fringe it's a chip: up in the air, then a bump and run.
				const lie = this.surface.lie(this.state.x, this.state.y)
				if (isChip(lie)) {
					const { h, vz } = chipFor(this.surface, aim.d, lie)
					this.strike(aim.vx * h, aim.vy * h, vz)
				} else {
					const v = speedFor(this.surface, aim.d)
					this.strike(aim.vx * v, aim.vy * v)
				}
			}
			if (mode === 'putt' || mode === 'pinch') clearAim()
			mode = pointers.size === 1 && mode === 'pinch' ? 'orbit' : pointers.size ? mode : null
			this.wake()
		}
		el.addEventListener('pointerup', up)
		el.addEventListener('pointercancel', (e) => {
			aim = null
			up(e)
		})
		// Escape lets go of a putt without hitting it.
		this.handleKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && mode === 'putt') {
				mode = null
				clearAim()
				this.wake()
			}
			this.shiftHeld = e.shiftKey
			if ((e.target as HTMLElement).closest?.('input, select, textarea') || document.querySelector('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey) return
			if (e.key.startsWith('Arrow')) {
				e.preventDefault()
				this.keys.add(e.key)
				this.goal = null
				this.wake()
			} else if (e.key === 'r' || e.key === 'R') this.frameAddress(false)
		}
		this.handleKeyUp = (e: KeyboardEvent) => {
			this.keys.delete(e.key)
			this.shiftHeld = e.shiftKey
		}
		this.handleBlur = () => this.keys.clear()
		addEventListener('keydown', this.handleKey)
		addEventListener('keyup', this.handleKeyUp)
		addEventListener('blur', this.handleBlur)
		el.addEventListener(
			'wheel',
			(e) => {
				e.preventDefault()
				this.goal = null
				this.view.dist = THREE.MathUtils.clamp(this.view.dist * Math.exp(e.deltaY * 0.001), 1.2, 140)
				this.wake()
			},
			{ passive: false },
		)
	}

	/**
	 * Arrow keys walk the camera: up and down go forward and back, left and
	 * right step sideways. With Shift, up and down raise and lower the view.
	 */
	private walk(dt: number) {
		const k = this.keys
		const side = (k.has('ArrowRight') ? 1 : 0) - (k.has('ArrowLeft') ? 1 : 0)
		const fwd = (k.has('ArrowUp') ? 1 : 0) - (k.has('ArrowDown') ? 1 : 0)
		const v = this.view
		if (this.shiftHeld) {
			v.pitch = THREE.MathUtils.clamp(v.pitch + fwd * 0.9 * dt, 0.05, 1.5)
			return this.reaim()
		}
		// Forward is horizontal, away from the camera. Faster when further out.
		const fx = -Math.sin(v.yaw)
		const fz = -Math.cos(v.yaw)
		const speed = Math.max(2, v.dist * 0.6) * dt
		const lim = WORLD / 2 - 1
		v.target.x = THREE.MathUtils.clamp(v.target.x + (fx * fwd - fz * side) * speed, -lim, lim)
		v.target.z = THREE.MathUtils.clamp(v.target.z + (fz * fwd + fx * side) * speed, -lim, lim)
		v.target.y = this.surface.height(v.target.x, -v.target.z)
		this.reaim()
	}
	private shiftHeld = false

	// --- loop -------------------------------------------------------------------
	private wake(seconds = 1.5) {
		this.active = Math.max(this.active, seconds)
	}

	private frame = (now: number) => {
		if (this.disposed) return
		this.raf = requestAnimationFrame(this.frame)
		const dt = Math.min(0.1, (now - (this.last || now)) / 1000)
		this.last = now
		// Idle: 20 fps is plenty for a flag and drifting clouds.
		const busy = this.active > 0 || this.rolling || this.goal || this.sinking || this.keys.size > 0
		this.acc += dt
		if (!busy && this.acc < 0.05) return
		const step_dt = busy ? dt : this.acc
		this.acc = 0
		this.active -= step_dt
		if (!this.surface) return this.renderer.render(this.scene, this.camera)
		if (this.keys.size) this.walk(step_dt)

		if (this.rolling) {
			const ox = this.state.x
			const oy = this.state.y
			let state: Roll = 'rolling'
			for (let t = 0; t < step_dt && state === 'rolling'; t += DT) {
				const fall = this.state.z ? -this.state.vz! : 0
				state = step(this.state, this.surface, this.pin, DT)
				if (fall > 0 && this.state.z === 0) this.events.onLand(fall)
			}
			// Spin the ball by the distance it rolled.
			const mx = this.state.x - ox
			const my = this.state.y - oy
			const m = Math.hypot(mx, my)
			if (m > 0) this.ball.rotateOnWorldAxis(new THREE.Vector3(-my / m, 0, -mx / m), m / (BALL_R * this.ball.scale.x))
			if (state === 'rolling') this.events.onMove([this.state.x, this.state.y])
			if (state !== 'rolling') {
				this.rolling = false
				if (state === 'holed') this.sinking = 0.0001
				else {
					// Ready for the next putt, with the camera back behind the ball.
					this.canPutt = true
					this.frameAddress(false)
					this.events.onRest(state, [this.state.x, this.state.y])
				}
			}
		}
		if (this.sinking) {
			this.sinking = Math.min(1, this.sinking + step_dt * 4)
			if (this.sinking >= 1) {
				this.sinking = 0
				this.ball.visible = false
				this.events.onRest('holed', this.pin)
			}
		}

		// Follow the ball while it rolls, keeping it between the camera and the pin.
		// Near the pin the bearing is unstable, so the camera holds still there.
		if (this.rolling && !this.top && Math.hypot(this.pin[0] - this.state.x, this.pin[1] - this.state.y) > 0.5) this.frameAddress(false)
		else if ((this.rolling || this.sinking) && !this.top) this.goal = null

		if (this.goal) {
			const k = 1 - Math.exp(-step_dt * 4)
			const v = this.view
			const g = this.goal
			v.target.lerp(g.target, k)
			let dy = g.yaw - v.yaw
			dy = Math.atan2(Math.sin(dy), Math.cos(dy))
			v.yaw += dy * k
			v.pitch += (g.pitch - v.pitch) * k
			v.dist += (g.dist - v.dist) * k
			if (v.target.distanceTo(g.target) < 0.01 && Math.abs(dy) < 0.002 && Math.abs(g.dist - v.dist) < 0.01) this.goal = null
		}
		this.applyCamera()
		if (this.ball.visible) this.placeBallMesh()
		this.fadeTrees()
		this.placeTarget()

		// The flag turns side-on to the camera, so the cloth never shows edge-on,
		// and grows with distance like the ball. Its top stays at the top of the stick.
		const fd = this.camera.position.distanceTo(this.cup.position)
		const fs = THREE.MathUtils.clamp(fd / 18, 1, 1.6)
		this.flag.rotation.y = Math.atan2(this.camera.position.x - this.cup.position.x, this.camera.position.z - this.cup.position.z)
		this.flag.scale.setScalar(fs)
		this.flag.position.y = 2.125 - 0.175 * fs

		// Flag ripple and cloud drift.
		const t = now / 1000
		const pos = this.flag.geometry.attributes.position
		for (let i = 0; i < pos.count; i++) {
			const x = this.flagBase[i * 3]
			pos.setZ(i, Math.sin(x * 9 - t * 5) * 0.035 * x * 2)
		}
		pos.needsUpdate = true
		this.flag.geometry.computeVertexNormals()
		for (const c of this.clouds) c.position.x += step_dt * 2
		this.renderer.render(this.scene, this.camera)
	}

	resize() {
		const w = this.container.clientWidth
		const h = this.container.clientHeight
		if (!w || !h) return
		this.renderer.setSize(w, h)
		this.camera.aspect = w / h
		// Portrait phones get a wider view so the green still fits.
		this.camera.fov = w < h ? 62 : 48
		this.camera.updateProjectionMatrix()
		this.wake()
	}

	dispose() {
		this.disposed = true
		cancelAnimationFrame(this.raf)
		this.ro.disconnect()
		this.renderer.dispose()
		this.renderer.domElement.remove()
		this.target.remove()
		this.pull.remove()
		removeEventListener('keydown', this.handleKey)
		removeEventListener('keyup', this.handleKeyUp)
		removeEventListener('blur', this.handleBlur)
	}
}

// --- textures and shapes --------------------------------------------------------
function canvas(size: number) {
	const cv = document.createElement('canvas')
	cv.width = cv.height = size
	return [cv, cv.getContext('2d')!] as const
}

function radial(inner: string, outer: string) {
	const [cv, ctx] = canvas(64)
	const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
	g.addColorStop(0, inner)
	g.addColorStop(1, outer)
	ctx.fillStyle = g
	ctx.fillRect(0, 0, 64, 64)
	return new THREE.CanvasTexture(cv)
}

function cloudTexture() {
	const [cv, ctx] = canvas(256)
	const r = rng(7)
	for (let i = 0; i < 26; i++) {
		const x = 50 + r() * 156
		const y = 110 + (r() - 0.5) * 60 - Math.sin(((x - 50) / 156) * Math.PI) * 30
		const rad = 22 + r() * 34
		const g = ctx.createRadialGradient(x, y, 0, x, y, rad)
		g.addColorStop(0, 'rgba(255,255,255,0.55)')
		g.addColorStop(1, 'rgba(255,255,255,0)')
		ctx.fillStyle = g
		ctx.fillRect(0, 0, 256, 256)
	}
	const t = new THREE.CanvasTexture(cv)
	t.colorSpace = THREE.SRGBColorSpace
	return t
}

function grassBump() {
	const [cv, ctx] = canvas(128)
	const img = ctx.createImageData(128, 128)
	const r = rng(3)
	for (let i = 0; i < img.data.length; i += 4) {
		const v = 110 + r() * 100
		img.data[i] = img.data[i + 1] = img.data[i + 2] = v
		img.data[i + 3] = 255
	}
	ctx.putImageData(img, 0, 0)
	const t = new THREE.CanvasTexture(cv)
	t.wrapS = t.wrapT = THREE.RepeatWrapping
	return t
}

function dimples() {
	const [cv, ctx] = canvas(256)
	ctx.fillStyle = '#fff'
	ctx.fillRect(0, 0, 256, 256)
	ctx.fillStyle = '#9a9a9a'
	for (let y = 0; y < 16; y++)
		for (let x = 0; x < 16; x++) {
			ctx.beginPath()
			ctx.arc(x * 16 + (y % 2) * 8 + 4, y * 16 + 8, 5, 0, Math.PI * 2)
			ctx.fill()
		}
	return new THREE.CanvasTexture(cv)
}

function flagTexture(n: number, colour: string) {
	const [cv, ctx] = canvas(128)
	ctx.fillStyle = colour
	ctx.fillRect(0, 0, 128, 128)
	ctx.fillStyle = colour === '#f2c200' ? '#0b3d1e' : '#ffffff'
	ctx.font = 'bold 72px system-ui, sans-serif'
	ctx.textAlign = 'center'
	ctx.textBaseline = 'middle'
	ctx.fillText(String(n), 64, 70)
	const t = new THREE.CanvasTexture(cv)
	t.colorSpace = THREE.SRGBColorSpace
	return t
}

/** Push a sphere's vertices in and out so tree crowns look leafy, not round. */
function lumpy(source: THREE.BufferGeometry, seed: number) {
	// Shared vertices, so the crown shades smooth instead of faceted.
	source.deleteAttribute('normal')
	source.deleteAttribute('uv')
	const geo = mergeVertices(source)
	const pos = geo.attributes.position
	const v = new THREE.Vector3()
	const r = rng(seed)
	const waves = Array.from({ length: 4 }, () => new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(3 + r() * 4))
	for (let i = 0; i < pos.count; i++) {
		v.fromBufferAttribute(pos, i)
		let k = 1
		for (const w of waves) k += Math.sin(v.dot(w)) * 0.07
		v.multiplyScalar(k)
		pos.setXYZ(i, v.x, v.y, v.z)
	}
	geo.computeVertexNormals()
	return geo
}
