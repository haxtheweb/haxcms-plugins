# AGENTS.md (events)

## Purpose
Events and venues as entities in a public site store, the `event-schedule` block, iCalendar files, and schema.org Event data. Node and PHP behave the same (parity run) and write identical bytes.

## Layout
- `src/nodejs/index.js`, `src/php/Plugin.php`: the same logic twice. Change both together.
- `frontend/dist/event-schedule.js`: the block (Lit, DDD block frame). It reads `events.json` beside the site's pages and never calls a route, so a static copy works.
- `config/`: entities, stores, routes, settings, the screen. `registries/webmcp/`: two read-only tools.

## Rules
- `checked()` is the one place that says what an event or venue may be. It runs in the entity hooks, so every writer is held to it; routes add nothing of their own.
- Times are kept as UTC ISO date-times, all-day events as plain dates, both with the zone they are said in. Never store or compare a wall time.
- A calendar address, once written, stays with its group or category (`feeds` store). Never give it to another name, never leave it stale: empty it.
- Every change to an event raises `sequence`; calendar apps ignore a change without it.
- A link to a page goes out only when a visitor can open the page (`pageLinks`).
- Everything from an event is text: escape it in iCalendar, never render it as HTML.
- Use `ctx.now()`, never the runtime clock.

## Build, test, validate
`hax plugin validate`; `node harness/run-cases.mjs optional-plugins/events` (Node, PHP and parity); element tests in `test/` from a checkout where `@haxtheweb/*`, `lit` and `@open-wc/testing` resolve (the webcomponents monorepo).

## Diagnose
- The block says events could not be loaded: `events.json` is not there. Save an event or rebuild the site's managed files; in a static copy, publish again.
- A subscribed calendar is behind: open the `.ics` address in a browser. If it is right there, the calendar app has not asked again yet.
- "Apply your choice under Working on first": another event was chosen in the form but not loaded, so its values were not on screen.

## Upgrade notes
None yet. A change to the stored fields needs an upgrade step in both runtimes.
