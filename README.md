# lab.zander.wtf

A personal lab site hosting **experiments, little tools and demos**. Built with
[Astro](https://astro.build) (static output) and styled with
[ZUI](https://github.com/mrmartineau/zui).

The homepage lists every lab item; each item is its own page with a bespoke
design.

## Lab items

| Slug                  | What it is                                              |
| :-------------------- | :------------------------------------------------------ |
| `animator`            | Frame-by-frame vector animation — rectangles, ellipses, lines, pen paths, text and pasted or dropped images (with a one-click background); moving a shape on a frame keys it there and holds until its next key (or tweens with Tween on); fps, frame count, loop, onion skin, key dragging on the timeline, undo; named animations saved in the browser (with thumbnails), share links, MP4 (WebM fallback), PNG and SVG export (`node --experimental-strip-types src/components/animator/doc.check.ts` checks the keyframe rules) |
| `cloze-generator`     | Paste text, hide words, test recall — for language teachers |
| `css-icons`           | Icons drawn with nothing but CSS — no SVG, no images    |
| `data-transformation` | A React "dojo" for practising data-transform challenges |
| `drawing-app`         | Kid-friendly drawing app — magic brushes, fill, editable vector shapes (move, stretch, rotate, round corners, see-through fills, bend sides and edit points, SVG export), colouring pages, rotatable text, mirrors, keyboard shortcuts for tools, drawings saved in the browser |
| `playground`          | Creative Coding Playground (Solid + Tweakpane + WebGL shaders) — grainy blobs, silk folds, conic gradients, shards, arcs, bird swarms; drag items on the canvas to move them; favourites, share links, PNG export up to 8192px, looping MP4 export up to 4K |
| `keyboard-only`       | A cursorless page navigated entirely with the keyboard  |
| `loop-synth`          | Step sequencer — draw tunes on a 16/32-step grid, loop one pattern or chain 4 into a song (Follow tracks the playing bar), Space / media keys play-pause, delay + reverb, all synthesised live with the Web Audio API; save compositions in the browser, share links, WAV + MIDI export (`node src/components/loop-synth/song.check.ts` checks the song and file logic) |
| `paper-planes`        | Multiplayer paper plane game (embeds paper-planes.zander.wtf) — share a seed to join the same room and shoot each other |
| `procedural-page`     | An endless page that generates itself as you scroll — seeded randomness, no AI |
| `putting-greens`      | 3D putting game (Solid + Three.js) on the real greens of the 2026 majors — Augusta National, Aronimink, Shinnecock Hills and Royal Birkdale — with green shapes, bunkers, fairways, water and trees from OpenStreetMap (`node scripts/putting-greens/fetch-greens.mjs` refreshes `greens.json`), real slopes from 1 m LiDAR, USGS 3DEP for the US courses and the Environment Agency for Birkdale (`node scripts/putting-greens/fetch-lidar.mjs <course>` writes `lidar/<course>.json`; generated contours are the fallback), stimp-tuned roll, each hole starting 10–20 m off the green for a pitch with random backspin, then putting out (par 3 a hole), chips from off the green (higher out of bunkers), a minimap of the green with the back at the top, 18-hole rounds with a shared leaderboard (`LAB_DB`) and free play (`node --experimental-strip-types src/components/putting-greens/green.check.ts` checks placement and physics) |
| `shelf-planner`       | 3D shelf planner for pantries, larders and walk-in cupboards (Solid + Three.js): aligned levels, per-wall shelf sizes (SM to XL), editable room, returns and depths, live cut list, batten and shelf-bracket estimates, hover a figure to see it in the model, saved plans in the browser with share links (the plan lives in the URL hash), A4 PDF export (`node --experimental-strip-types src/components/shelf-planner/fixings.check.ts` and `share.check.ts` check the fixings maths and share links) |
| `spotify-favourites`  | Browse most-explored Spotify artists & albums (ZUI)     |
| `time`                | A quiz for learning to read the 24-hour clock           |
| `wiki-trail`          | Follow Wikipedia links downward — old articles freeze into cards, the trail is the page |
| `word-art`            | 90s WordArt rebuilt in CSS (Solid) — any Google Font, gradients, 3D, curves, multi-line text, copyable CSS, CodePen, PNG export, saved styles, shareable full-window view (`/word-art/view#…`) |
| `zui-components`      | A reference page showcasing ZUI components              |

## Project structure

```text
src/
  components/            Per-item React/Solid/Astro components
  components/Reactions.astro  Hearts and views in the lab bar
  data/lab.ts            Lab item types + discovery helper (no manual registry)
  layouts/Layout.astro   Shell — ZUI CSS, Phosphor icons, lab bar + footer
  pages/
    index.astro          Homepage — globs pages and reads their frontmatter
    stats.astro          Hearts and views for every lab item
    sitemap.xml.ts       Sitemap of the homepage and every lab item
    api/reactions.ts     Hearts and views API (zander.wtf's reactions D1 database)
    api/putting-scores.ts  Putting Greens leaderboard API (the lab's own LAB_DB)
    <slug>/index.astro   One directory per lab item, named by its slug
migrations/              Schema for LAB_DB, the lab's own D1 database
scripts/                 One-off data scripts, run by hand
```

## Adding a lab item

1. Create `src/pages/<slug>/index.astro` (or `index.md`), plus any supporting
   files — components, assets, etc.
2. Declare the item's metadata in that page's frontmatter.

No central registry to edit — the homepage globs `src/pages/<slug>/index.{astro,md}`,
derives the slug from the directory name, and reads each page's frontmatter.
URL is `/<slug>`. List is sorted newest-first by `date`.

### Frontmatter metadata

In an `.astro` page, expose metadata as module-level `export const`:

```astro
---
import Layout from '../../layouts/Layout.astro'

export const title = 'My experiment'
export const description = 'What it does.'
export const date = '2026-05-19'
export const status = 'live'
export const tags = ['demo']
---
```

In an `.md` page, put the same keys in the YAML frontmatter block.

| Field         | Required | Notes                                           |
| :------------ | :------- | :---------------------------------------------- |
| `title`       | no\*     | Display name — falls back to the slug           |
| `description` | no       | One-line summary                                |
| `date`        | no\*     | ISO `YYYY-MM-DD` — drives sort order            |
| `status`      | no       | `live` \| `wip` \| `archived` — defaults `live` |
| `tags`        | no       | Free-form string tags                           |

\* Optional but recommended — without `title`/`date` the listing degrades.

## Design conventions

- **UI library is ZUI** (`@mrmartineau/zui`). CSS is imported once in
  `Layout.astro`. Always use ZUI design tokens — never hard-code colours,
  spacing, radii, shadows or font sizes.
- **Icons are Phosphor** — `<i class="ph ph-icon-name"></i>`. The web font is
  loaded in `Layout.astro`.
- Each lab item page may have a completely bespoke design. `Layout.astro` is
  intentionally minimal. On lab item pages it adds a small top bar
  (`lab.zander.wtf / <slug>` with a dropdown to switch items) and a footer. The homepage gets the footer too.
  Full-screen pages pass `bare` to skip both.
- Pass `description` and `image` to `Layout` for meta and social tags. Extra
  head tags, such as JSON-LD, use `slot="head"`.
- Both React and Solid integrations are installed. They both compile JSX, so
  `astro.config.mjs` scopes them: Solid only handles `**/word-art/**`, `**/playground/**`, `**/shelf-planner/**`, `**/putting-greens/**` and ZUI's Solid build (`**/@mrmartineau/zui/dist/solid/**`), React
  handles everything else. Add new Solid paths to both filters. Solid files
  also start with `/** @jsxImportSource solid-js */` (tsconfig defaults to React).

## Commands

Requires Node `>=22.12.0`. Run from the project root:

| Command        | Action                               |
| :------------- | :----------------------------------- |
| `pnpm install` | Install dependencies                 |
| `pnpm dev`     | Start the local dev server           |
| `pnpm build`   | Build the static site to `./dist/`   |
| `pnpm preview` | Preview the production build locally |

Run `pnpm build` after changes to confirm the site compiles.

## Deploys

GitHub Actions (`.github/workflows/deploy.yml`) deploys to Cloudflare Workers:

- Push to `main` → production deploy.
- Pull request → preview version at `pr-<number>-lab-zander-wtf.<subdomain>.workers.dev`,
  linked in a PR comment.

Needs repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

See [AGENTS.md](./AGENTS.md) for full guidance on working in this repo.
