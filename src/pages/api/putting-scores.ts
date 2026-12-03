// Putting Greens leaderboard, in the lab's own D1 database (LAB_DB, schema in
// migrations/). GET ?course= returns the best rounds; POST saves a round and
// returns the board.
// ponytail: the client reports its own putts, so a determined cheat can post
// any valid card. Add a signed round token or server replay if that happens.
import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

export const prerender = false

const COURSES = new Set(['augusta', 'aronimink', 'shinnecock', 'birkdale'])
const VISITOR = /^[0-9a-f-]{36}$/
const MAX_PUTTS = 8 // matches the pick-up rule in Putting.tsx
const TOP = 20
// Rules version (see migrations/0002): only rounds under the current rules are ranked.
const VERSION = 2

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

async function board(db: D1Database, course: string) {
	const { results } = await db
		.prepare('SELECT name, putts, country, created_at AS at FROM putting_scores WHERE course = ? AND version = ? ORDER BY putts, created_at, id LIMIT ?')
		.bind(course, VERSION, TOP)
		.all()
	return { scores: results }
}

export const GET: APIRoute = async ({ url }) => {
	const course = url.searchParams.get('course') ?? ''
	if (!COURSES.has(course)) return json({ error: 'Invalid course' }, 400)
	return json(await board(env.LAB_DB, course))
}

export const POST: APIRoute = async ({ request }) => {
	const body: Record<string, unknown> = (await request.json().catch(() => null)) ?? {}
	const { course, visitor, holes, version } = body
	const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : ''
	if (typeof course !== 'string' || !COURSES.has(course)) return json({ error: 'Invalid course' }, 400)
	if (name.length < 1 || name.length > 20) return json({ error: 'Name must be 1–20 characters' }, 400)
	if (typeof visitor !== 'string' || !VISITOR.test(visitor)) return json({ error: 'Invalid visitor' }, 400)
	// A page loaded before the rules changed played the old game.
	if (version !== VERSION) return json({ error: 'The game has changed. Reload to play the new version.' }, 409)
	if (!Array.isArray(holes) || holes.length !== 18 || !holes.every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_PUTTS)) {
		return json({ error: 'Invalid card' }, 400)
	}
	// A round takes minutes, so more than a few posts a minute from one IP is a script.
	// Keyed by IP, not visitor: a script can make new visitor ids.
	const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
	if (!(await env.SCORES_LIMIT.limit({ key: ip })).success) return json({ error: 'Too many scores, try again soon' }, 429)
	const putts = (holes as number[]).reduce((s, n) => s + n, 0)
	const { country } = (request.cf ?? {}) as { country?: string }
	await env.LAB_DB.prepare('INSERT INTO putting_scores (course, name, putts, holes, visitor, country, version) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.bind(course, name, putts, JSON.stringify(holes), visitor, country ?? null, VERSION)
		.run()
	return json(await board(env.LAB_DB, course))
}
