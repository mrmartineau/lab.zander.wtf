# AGENTS.md

Guidance for AI agents working in this repo.

## What this is

`lab.zander.wtf` — a personal lab site hosting **experiments, little tools and
demos**. Built with [Astro](https://astro.build) (static output). The homepage
lists every lab item; each item is its own page with a bespoke design.

## Project structure

```
src/
  components/Reactions.astro  Hearts and views in the lab bar
  data/lab.ts            Lab item types + discovery helper (no manual registry)
  layouts/Layout.astro   Shell — ZUI CSS, Phosphor icons, lab bar + footer
  pages/
    index.astro          Homepage — globs pages and reads their frontmatter
    stats.astro          Hearts and views for every lab item
    sitemap.xml.ts       Sitemap of the homepage and every lab item
    api/reactions.ts     Hearts and views API (zander.wtf's reactions D1 database)
    <slug>/index.astro   One directory per lab item, named by its slug
```

## Adding a lab item

1. Create a directory `src/pages/<slug>/` with an `index.astro` (or `index.md`)
   inside, plus any supporting files — components, assets, etc.
2. Declare the item's metadata in that page's frontmatter (see below).

That's it — **no central registry to edit**. The homepage globs
`src/pages/<slug>/index.{astro,md}`, derives the slug from the directory name,
and reads each page's frontmatter. URL is `/<slug>`. List is sorted
newest-first by `date`.

### Frontmatter metadata

In an **`.astro`** page, expose metadata as module-level `export const` in the
frontmatter fence:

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

In an **`.md`** page, put the same keys in the YAML frontmatter block.

| Field         | Required | Notes                                          |
| ------------- | -------- | ---------------------------------------------- |
| `title`       | no\*     | Display name — falls back to the slug          |
| `description` | no       | One-line summary                               |
| `date`        | no\*     | ISO `YYYY-MM-DD` — drives sort order            |
| `status`      | no       | `live` \| `wip` \| `archived` — defaults `live` |
| `tags`        | no       | Free-form string tags                          |

\* Optional but recommended — without `title`/`date` the listing degrades
(slug used as title, item sorts last).

## Hearts and views

Every lab item gets a heart button and a view count in the lab bar
(`src/components/Reactions.astro`, rendered by `Layout.astro`), and `/stats` lists them all. `/stats` turns them on for itself with `<Layout reactions>`, and the footer links to it. Pages that skip the bar (`bare`)
get neither. The API is `src/pages/api/reactions.ts`, the only server-rendered
route. It writes to zander.wtf's D1 database (`REACTIONS_DB`,
`zander-wtf-reactions`), and stores every row under `/lab/<slug>` so the two
sites stay apart. **The schema lives in zander.wtf-astro**
(`migrations/reactions/`): never migrate it from here. For local dev, create
the tables once in the local database:

```sh
for f in ../zander.wtf-astro/migrations/reactions/*.sql; do pnpm exec wrangler d1 execute zander-wtf-reactions --local --file "$f"; done
```

Open any page with `#admin=<REACTIONS_ADMIN_TOKEN>` once so your own views stop
counting. The token is a Worker secret. Run `pnpm generate-types` after any
change to `wrangler.jsonc`.

## Lab database

`LAB_DB` (`lab-zander-wtf`) is a D1 database this repo owns, unlike
`REACTIONS_DB`. Its schema lives in `migrations/`. It holds the Putting Greens
leaderboard (`src/pages/api/putting-scores.ts`). For local dev:

```sh
pnpm exec wrangler d1 migrations apply lab-zander-wtf --local
```

Apply to production with `--remote` before deploying a change that needs it.

## Design conventions

- **UI library is ZUI** (`@mrmartineau/zui`). Astro components import from
  `@mrmartineau/zui/astro`; CSS comes from `@mrmartineau/zui/css` (imported once
  in `Layout.astro`). See the loaded `using-zui` skill for the full component
  and token reference.
- **Always use ZUI design tokens** — never hard-code colours, spacing, radii,
  shadows or font sizes. Tokens: `--color-*`, `--space-*`, `--step-*`,
  `--radius-*`, `--shadow-*`, `--ease*`, `--z-*`, `--border-style`.
- **Icons are Phosphor** — `<i class="ph ph-icon-name"></i>`. The web font is
  loaded in `Layout.astro`; never inline SVG.
- Each lab item page may have a **completely bespoke design**. `Layout.astro` is
  intentionally minimal so pages can opt in for the ZUI baseline or skip it.
  On lab item pages it adds a small top bar (`lab.zander.wtf / <slug>` with a
  dropdown to switch items) and a footer, so pages need no back link. The
  homepage gets the footer too.
  Full-screen pages pass `<Layout bare>` to skip both.
- **SEO**: pass `description` (and `image`, a 1200×630 PNG in `public/<slug>/`) to
  `Layout` for the meta, canonical, Open Graph and Twitter tags. Extra head tags,
  such as JSON-LD, go in `<script slot="head">`.
- Component classes use the `zui-` prefix; utility classes have no prefix.

## Commands

```sh
npm run dev      # local dev server
npm run build    # static build to dist/  — run this to verify changes
npm run preview  # preview the build
```

Always run `npm run build` after changes to confirm the site compiles.

## Notes

- The React and Solid integrations are installed. Both compile JSX, so
  `astro.config.mjs` scopes them: Solid only handles `**/word-art/**`, `**/playground/**`, `**/shelf-planner/**`, `**/putting-greens/**` and ZUI's Solid build (`**/@mrmartineau/zui/dist/solid/**`), React
  everything else — add new Solid paths to both filters. Solid files start with
  `/** @jsxImportSource solid-js */` because tsconfig defaults to React.
- **Keep `README.md` up to date.** Whenever a change affects project structure,
  the lab items list, commands, or conventions, update `README.md` in the same
  change so it never drifts from the actual state of the repo.
