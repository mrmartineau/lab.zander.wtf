/** @jsxImportSource solid-js */
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js'
import data from './greens.json'
import { type CourseData, type HoleData, type Pt, hash, isChip, placeHole, RULES_VERSION, rng } from './green'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger, Dialog, DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Popover } from '@mrmartineau/zui/solid'
import Minimap from './Minimap'
import { GreenScene } from './scene'
import { playChip, playHit, playHole, playLand } from './sound'
import './putting-greens.css'

const COURSES = (data as unknown as { courses: CourseData[] }).courses
// Surveyed heights per course, loaded when the course is first played.
type Lidar = { holes: Record<string, HoleData['lidar']> }
const LIDAR = import.meta.glob<Lidar>('./lidar/*.json', { import: 'default' })
// Per course: the pending load, or true once the heights are in.
const lidarState = new Map<string, Promise<void> | true>()
async function loadLidar(c: CourseData) {
	const load = LIDAR[`./lidar/${c.id}.json`]
	try {
		if (load) {
			const { holes } = await load()
			for (const h of c.holes) h.lidar = holes[h.n]
		}
	} catch {
		// Keep the generated contours if the file fails to load.
	}
	lidarState.set(c.id, true)
}
const TOUCH = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
const MAX_PUTTS = 8 // a hole is picked up at this many
const PAR = 3 // a pitch on and two putts
const HOLES = 18
type Mode = 'round' | 'free'
type Note = { text: string; tone: 'good' | 'bad' | 'info'; next?: boolean } | null
type Score = { name: string; putts: number; country: string | null; at: number }

const store = {
	get: (k: string) => {
		try {
			return localStorage.getItem(k)
		} catch {
			return null
		}
	},
	set: (k: string, v: string) => {
		try {
			localStorage.setItem(k, v)
		} catch {
			// Storage blocked (private window): the name just isn't remembered.
		}
	},
}

function visitorId() {
	let v = store.get('reactions-visitor')
	if (!v) {
		v = crypto.randomUUID()
		store.set('reactions-visitor', v)
	}
	return v
}

// The game runs in metres; distances show in yards, as golfers count them.
const yd = (m: number) => {
	const y = m * 1.0936
	return `${y < 10 ? y.toFixed(1) : Math.round(y)} yd`
}

export default function Putting() {
	let host!: HTMLDivElement
	let root!: HTMLDivElement
	let scene: GreenScene | undefined
	const savedCourse = COURSES.findIndex((c) => c.id === store.get('putting-course'))
	const [courseIdx, setCourseIdx] = createSignal(Math.max(0, savedCourse))
	const [holeIdx, setHoleIdx] = createSignal(0)
	const [mode, setMode] = createSignal<Mode>('round')
	const [putts, setPutts] = createSignal(0)
	const [card, setCard] = createSignal<(number | null)[]>(Array(HOLES).fill(null))
	const [roundSeed, setRoundSeed] = createSignal(Math.floor(Math.random() * 1e9))
	const [holed, setHoled] = createSignal(false)
	const [rolling, setRolling] = createSignal(false)
	const [aim, setAim] = createSignal<number | null>(null)
	const [aimLeft, setAimLeft] = createSignal(false)
	const [toPin, setToPin] = createSignal(0)
	// The minimap's hole, painted ground and pin: null until the hole is placed.
	const [map, setMap] = createSignal<{ hole: HoleData; ground: HTMLCanvasElement; pin: Pt; start: Pt } | null>(null)
	const [ballAt, setBallAt] = createSignal<Pt>([0, 0])
	// Every shot's path on this hole, the one rolling now last.
	const [trail, setTrail] = createSignal<Pt[][]>([])
	const extend = (p: Pt) =>
		setTrail((t) => {
			const path = t.at(-1)
			if (!path) return t
			const [x, y] = path.at(-1)!
			// ponytail: a point every 25 cm, plenty at minimap scale
			return Math.hypot(p[0] - x, p[1] - y) < 0.25 ? t : [...t.slice(0, -1), [...path, p]]
		})
	const [note, setNote] = createSignal<Note>(null)
	const [top, setTop] = createSignal(false)
	const [slopeOn, setSlopeOn] = createSignal(false)
	// A tip points at Slope until it is used or dismissed.
	const [slopeSeen, setSlopeSeen] = createSignal(Boolean(store.get('putting-slope-seen')))
	const seeSlope = () => {
		setSlopeSeen(true)
		store.set('putting-slope-seen', '1')
	}
	const [menu, setMenu] = createSignal(false)
	// iPhone Safari can't put a page element full screen, so the button hides there.
	const doc = document as Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void }
	const canFull = Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled)
	const [full, setFull] = createSignal(false)
	const toggleFull = () => {
		const el = root as HTMLElement & { webkitRequestFullscreen?: () => void }
		if (doc.fullscreenElement || doc.webkitFullscreenElement) (doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc))?.()
		else (el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el))?.()
	}
	// Every visit starts by asking for a course. The rules open after it on a first visit.
	const [pick, setPick] = createSignal(true)
	const [help, setHelp] = createSignal(false)
	const donePick = () => {
		if (!pick()) return
		setPick(false)
		if (!store.get('putting-help-seen')) setHelp(true)
	}
	const closeHelp = () => {
		setHelp(false)
		store.set('putting-help-seen', '1')
	}
	const [finished, setFinished] = createSignal(false)
	// The scorecard dialog can be closed and opened again; the round stays finished.
	const [doneOpen, setDoneOpen] = createSignal(false)
	// Dialogs slide in from the right on wide screens and up from the bottom on phones.
	const wide = matchMedia('(min-width: 52rem)')
	const [side, setSide] = createSignal<'right' | 'bottom'>(wide.matches ? 'right' : 'bottom')
	const onWide = () => setSide(wide.matches ? 'right' : 'bottom')
	wide.addEventListener('change', onWide)
	onCleanup(() => wide.removeEventListener('change', onWide))
	// A question to answer before something throws away a round.
	const [ask, setAsk] = createSignal<{ title: string; body: string; run: () => void } | null>(null)
	const [board, setBoard] = createSignal<Score[] | null>(null)
	const [boardError, setBoardError] = createSignal(false)
	const [name, setName] = createSignal(store.get('putting-name') ?? '')
	const [submitted, setSubmitted] = createSignal<'idle' | 'sending' | 'done' | 'error'>('idle')
	const [saveError, setSaveError] = createSignal('')
	let lastSpot: Pt = [0, 0]
	let noteTimer = 0

	const course = createMemo(() => COURSES[courseIdx()])
	const hole = createMemo(() => course().holes[holeIdx()])
	const total = createMemo(() => card().reduce<number>((s, n) => s + (n ?? 0), 0))
	const played = createMemo(() => card().filter((n) => n != null).length)
	const toPar = createMemo(() => total() - played() * PAR)
	const canMove = () => mode() === 'free' || holed()
	// Show the Slope tip once the ball sits on the green, when reading the break matters.
	const slopeTip = () => !slopeSeen() && !slopeOn() && !rolling() && !holed() && putts() > 0 && aim() == null && scene != null && !isChip(scene.lieAt(ballAt()))
	// A round with holes played, or a finished one not yet on the leaderboard.
	const atRisk = () => mode() === 'round' && ((played() > 0 && !finished()) || (finished() && submitted() !== 'done'))
	const guard = (run: () => void) => {
		if (!atRisk()) return run()
		setAsk(
			finished()
				? { title: 'Leave without saving your score?', body: `Your round of ${total()} on ${course().name} isn't on the leaderboard yet.`, run }
				: { title: 'Leave this round?', body: `You've played ${played()} of ${HOLES} holes on ${course().name}. They won't count.`, run },
		)
	}

	const flash = (n: Note, ms = 2200) => {
		clearTimeout(noteTimer)
		setNote(n)
		if (n && !n.next) noteTimer = window.setTimeout(() => setNote(null), ms)
	}

	function setUp() {
		if (!scene) return
		const c = course()
		if (lidarState.get(c.id) !== true) {
			// Nothing on the old hole counts while the heights load.
			scene.lock()
			setPutts(0)
			setHoled(false)
			setRolling(false)
			setMap(null)
			if (!lidarState.has(c.id)) lidarState.set(c.id, loadLidar(c).then(() => course() === c && setUp()))
			return
		}
		const h = hole()
		scene.load(c, h)
		const seed = mode() === 'round' ? hash(`${roundSeed()}-${c.id}-${h.n}`) : Math.floor(Math.random() * 1e9)
		const { pin, ball, distance } = placeHole(h.outline, rng(seed), scene.surface, h.approach)
		scene.place(pin, ball)
		setMap({ hole: h, ground: scene.ground, pin, start: ball })
		setBallAt(ball)
		setTrail([])
		lastSpot = ball
		setPutts(0)
		setHoled(false)
		setRolling(false)
		setToPin(distance)
		flash({ text: `Hole ${h.n}${h.name ? ` · ${h.name}` : ''} — ${yd(distance)} from the ${scene.lieAt(ball)}`, tone: 'info' }, 3200)
	}

	function newRound(idx = courseIdx()) {
		setCourseIdx(idx)
		store.set('putting-course', COURSES[idx].id)
		setMode('round')
		setCard(Array(HOLES).fill(null))
		setRoundSeed(Math.floor(Math.random() * 1e9))
		setFinished(false)
		setDoneOpen(false)
		setSubmitted('idle')
		setHoleIdx(0)
		setUp()
	}

	function goHole(i: number) {
		if (i < 0 || i >= HOLES) return
		if (mode() === 'round') {
			if (!holed() || i !== holeIdx() + 1) return
		}
		setHoleIdx(i)
		setUp()
	}

	function record(n: number) {
		setHoled(true)
		if (mode() !== 'round') return
		setCard((c) => c.map((v, i) => (i === holeIdx() ? n : v)))
		if (holeIdx() === HOLES - 1) {
			setFinished(true)
			setDoneOpen(true)
			loadBoard()
		}
	}

	onMount(() => {
		scene = new GreenScene(host, {
			onLand: playLand,
			onStroke: (chip) => {
				if (chip) playChip()
				else playHit()
				setPutts((p) => p + 1)
				setRolling(true)
				setNote(null)
				setTrail((t) => [...t, [scene!.ballPos]])
			},
			onMove: (p) => {
				extend(p)
				setBallAt(p)
			},
			onAim: (m, left) => {
				setAim(m)
				if (left != null) setAimLeft(left)
			},
			onRest: (state, at) => {
				setRolling(false)
				extend(at)
				const n = putts()
				if (state === 'holed') {
					playHole()
					setBallAt(at)
					const words = ['', 'Chipped in!', 'Up and down!', 'Three shots', 'Four shots']
					flash({ text: words[n] || `${n} shots`, tone: n < PAR ? 'good' : 'info', next: true })
					record(n)
					return
				}
				if (state === 'lost') {
					// Penalty: one more on the card, replay from where it was struck.
					setPutts((p) => p + 1)
					scene!.setBall(lastSpot)
					flash({ text: scene!.lieAt(at) === 'water' ? 'In the water. +1, replay' : 'Off the green. +1, replay', tone: 'bad' })
				} else {
					lastSpot = at
					const lie = scene!.lieAt(at)
					if (lie === 'bunker') flash({ text: 'In the bunker', tone: 'bad' })
					else if (lie !== 'green') flash({ text: `On the ${lie}`, tone: 'info' })
				}
				const [px, py] = scene!.pinPos
				const [x, y] = state === 'lost' ? lastSpot : at
				setToPin(Math.hypot(x - px, y - py))
				setBallAt([x, y])
				if (putts() >= MAX_PUTTS) {
					scene!.lock()
					flash({ text: `Picked up: ${MAX_PUTTS}`, tone: 'bad', next: true })
					record(MAX_PUTTS)
				}
			},
		})
		setUp()

		const handleKeydown = (e: KeyboardEvent) => {
			// Open dialogs keep their own keys; Escape closes them natively.
			if ((e.target as HTMLElement).closest('input, select, textarea') || document.querySelector('dialog[open]')) return
			if (e.key === '[') goHole(holeIdx() - 1)
			else if (e.key === ']' || (e.key === 'Enter' && holed())) next()
			else if (e.key === 't' || e.key === 'T') toggleTop()
			else if (e.key === 'g' || e.key === 'G') toggleSlope()
			else if ((e.key === 'n' || e.key === 'N') && mode() === 'free') setUp()
			else if (e.key === '?' || e.key === 'h' || e.key === 'H') setHelp(!help())
			else if ((e.key === 'f' || e.key === 'F') && canFull) toggleFull()
		}
		addEventListener('keydown', handleKeydown)
		const handleFullscreenChange = () => setFull(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement))
		document.addEventListener('fullscreenchange', handleFullscreenChange)
		document.addEventListener('webkitfullscreenchange', handleFullscreenChange)
		onCleanup(() => {
			removeEventListener('keydown', handleKeydown)
			document.removeEventListener('fullscreenchange', handleFullscreenChange)
			document.removeEventListener('webkitfullscreenchange', handleFullscreenChange)
		})
	})
	onCleanup(() => scene?.dispose())

	const toggleTop = () => {
		setTop(!top())
		scene?.setTop(top())
	}
	const toggleSlope = () => {
		seeSlope()
		setSlopeOn(!slopeOn())
		scene?.setSlope(slopeOn())
	}
	const next = () => {
		if (finished()) return
		if (holeIdx() < HOLES - 1) goHole(holeIdx() + 1)
		else if (mode() === 'free') {
			setHoleIdx(0)
			setUp()
		}
	}

	// --- leaderboard ---------------------------------------------------------
	let boardLoad: AbortController | undefined
	async function loadBoard() {
		const id = course().id
		boardLoad?.abort()
		boardLoad = new AbortController()
		setBoard(null)
		setBoardError(false)
		try {
			const r = await fetch(`/api/putting-scores?course=${id}`, { signal: boardLoad.signal })
			if (!r.ok) throw new Error()
			const { scores } = (await r.json()) as { scores: Score[] }
			if (id === course().id) setBoard(scores)
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return
			if (id !== course().id) return
			setBoard([])
			setBoardError(true)
		}
	}
	createEffect(on(menu, (open) => open && loadBoard()))

	async function submit(e: SubmitEvent) {
		e.preventDefault()
		const n = name().trim()
		if (!n) return
		store.set('putting-name', n)
		setSubmitted('sending')
		const id = course().id
		try {
			const r = await fetch('/api/putting-scores', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ course: id, name: n, holes: card(), visitor: visitorId(), version: RULES_VERSION }),
			})
			if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error)
			const { scores } = (await r.json()) as { scores: Score[] }
			// A new round started while this was in flight: leave it alone.
			if (id !== course().id) return
			setBoard(scores)
			setBoardError(false)
			setSubmitted('done')
		} catch (error) {
			// The API's own words where it gave some, such as a rules change needing a reload.
			setSaveError((error as Error).message)
			setSubmitted('error')
		}
	}

	const Board = () => (
		<Show when={!boardError()} fallback={<p class="pg-error">Couldn't load the scores. Try again later.</p>}>
			<Show when={board()} fallback={<p class="pg-muted">Loading scores…</p>}>
				<Show when={board()!.length} fallback={<p class="pg-muted">No rounds yet. Be the first.</p>}>
					<ol class="pg-board">
						<For each={board()}>
							{(s) => (
								<li>
									<span class="pg-board-name">{s.name}</span>
									<span class="pg-muted">{s.country ?? ''}</span>
									<strong>{s.putts}</strong>
								</li>
							)}
						</For>
					</ol>
				</Show>
			</Show>
		</Show>
	)

	const Card = () => (
		<div class="pg-card" role="table" aria-label="Scorecard">
			<For each={[0, 9]}>
				{(start) => (
					<div class="pg-card-row" role="row">
						<For each={card().slice(start, start + 9)}>
							{(n, i) => (
								<div role="cell" class="pg-card-cell" classList={{ 'is-good': n != null && n < PAR, 'is-bad': n != null && n > PAR, 'is-now': start + i() === holeIdx() && mode() === 'round' }}>
									<small>{start + i() + 1}</small>
									<span>{n ?? '·'}</span>
								</div>
							)}
						</For>
					</div>
				)}
			</For>
		</div>
	)

	return (
		<div class="pg" ref={root}>
			<div class="pg-canvas" ref={host} />

			<div class="pg-hud pg-hud-top">
				<div class="pg-panel pg-info">
					<button class="pg-info-open" type="button" onClick={() => setMenu(true)} aria-label="Scorecard, courses and leaderboard">
						<span class="pg-course">
							{course().name} <span class="pg-muted">· {course().major}</span>
						</span>
						<strong class="pg-hole">
							Hole {hole().n}
							<Show when={hole().name}> · {hole().name}</Show>
						</strong>
					</button>
					<span class="pg-muted">
						Par {hole().par ?? '–'} · {yd(toPin())} to the pin ·{' '}
						<button class="pg-stimp" type="button" popovertarget="pg-stimp-info" style={{ 'anchor-name': '--pg-stimp-info' }}>
							stimp {course().stimp} <i class="ph ph-info" aria-hidden="true" />
						</button>
					</span>
					<Popover id="pg-stimp-info" class="pg-stimp-info">
						<strong>Stimp {course().stimp}</strong>
						<p>The stimp reading is a gauge of how fast the greens are: the higher it is, the faster the ball rolls.</p>
						<ul>
							<li>8–10: a typical club course</li>
							<li>11–12: a tour event</li>
							<li>13–14: Augusta in Masters week</li>
						</ul>
					</Popover>
				</div>
				<div class="pg-panel pg-score" aria-live="polite">
					<span class="pg-big">{putts()}</span>
					<span class="pg-muted">{putts() === 1 ? 'shot' : 'shots'}</span>
					<Show when={mode() === 'round'}>
						<span class="pg-round">
							Round {total()} <span class="pg-muted">({toPar() > 0 ? `+${toPar()}` : toPar() || 'E'})</span>
						</span>
					</Show>
					<Show when={mode() === 'free'}>
						<span class="pg-round pg-muted">Free play</span>
					</Show>
					<Show when={finished() && !doneOpen()}>
						<button class="zui-button zui-button-size-xs zui-button-color-accent" type="button" onClick={() => setDoneOpen(true)}>
							Results
						</button>
					</Show>
				</div>
				<Show when={map()}>{(m) => <Minimap hole={m().hole} ground={m().ground} pin={m().pin} start={m().start} ball={ballAt()} trail={trail()} left={aimLeft()} />}</Show>
			</div>

			<Show when={aim() != null}>
				<div class="pg-power pg-panel" classList={{ 'is-right': aimLeft() }} aria-hidden="true">
					<div class="pg-power-bar" style={{ 'clip-path': `inset(${100 - Math.min(100, (aim()! / Math.max(20, toPin() * 1.6)) * 100)}% 0 0 0)` }} />
					<div class="pg-power-pin" style={{ bottom: `${Math.min(100, (toPin() / Math.max(20, toPin() * 1.6)) * 100)}%` }}>
						<span class="pg-power-label">
							<i class="ph ph-flag-pennant" aria-hidden="true" /> Pin {yd(toPin())}
						</span>
					</div>
					<span class="pg-power-aim">{yd(aim()!)}</span>
				</div>
			</Show>

			<Show when={note()}>
				<div class="pg-note" classList={{ [`is-${note()!.tone}`]: true }} role="status">
					<span>{note()!.text}</span>
					<Show when={note()!.next && !finished()}>
						<button class="zui-button zui-button-color-accent zui-button-size-sm" type="button" onClick={next}>
							Next hole <i class="ph ph-arrow-right" aria-hidden="true" />
						</button>
					</Show>
				</div>
			</Show>

			<Show when={putts() === 0 && !rolling() && !note() && aim() == null}>
				<p class="pg-hint">{TOUCH ? 'Drag anywhere and pull back to pitch it on · two fingers to look around' : 'Drag anywhere and pull back to pitch it on · right-drag to look around'}</p>
			</Show>

			<div class="pg-hud pg-hud-bottom">
				<div class="pg-panel pg-nav">
					<button class="zui-button zui-button-variant-ghost zui-button-icon" type="button" disabled={!canMove() || holeIdx() === 0 || mode() === 'round'} onClick={() => goHole(holeIdx() - 1)} aria-label="Previous hole">
						<i class="ph ph-caret-left" aria-hidden="true" />
					</button>
					<span class="pg-nav-label">
						{hole().n}/{HOLES}
					</span>
					<button class="zui-button zui-button-variant-ghost zui-button-icon" type="button" disabled={!canMove() || (mode() === 'round' && holeIdx() === HOLES - 1)} onClick={next} aria-label="Next hole">
						<i class="ph ph-caret-right" aria-hidden="true" />
					</button>
				</div>
				<div class="pg-panel pg-tools">
					<button class="zui-button zui-button-variant-ghost" classList={{ 'is-on': top() }} type="button" onClick={toggleTop} aria-pressed={top()} title="Top view (T)">
						<i class="ph ph-arrow-line-down" aria-hidden="true" />
						<span>Top</span>
					</button>
					<button class="zui-button zui-button-variant-ghost" type="button" onClick={() => (top() ? toggleTop() : scene?.recenter())} title="Recenter on the ball (R)">
						<i class="ph ph-crosshair" aria-hidden="true" />
						<span>Recenter</span>
					</button>
					<div class="pg-tip-anchor">
						<button class="zui-button zui-button-variant-ghost" classList={{ 'is-on': slopeOn(), 'is-tipped': slopeTip() }} type="button" onClick={toggleSlope} aria-pressed={slopeOn()} title="Slope arrows (G)">
							<i class="ph ph-arrows-down-up" aria-hidden="true" />
							<span>Slope</span>
						</button>
						<Show when={slopeTip()}>
							<div class="pg-tip" role="status">
								<span>Try Slope to see which way the green breaks</span>
								<button class="pg-tip-close" type="button" onClick={seeSlope} aria-label="Dismiss tip">
									<i class="ph ph-x" aria-hidden="true" />
								</button>
							</div>
						</Show>
					</div>
					<Show when={mode() === 'free'}>
						<button class="zui-button zui-button-variant-ghost" type="button" onClick={setUp} title="New pin and ball (N)">
							<i class="ph ph-shuffle" aria-hidden="true" />
							<span>New</span>
						</button>
					</Show>
					<Show when={canFull}>
						<button class="zui-button zui-button-variant-ghost" type="button" onClick={toggleFull} aria-pressed={full()} title={full() ? 'Exit full screen (F)' : 'Full screen (F)'}>
							<i class={`ph ${full() ? 'ph-corners-in' : 'ph-corners-out'}`} aria-hidden="true" />
							<span>{full() ? 'Exit' : 'Full'}</span>
						</button>
					</Show>
					<button class="zui-button zui-button-variant-ghost" type="button" onClick={() => setHelp(true)} title="How to play (?)">
						<i class="ph ph-question" aria-hidden="true" />
						<span>Help</span>
					</button>
					<button class="zui-button zui-button-variant-ghost" type="button" onClick={() => setMenu(true)} title="Scorecard, courses and leaderboard">
						<i class="ph ph-clipboard-text" aria-hidden="true" />
						<span>Scorecard</span>
					</button>
				</div>
			</div>

			<Dialog open={pick()} onClose={donePick} closedby="closerequest" class="pg-dlg" aria-labelledby="pg-pick-title">
				<DialogHeader>
					<DialogTitle id="pg-pick-title">Where do you want to play?</DialogTitle>
				</DialogHeader>
				<DialogBody>
					<div class="pg-courses">
						<For each={COURSES}>
							{(c, i) => (
								<button class="pg-course-btn" classList={{ 'is-on': i() === courseIdx() }} type="button" onClick={() => { newRound(i()); donePick() }}>
									<strong>{c.name}</strong>
									<span class="pg-muted">{c.major} 2026</span>
								</button>
							)}
						</For>
					</div>
					<p class="pg-muted">Each hole starts off the green: pitch it on, then putt out. 18 holes, fewest shots wins.</p>
					<p class="pg-pick-tip">
						<i class="ph ph-arrows-down-up" aria-hidden="true" />
						<span>
							<strong>Read the green with Slope.</strong> It puts arrows on the green that point downhill{TOUCH ? '' : ' (press G)'}. Aim above
							the hole to allow for the break.
						</span>
					</p>
				</DialogBody>
			</Dialog>

			<Dialog open={help()} onClose={closeHelp} position={side()} class="pg-dlg pg-help" aria-labelledby="pg-help-title">
				<DialogHeader>
					<DialogTitle id="pg-help-title">How to play</DialogTitle>
					<button class="zui-button zui-button-variant-ghost zui-button-icon zui-dialog-close" type="button" onClick={closeHelp} aria-label="Close">
						<i class="ph ph-x" aria-hidden="true" />
					</button>
				</DialogHeader>
				<DialogBody>
					<p>
						Hole out in as few shots as you can. Each hole starts on the fairway or rough short of the green: pitch it on, then putt
						out. Par is three shots a hole, so 54 for a round.
					</p>

					<Accordion>
						<AccordionItem open>
							<AccordionTrigger>Pitching and putting</AccordionTrigger>
							<AccordionContent>
						<ul>
							<li>{TOUCH ? 'Put a finger anywhere' : 'Press the left button anywhere'}, then pull back. The ball goes the opposite way, like a slingshot.</li>
							<li>The further you pull, the harder you hit. The meter shows how far the ball would go on a flat green. The white line marks the distance to the pin.</li>
								<li>Off the green you pitch: the ball carries most of the way, hops once and stops. Every pitch has its own backspin. A little lets it run on a few yards; a fair amount checks it short, and sometimes draws it back.</li>
							<li>Let go to play the shot. {TOUCH ? 'Slide back to where you started' : 'Press Escape or slide back to where you started'} to cancel.</li>
							<li>Keep putting from where the ball stops until it drops.</li>
						</ul>
							</AccordionContent>
						</AccordionItem>
						<AccordionItem>
							<AccordionTrigger>Reading the green</AccordionTrigger>
							<AccordionContent>
						<ul>
							<li>Greens slope, so the ball curves downhill as it slows. Aim above the hole to allow for it.</li>
							<li>
								<strong>Slope</strong> shows arrows that point downhill. Longer, warmer arrows are steeper. <strong>Top</strong> shows the
								whole green from above.
							</li>
							<li>Augusta's greens are the fastest, Royal Birkdale's the slowest.</li>
						</ul>
							</AccordionContent>
						</AccordionItem>
						<AccordionItem>
							<AccordionTrigger>Penalties</AccordionTrigger>
							<AccordionContent>
						<ul>
							<li>The fringe, rough and bunkers slow the ball hard. You play on from there.</li>
							<li>Out of a bunker the ball goes higher and lands softer.</li>
							<li>In the water, or more than 33 yards off the green: one penalty shot, then you replay from the same spot.</li>
							<li>After 8 shots the ball is picked up and you score 8.</li>
						</ul>
							</AccordionContent>
						</AccordionItem>
						<AccordionItem>
							<AccordionTrigger>Rounds and free play</AccordionTrigger>
							<AccordionContent>
						<ul>
							<li>Picking a course in the Scorecard starts an 18-hole round. Finish it to post your score to the leaderboard.</li>
							<li>Free play lets you jump to any hole and get a new ball position. Free play scores don't count.</li>
						</ul>
							</AccordionContent>
						</AccordionItem>
					</Accordion>

					<h3>{TOUCH ? 'Looking around' : 'Controls'}</h3>
					<Show
						when={!TOUCH}
						fallback={
							<ul>
								<li>Drag with two fingers to look around, and pinch to zoom.</li>
							</ul>
						}
					>
						<dl class="pg-keys">
							<dt>Right-drag</dt>
							<dd>Look around</dd>
							<dt>Scroll</dt>
							<dd>Zoom</dd>
							<dt><kbd>←</kbd> <kbd>→</kbd></dt>
							<dd>Step left and right</dd>
							<dt><kbd>↑</kbd> <kbd>↓</kbd></dt>
							<dd>Walk forward and back</dd>
							<dt><kbd>Shift</kbd> + <kbd>↑</kbd> <kbd>↓</kbd></dt>
							<dd>Raise and lower the view</dd>
							<dt><kbd>R</kbd></dt>
							<dd>Back behind the ball</dd>
							<dt><kbd>T</kbd></dt>
							<dd>Top view</dd>
							<dt><kbd>G</kbd></dt>
							<dd>Slope arrows</dd>
							<dt><kbd>[</kbd> <kbd>]</kbd></dt>
							<dd>Previous and next hole</dd>
							<dt><kbd>Enter</kbd></dt>
							<dd>Next hole after holing out</dd>
							<dt><kbd>N</kbd></dt>
							<dd>New ball position (free play)</dd>
							<dt><kbd>F</kbd></dt>
							<dd>Full screen</dd>
							<dt><kbd>?</kbd></dt>
							<dd>This help</dd>
						</dl>
					</Show>
					<p class="pg-muted">
						Green shapes, bunkers and trees are real. The slopes come from LiDAR surveys.
					</p>
				</DialogBody>
				<DialogFooter>
					<button class="zui-button zui-button-color-accent" type="button" onClick={closeHelp}>
						Let's play
					</button>
				</DialogFooter>
			</Dialog>

			<Dialog open={menu()} onClose={() => setMenu(false)} position={side()} class="pg-dlg" aria-labelledby="pg-menu-title">
				<DialogHeader>
					<DialogTitle id="pg-menu-title">Scorecard and courses</DialogTitle>
					<button class="zui-button zui-button-variant-ghost zui-button-icon zui-dialog-close" type="button" onClick={() => setMenu(false)} aria-label="Close">
						<i class="ph ph-x" aria-hidden="true" />
					</button>
				</DialogHeader>
				<DialogBody>
					<div class="pg-courses">
						<For each={COURSES}>
							{(c, i) => (
								<button class="pg-course-btn" classList={{ 'is-on': i() === courseIdx() }} type="button" onClick={() => guard(() => { newRound(i()); setMenu(false) })}>
									<strong>{c.name}</strong>
									<span class="pg-muted">{c.major} 2026</span>
								</button>
							)}
						</For>
					</div>
					<p class="pg-muted">Picking a course starts a new 18-hole round. Fewest shots wins.</p>

					<h2>Free play</h2>
					<p class="pg-muted">Jump to any hole on {course().name}. Scores aren't kept.</p>
					<div class="pg-holes">
						<For each={course().holes}>
							{(h, i) => (
								<button class="pg-hole-btn" classList={{ 'is-on': mode() === 'free' && i() === holeIdx() }} type="button" title={h.name} onClick={() => guard(() => { setMode('free'); setFinished(false); setDoneOpen(false); setHoleIdx(i()); setUp(); setMenu(false) })}>
									{h.n}
								</button>
							)}
						</For>
					</div>

					<Show when={mode() === 'round'}>
						<h2>This round</h2>
						<Card />
					</Show>

					<h2>Leaderboard · {course().name}</h2>
					<Board />
					<p class="pg-credit pg-muted">
						Green shapes, bunkers and trees © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors.{' '}
						{course().id === 'birkdale' ? (
							<>Slopes contain Environment Agency information © Environment Agency and/or database right.</>
						) : (
							<>
								Slopes from <a href="https://www.usgs.gov/3d-elevation-program" target="_blank" rel="noopener">USGS 3DEP</a> LiDAR.
							</>
						)}
					</p>
				</DialogBody>
			</Dialog>

			<Dialog open={doneOpen()} onClose={() => setDoneOpen(false)} closedby="closerequest" class="pg-dlg" aria-labelledby="pg-done-title">
				<DialogHeader>
					<DialogTitle id="pg-done-title">
						{course().name}: {total()} shots <span class="pg-muted">({toPar() > 0 ? `+${toPar()}` : toPar() || 'E'})</span>
					</DialogTitle>
					<button class="zui-button zui-button-variant-ghost zui-button-icon zui-dialog-close" type="button" onClick={() => setDoneOpen(false)} aria-label="Close">
						<i class="ph ph-x" aria-hidden="true" />
					</button>
				</DialogHeader>
				<DialogBody>
					<Card />
					<Show
						when={submitted() !== 'done'}
						fallback={<p>Saved. Here's how it stacks up:</p>}
					>
						<form class="pg-submit" onSubmit={submit}>
							<label for="pg-name">Name for the leaderboard</label>
							<div class="pg-submit-row">
								<input id="pg-name" class="zui-input" maxLength={20} required value={name()} onInput={(e) => setName(e.currentTarget.value)} autocomplete="nickname" />
								<button class="zui-button zui-button-color-accent" type="submit" disabled={submitted() === 'sending'}>
									Submit
								</button>
							</div>
							<Show when={submitted() === 'error'}>
								<p class="pg-error">{saveError() || "Couldn't save the score. Try again."}</p>
							</Show>
						</form>
					</Show>
					<h2>Leaderboard</h2>
					<Board />
				</DialogBody>
				<DialogFooter>
					<button class="zui-button zui-button-variant-outline" type="button" onClick={() => { setDoneOpen(false); setMenu(true) }}>
						Another course
					</button>
					<button class="zui-button" type="button" onClick={() => guard(() => newRound())}>
						Play {course().name} again
					</button>
				</DialogFooter>
			</Dialog>

			<Dialog
				open={ask() != null}
				onClose={() => setAsk(null)}
				closedby="closerequest"
				role="alertdialog"
				class="pg-dlg pg-ask"
				aria-labelledby="pg-ask-title"
				aria-describedby="pg-ask-body"
			>
				<DialogHeader>
					<DialogTitle id="pg-ask-title">{ask()?.title}</DialogTitle>
					<DialogDescription id="pg-ask-body">{ask()?.body}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<button class="zui-button zui-button-variant-outline" type="button" onClick={() => setAsk(null)}>
						Keep playing
					</button>
					<button
						class="zui-button zui-button-color-destructive"
						type="button"
						onClick={() => {
							const run = ask()?.run
							setAsk(null)
							run?.()
						}}
					>
						Leave round
					</button>
				</DialogFooter>
			</Dialog>
		</div>
	)
}
