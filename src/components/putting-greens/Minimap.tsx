/** @jsxImportSource solid-js */
import { For, createEffect, createMemo } from 'solid-js'
import { type HoleData, type Pt, WORLD } from './green'

const PAD = 4 // metres of ground round the green
const RES = 320 // canvas pixels: sharp up to the map's largest size on a 2x screen

/**
 * The green from above: the front (the approach side) at the bottom, the back
 * at the top, cropped to fit the green and where the hole starts. The ground is
 * the scene's own painted lie map, turned and cropped.
 */
export default function Minimap(props: { hole: HoleData; ground: HTMLCanvasElement; pin: Pt; start: Pt; ball: Pt; trail: Pt[][]; left: boolean }) {
	let canvas!: HTMLCanvasElement
	const view = createMemo(() => {
		const [ax, ay] = props.hole.approach
		const l = Math.hypot(ax, ay) || 1
		const fx = ax / l
		const fy = ay / l
		// Map x is to the right of someone at the front facing the back; map y points to the front.
		const to = ([x, y]: Pt): Pt => [-fy * x + fx * y, fx * x + fy * y]
		const pts = [...props.hole.outline, props.start].map(to)
		const xs = pts.map((p) => p[0])
		const ys = pts.map((p) => p[1])
		const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + PAD * 2
		const x0 = (Math.max(...xs) + Math.min(...xs) - size) / 2
		const y0 = (Math.max(...ys) + Math.min(...ys) - size) / 2
		return { fx, fy, to, x0, y0, size }
	})

	createEffect(() => {
		const { fx, fy, x0, y0, size } = view()
		const g = props.ground
		const ctx = canvas.getContext('2d')!
		// Ground pixel (gx, gy) is world (x, y) = ((gx - P/2) / k, (P/2 - gy) / k); then turn and scale to the map.
		const k = g.width / WORLD
		const c = g.width / 2 / k
		const s = RES / size
		ctx.imageSmoothingQuality = 'high'
		ctx.setTransform((-s * fy) / k, (s * fx) / k, (-s * fx) / k, (-s * fy) / k, s * (c * (fy + fx) - x0), s * (c * (fy - fx) - y0))
		ctx.drawImage(g, 0, 0)
	})

	// Off the map, the ball and its path sit on its edge.
	const at = (p: Pt) => {
		const { to, x0, y0, size } = view()
		const r = size * 0.035
		const [x, y] = to(p)
		return { cx: Math.min(Math.max(x, x0 + r), x0 + size - r), cy: Math.min(Math.max(y, y0 + r), y0 + size - r), r }
	}
	const pin = () => at(props.pin)
	const ball = () => at(props.ball)

	return (
		<div class="pg-map pg-panel" classList={{ 'is-left': props.left }} aria-hidden="true">
			<canvas ref={canvas} width={RES} height={RES} />
			<svg viewBox={`${view().x0} ${view().y0} ${view().size} ${view().size}`}>
				{/* Each shot's path, with a ghost ball where it was struck from. */}
				<For each={props.trail}>
					{(path, i) => (
						<g classList={{ 'is-now': i() === props.trail.length - 1 }}>
							<polyline class="pg-map-path" points={path.map((p) => `${at(p).cx},${at(p).cy}`).join(' ')} />
							<circle class="pg-map-ghost" cx={at(path[0]).cx} cy={at(path[0]).cy} r={at(path[0]).r * 0.55} />
						</g>
					)}
				</For>
				{/* The flag: a cup, a pole and a pennant blowing right. */}
				<g class="pg-map-pin">
					<circle class="pg-map-cup" cx={pin().cx} cy={pin().cy} r={pin().r * 0.4} />
					<line x1={pin().cx} y1={pin().cy} x2={pin().cx} y2={pin().cy - pin().r * 2.5} />
					<path d={`M${pin().cx} ${pin().cy - pin().r * 2.5}l${pin().r * 1.5} ${pin().r * 0.5}l${-pin().r * 1.5} ${pin().r * 0.5}Z`} />
				</g>
				<circle class="pg-map-ball" cx={ball().cx} cy={ball().cy} r={ball().r * 0.7} />
			</svg>
		</div>
	)
}
