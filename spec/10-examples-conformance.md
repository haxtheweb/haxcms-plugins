# Examples and conformance

Part of the HAXcms plugin specification (decision source: https://github.com/haxtheweb/issues/issues/3176).

## Examples repository and conformance

Repository `haxtheweb/haxcms-plugins` (created; work starts there): the spec, JSON Schema for `plugin.yaml`, hook reference, the language-neutral conformance suite, the example plugins, and a mirror script (called by the ubiquity process) that copies the primary example and spec files into both backends. The example repo must be standalone and carry the spec, yet also be pulled into each backend. Today the shared boilerplate can drift between backends; unifying it with this mirroring is a goal, and how it is pulled in (submodule, ubiquity copy, or package) remains open. A backend counts as plugin-supporting only when the entire suite passes in Node's test runner and PHPUnit, and every example plugin's executable cases pass through that backend's adapter (spec/13 section 9; the in-memory reference harness in `harness/` runs them today). Spec conformance cases carry the same kind of `run` block, over small fixture plugins in `conformance/fixtures/`; `node conformance/run.mjs` reports how many are executable and how many are still prose. Each one was checked by breaking the matching rule in the harness and watching it fail. Rule: any new hook or extension point is added to the spec and demonstrated in the comprehensive example with a test in the same change; CI fails if coverage is missing.

**Where core plugins live.** Core plugins go in each backend's core plugins directory, mirrored between the Node and PHP backends (one folder per plugin with `src/nodejs` and `src/php`). Work happens on Node first, where the CLI can validate and test, then PHP repeats the same plugin and passes the same cases. Underneath sits the **HAX backend platform contract**: what every backend implements to load and work with plugins and sites (core config, the templates that stamp standardized files across platforms, the plugin loader, hooks, stores and routes). It is about the backend only and is kept separate from how front-end assets (web components, themes) are produced, which already have their own tooling. It is spec/13.

Example set to start:
1. **Comprehensive `example`**: implements every hook (log or comment where trivial), every extension point, and the novelty case: a `.awesome` file type (`awesomeFile` extending `file`), an `awesome-explosion` element, an `awesome-explosions` theme built on the theme base, plus an even more awesome child theme that extends it (tests theme-to-theme dependency and fallback) and an `awesome` skeleton that fills a page with explosions, a message overlay, a form extension, an annotation, a settings schema with a secret, a veto and a warning, assets, a public operation, a restricted asset, and a same-named override fixture. Disabled by default.
2. **Minimal declarative pack**: the smallest valid plugin.
3. **Data-store plugin**: the writable store kinds, an upgrade step, `personalData`.

Those three are `examples/` in this repository. Everything else that proves a rule is a conformance fixture (`conformance/fixtures/fx-*`): the provider-contract pair is `fx-definer` and `fx-dependent`, routes and credentials `fx-routes`, and so on. Real plugins, announcements first, are added one at a time on top of this base with their own tests; none is part of it.

## Shape checks against other plugins (informative; not built)

- **Views** (core, optional first, later required): entity `view` (site scope, with write routes), a separate read-only system entity for built-in views (two entities), contracts `views.source` and `views.display`, a `x-hax-public: true` results operation with its own anonymous filtering, `rebuild.after` writing snapshots and feeds to `managedFiles`, an upgrade step from `site.json`, `legacy` aliases for `/x/api/v1/views`.
- **Comments:** `comment` entity in `siteData`, `personalData: true`, signed-in HAXcms users only until local login lands, `optional` read access by setting, injected thread element, moderation panel, cascade delete through entity hooks, read-only snapshot at rebuild for static sites, `suggests` views.
- **Custom importer:** provider contract `import.platform` with `inputMode: url|upload` and `surfaces: [admin, cli, mcp]`; cannot override a core importer; guarded fetch, secret settings, declared egress; progress reserved.
- **PSU pack** (HAXiam contrib, locked): themes, skeletons, `polaris-` elements, locale overlay, restricted assets, built in the owner's own repo with `hax plugin build`; legacy registry paths reserved so existing sites keep working.

## Implement now versus reserve

**Implement now:** manifest schema and reserved keys; five tiers, rescan, status and lock config; dependencies with ranges and `suggests`; unified contract with scoping, `x-hax-public: true`, `optional` auth, `x-hax-rate-limit`; the full hook list with before/after pairs; entity `extends` and annotations; the five store kinds, storage helper and upgrade steps; `schedules` run from the CLI; `legacy` settings, tags and routes; deployment targets and the plugin registry (spec/14, spec/03); registry merging for themes, skeletons, elements, locales and forms; assets (route, caching, publish copy, redistribution); declared and shown capabilities and privacy; dashboard plugin list; `hax plugin` commands and pillar report; conformance suite and examples; announcements.

**Reserve only (keys and docs, no behavior):** a scheduler that runs by itself (jobs run when `hax plugin schedule run` is called); importer progress; signing and integrity verification; mail transport; the search, consent and spam contracts (the contract mechanism and the import, log, privacy and insights contracts ship; these follow).

## Browser first: the zero-risk landing

Before logging, the plumbing lands on its own, proved by one plugin that can only run in the browser (https://github.com/haxtheweb/issues/issues/3172). Both backends gain the loader, the registry file, targets, settings, `ctx.package.read` and hook dispatch, plus the four notification hooks below. No backend ships a plugin, so on every server nothing is discovered, nothing loads and every hook fires into an empty list. haxcms-browser ships `browser-notifications` (`targets: [browser]`), locks it on in its own deployment config, and gives it its settings at boot. If it works there, the logging landing below only adds what logging needs.

| Area | In the browser-first landing |
|---|---|
| Loader | discover system core (`src/plugins/`, `system/plugins/`, empty) and system contrib (`<HAXCMS_ROOT>/_plugins/`); read and check `plugin.yaml` (required keys, unknown keys, `specVersion`, `runtimes`, `targets`, hook names); apply the registry (`enabled`, `locked`, `blocked`); order by tier then id |
| Status | `available`, `active`, `inactive` (target ruled out, or a manifest key this landing does not load yet), `refused` (invalid, blocked, wrong runtime), `failed` (entry would not load); `limited` lists hooks this backend does not fire yet |
| Code | the entry of an active plugin, loaded on first use; an embedding runtime may hand the module over already loaded (spec/13 section 3) |
| `ctx` | `subject`, `haxcms` (`version`, `runtime`, `target`), `plugin`, `settings` (`config/settings.defaults.json` under `_config/plugins/config/<id>.json`), `package.read` (text of a file under `data/`), `log`, `warn`, `now()`, `user`, `pluginEnabled` |
| Routes | `GET /system/api/v1/plugins` (read only) |
| Not yet | enable and disable routes, settings saves, stores, operations, contracts, schedules, entities, registries, assets, the site tier, and every other hook |

Hooks core fires in the browser-first landing (subscriptions run by `priority`, then the loading cascade; a hook that throws or runs past its timeout is logged and the subject goes on unchanged):

| Hooks | When |
|---|---|
| `notifications.before.read`, `notifications.after.read` | the bell's list is gathered (`GET notifications`) |
| `announcements.before.read`, `announcements.after.read` | What's New and the tip pool are read (`GET notifications/whats-new`, `GET notifications/tips`, the welcome and Tip of the day) |

Core checks everything an `after.read` hook returns again, exactly as it checks its own layers, so a plugin can add an item or an entry but cannot get one past those checks.

## First landing: logging first

The first backend landing (after 26.12.0 and the ubiquity sync step, https://github.com/haxtheweb/issues/issues/3450) carries the platform and one optional plugin, `log`. The backend moves in small steps while the front end is still changing a lot, so a backend-facing plugin goes first, and front-end plugins (announcements and the rest) wait for the UI to settle. The whole hook vocabulary stays defined (`schema/hook-contracts.json`); a backend fires the hooks below in the first landing and the rest from later landings.

| Area | In the first landing |
|---|---|
| Loader | discover, validate, registry file, rescan, status, dependencies, cascade order (spec/03, spec/13 section 2) |
| Tiers | system core and system contrib; site-tier plugins and per-site enablement come later |
| Routes | `GET /system/api/v1/plugins`, `POST .../plugins/<id>/enable` and `.../disable`, settings read and save, and plugins' system-scope operations with their declared security |
| Storage and settings | `system` and `package` stores; settings (CMI) and secrets at system scope |
| Contracts | the contract mechanism and `log.sink`; core writes to the log (spec/13 section 7a) |
| Schedules | run when `hax plugin schedule run` is called; no scheduler of its own yet |
| Admin | the workbench Plugins area: plugin list, Configure, the plugin's page with its settings form and screen (spec/07 7.1a) |
| Not yet | site tier, entity and page hooks, render pipeline, front-end assets, registries other than the plugin list, dashboard contributions, Merlin, CLI commands from plugins, `ctx.fetch` egress, `ctx.exec` |

Hooks core fires in the first landing:

| Hooks | When |
|---|---|
| `plugin.before.requirements`, `plugin.after.requirements` | status is worked out (boot, rescan, settings save) |
| `plugin.before.install`, `plugin.after.install` | first enable in the system scope |
| `plugin.before.enable`, `plugin.after.enable`, `plugin.before.disable`, `plugin.after.disable` | the Plugins area or `hax plugin enable` / `disable` |
| `plugin.before.upgrade`, `plugin.after.upgrade` | a plugin's version changed since it was last enabled |
| `config.before.read`, `config.after.read`, `config.before.save`, `config.after.save` | plugin settings are read or saved |
| `register.before.routes`, `register.after.routes`, `register.before.contracts`, `register.after.contracts` | loader step 8 |
| `rest.before.request`, `rest.after.request` | a call to a plugin operation |
| `schedule.before.run`, `schedule.after.run` | a schedule run |

A plugin that subscribes to a hook this backend does not fire yet still loads, and the registry reports it as `limited` with `hook <name> is not fired by this backend yet`, so nobody mistakes silence for a working hook. `log` subscribes to none: it implements `log.sink` and serves four operations.

The scheduler needs a single-runner design in every runtime: Node can use an in-process timer with a lock to prevent duplicate runs across replicas, PHP needs a cron-called endpoint or a request-driven fallback; jobs are idempotent, time-bounded and logged.
