// Validates conformance/reference/* with the plugin validator and enforces hook coverage in the comprehensive example.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const validator = join(root, "scripts/validate.mjs");
let failures = 0;
const check = (ok, label, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : " " + detail}`); };
const run = (dir) => spawnSync(process.execPath, [validator, "--json", dir], { encoding: "utf8" });

// 1. every example validates cleanly
const examples = ["conformance/reference", "core-plugins", "optional-plugins"].filter((g) => existsSync(join(root, g))).flatMap((g) => readdirSync(join(root, g)).map((n) => `${g}/${n}`));
for (const name of examples) {
  const r = run(join(root, name));
  const report = JSON.parse(r.stdout)[0];
  check(r.status === 0 && report.errors.length === 0, `${name} validates`, JSON.stringify(report.errors));
}

// 2. hook coverage in the comprehensive example
const hooks = JSON.parse(readFileSync(join(root, "schema/hook-contracts.json"), "utf8")).map((c) => c.name);
const ex = join(root, "conformance/reference/example");
const manifest = readFileSync(join(ex, "plugin.yaml"), "utf8");
const node = readFileSync(join(ex, "src/nodejs/index.js"), "utf8");
const php = readFileSync(join(ex, "src/php/Plugin.php"), "utf8");
for (const h of hooks) {
  check(manifest.includes(`name: ${h}\n`) || manifest.includes(`name: ${h}`), `hook ${h} in plugin.yaml`);
  check(node.includes(`"${h}"`), `hook ${h} in src/nodejs`);
  check(php.includes(`* Implements hook ${h}.\n`), `hook ${h} in src/php`);
}

// a WebMCP tool that is fine on the example's public ping, but for the change
const writeTool = (d, change) => {
  mkdirSync(join(d, "registries/webmcp"), { recursive: true });
  writeFileSync(join(d, "registries/webmcp/ping.json"), JSON.stringify({ name: "example_ping", title: "Ping", description: "Pings.", operation: "examplePing", tier: 0, annotations: { readOnlyHint: true, untrustedContentHint: false }, ...change }));
};

// the visitor fixture, but for the change (spec/05, Who is visiting)
const visitorOp = (d, change, declared = true) => {
  rmSync(d, { recursive: true });
  cpSync(join(root, "conformance/fixtures/fx-visitor"), d, { recursive: true });
  const m = parse(readFileSync(join(d, "plugin.yaml"), "utf8"));
  const api = parse(readFileSync(join(d, "config/openapi.yaml"), "utf8"));
  Object.assign(Object.values(Object.values(api.paths)[0])[0], change);
  // the folder is named for the example the copies start from
  writeFileSync(join(d, "plugin.yaml"), stringify({ ...m, capabilities: declared ? m.capabilities : [] }));
  writeFileSync(join(d, "config/openapi.yaml"), stringify(api));
};

// a record shipped in registries/records (spec/04, Shipped records)
const writeRecord = (d, type, text) => {
  mkdirSync(join(d, "registries/records", type), { recursive: true });
  writeFileSync(join(d, "registries/records", type, "one.yaml"), text);
};

// 3. the validator rejects broken copies of the example
const broken = [
  ["missing entry file", (d) => rmSync(join(d, "src/php/Plugin.php"))],
  ["tag outside tagPrefix", (d) => writeFileSync(join(d, "registries/elements/awesome-counter.yaml"), "tag: other-counter\npath: frontend/dist/awesome-counter.js\nrole: injected\n")],
  ["block element without haxProperties", (d) => writeFileSync(join(d, "registries/elements/awesome-explosion.yaml"), "tag: awesome-explosion\npath: frontend/dist/awesome-explosion.js\nrole: block\n")],
  ["id differs from folder", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace(/^id: example\b/m, "id: other"))],
  ["bad merlin declaration", (d) => writeFileSync(join(d, "registries/merlin/explode.yaml"), "option: { title: X, eventName: super-daemon-run-program, value: { name: X, machineName: x } }\n")],
  ["manifest-scope store with a file", (d) => writeFileSync(join(d, "config/datastores.yaml"), "stores:\n  - { id: tally, scope: manifest, file: tally.json }\n")],
  ["store scope outside the allowed set", (d) => writeFileSync(join(d, "config/datastores.yaml"), "stores:\n  - { id: tally, scope: everywhere, file: tally.json }\n")],
  ["entity pointing at an unknown store", (d) => writeFileSync(join(d, "config/entities.yaml"), "entities:\n  thing:\n    store: nope\n")],
  ["annotation outside the ext namespace", (d) => writeFileSync(join(d, "config/entities.yaml"), "entities:\n  awesomeFile: { extends: file }\nannotations:\n  item:\n    explosions: { type: integer }\n")],
  ["locale overlay with a non-string value", (d) => writeFileSync(join(d, "registries/locales/en.yaml"), "awesome.explode: { nested: true }\n")],
  ["spawns a process without declaring exec:run", (d) => { writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace(', "exec:run"', "").replace(/^exec: .*\n/m, "")); writeFileSync(join(d, "src/nodejs/extra.js"), "import { spawn } from 'node:child_process';\nspawn('ls');\n"); }],
  ["exec list without the capability", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace(', "exec:run"', ""))],
  ["missing category", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace(/^category: .*\n/m, ""))],
  ["missing README", (d) => rmSync(join(d, "README.md"))],
  ["YAML the PHP parser refuses: an unquoted comma inside { }", (d) => writeFileSync(join(d, "registries/locales/en.yaml"), 'awesome.explode: "Explode"\nawesome.note: { text: Sent from another site, or refused }\n')],
  ["duplicate YAML key", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8") + "\ntitle: Twice\n")],
  ["operation on a reserved sub-path", (d) => writeFileSync(join(d, "config/openapi.yaml"), readFileSync(join(d, "config/openapi.yaml"), "utf8").replace(/^  \/[a-z][^:\n]*:/m, "  /enable:"))],
  ["desktop target without a nodejs runtime", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace(/^runtimes: .*$/m, "runtimes: [php]").replace(/^  nodejs: .*\n/m, "") + "\ntargets: [server, desktop]\n")],
  ["missing AGENTS.md", (d) => rmSync(join(d, "AGENTS.md"))],
  ["no tests and no untested flag", (d) => rmSync(join(d, "tests"), { recursive: true })],
  ["only commented-out test stubs", (d) => { rmSync(join(d, "tests/cases/hooks.yaml")); }],
  ["test case for a hook the plugin does not use", (d) => writeFileSync(join(d, "tests/cases/extra.yaml"), "- { id: x, title: x, hook: user.after.nope, given: a, when: b, then: c }\n")],
  ["four author tags", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace("tags: [example, reference]", "tags: [a, b, c, d]"))],
  ["prompt naming an unknown skill", (d) => writeFileSync(join(d, "docs/prompts.yaml"), readFileSync(join(d, "docs/prompts.yaml"), "utf8").replace("skill: example-plugin-dev\n    prompt: |\n      I run", "skill: example-nope\n    prompt: |\n      I run"))],
  ["author sets a derived tag", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace("tags: [example, reference]", "tags: [example, needs-server]"))],
  ["skill name differs from its folder", (d) => writeFileSync(join(d, "skills/example-authoring/SKILL.md"), readFileSync(join(d, "skills/example-authoring/SKILL.md"), "utf8").replace("name: example-authoring", "name: other"))],
  ["site skill with a script file", (d) => writeFileSync(join(d, "skills/example-authoring/run.sh"), "echo hi\n")],
  ["users:full without privacy contracts", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace('"items:read",', '"items:read", "users:full",'))],
  ["schedule handler missing from an entry", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace("handler: tidy", "handler: sweep"))],
  ["detached hook where the caller waits", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace("  - name: rest.after.request\n", "  - name: rest.after.request\n    detached: true\n"))],
  ["trace on a hook other than transaction.after.end", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace("  - name: rest.after.request\n", "  - name: rest.after.request\n    trace: true\n"))],
  ["traceSetting without trace: true", (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace("  - name: rest.after.request\n", "  - name: rest.after.request\n    traceSetting: traces\n"))],
  ["alias pointing at an unknown hook", (d) => writeFileSync(join(d, "config/hooks.yaml"), readFileSync(join(d, "config/hooks.yaml"), "utf8").replace("{ hook: entity.before.update, entities: [awesomeFile] }", "{ hook: entity.before.nope }"))],
  ["defined hook outside the plugin namespace", (d) => writeFileSync(join(d, "config/hooks.yaml"), readFileSync(join(d, "config/hooks.yaml"), "utf8").replace("name: example.after.explode", "name: other.after.explode"))],
  ["dashboard contribution calling an unknown operation", (d) => writeFileSync(join(d, "registries/dashboard/explosions.yaml"), readFileSync(join(d, "registries/dashboard/explosions.yaml"), "utf8").replace("operation: exampleListExplosions", "operation: exampleNope"))],
  ["site-surface contribution in a dashboard placement", (d) => writeFileSync(join(d, "registries/dashboard/explosions-insights.yaml"), readFileSync(join(d, "registries/dashboard/explosions-insights.yaml"), "utf8").replace("placement: slot\nslot: insights.section\n", "placement: topbar\n"))],
  ["slot placement without a slot name", (d) => writeFileSync(join(d, "registries/dashboard/explosions-insights.yaml"), readFileSync(join(d, "registries/dashboard/explosions-insights.yaml"), "utf8").replace("slot: insights.section\n", ""))],
  ["site-surface contribution calling a system operation", (d) => writeFileSync(join(d, "config/openapi.yaml"), readFileSync(join(d, "config/openapi.yaml"), "utf8").replace("      operationId: exampleListExplosions\n", "      operationId: exampleListExplosions\n      x-hax-scope: system\n"))],
  ["CLI command calling an unknown operation", (d) => writeFileSync(join(d, "registries/cli/explosions.yaml"), readFileSync(join(d, "registries/cli/explosions.yaml"), "utf8").replace("operation: exampleListExplosions", "operation: exampleNope"))],
  ["Merlin api program calling an unknown operation", (d) => writeFileSync(join(d, "registries/merlin/list-explosions.yaml"), readFileSync(join(d, "registries/merlin/list-explosions.yaml"), "utf8").replace("operation: exampleListExplosions", "operation: exampleNope"))],
  ["WebMCP tool calling another plugin's operation", (d) => writeTool(d, { operation: "commentsList" })],
  ["WebMCP tool without the plugin's prefix", (d) => writeTool(d, { name: "ping" })],
  ["public WebMCP tool on an operation that needs a sign-in", (d) => writeTool(d, { operation: "exampleListExplosions" })],
  ["WebMCP edit on a read", (d) => writeTool(d, { tier: 2 })],
  ["CLI alias that shadows a core command", (d) => writeFileSync(join(d, "registries/cli/explosions.yaml"), readFileSync(join(d, "registries/cli/explosions.yaml"), "utf8").replace("command: explosions\n", "command: explosions\nalias: site\n"))],
  ["x-hax-visitor without its capability", (d) => visitorOp(d, {}, false)],
  ["x-hax-visitor with another value", (d) => visitorOp(d, { "x-hax-visitor": "maybe" })],
  ["x-hax-visitor on an operation for editors", (d) => visitorOp(d, { security: [{ bearerAuth: [] }] })],
  ["x-hax-visitor on a system operation", (d) => visitorOp(d, { "x-hax-scope": "system" })],
  ["admin screen naming an unknown operation", (d) => writeFileSync(join(d, "config/admin.yaml"), readFileSync(join(d, "config/admin.yaml"), "utf8") + "screen:\n  operation: exampleNope\n")],
  ["admin screen on a POST operation", (d) => writeFileSync(join(d, "config/admin.yaml"), readFileSync(join(d, "config/admin.yaml"), "utf8") + "screen:\n  operation: exampleExplode\n")],
  ["admin screen on a site-scope operation", (d) => writeFileSync(join(d, "config/admin.yaml"), readFileSync(join(d, "config/admin.yaml"), "utf8") + "screen:\n  operation: exampleListExplosions\n")],
  ["admin screen naming both an operation and an element", (d) => writeFileSync(join(d, "config/admin.yaml"), readFileSync(join(d, "config/admin.yaml"), "utf8") + "screen:\n  operation: examplePing\n  element: awesome-counter\n")],
  ["admin screen element that is not registered", (d) => writeFileSync(join(d, "config/admin.yaml"), readFileSync(join(d, "config/admin.yaml"), "utf8") + "screen:\n  element: awesome-nope\n")],
  ["admin screen element that is not an admin element", (d) => writeFileSync(join(d, "config/admin.yaml"), readFileSync(join(d, "config/admin.yaml"), "utf8") + "screen:\n  element: awesome-counter\n")],
  ["contribution opening a screen the plugin does not have", (d) => writeFileSync(join(d, "registries/dashboard/open.yaml"), "id: open\nplacement: userMenu\nicon: icons:build\nlabel: Open\naction: { kind: screen }\n")],
  ["shipped record without a uuid", (d) => writeRecord(d, "awesomeFile", "title: X\n")],
  ["shipped record of an entity that is not shippable", (d) => writeRecord(d, "awesomeFile", "uuid: 11111111-1111-4111-8111-111111111111\ntitle: X\n")],
  ["shippable entity without a store", (d) => writeFileSync(join(d, "config/entities.yaml"), "entities:\n  awesomeFile: { extends: file, shippable: true }\n")],
  ["unknown key in admin.yaml", (d) => writeFileSync(join(d, "config/admin.yaml"), readFileSync(join(d, "config/admin.yaml"), "utf8") + "html: <div></div>\n")],
  ["bad theme entry", (d) => writeFileSync(join(d, "registries/themes/awesome-explosions-theme.json"), "{\"element\":\"awesome-explosions-theme\"}\n")],
];
for (const [label, mutate] of broken) {
  const tmp = mkdtempSync(join(tmpdir(), "plugin-"));
  const dir = join(tmp, "example");
  cpSync(ex, dir, { recursive: true });
  mutate(dir);
  const r = run(dir);
  check(r.status === 1, `validator rejects: ${label}`, r.stdout.slice(0, 200));
  rmSync(tmp, { recursive: true, force: true });
}
// 4. --strict fails on warnings (the author's to fix) and never on notes (what a derived tag already discloses, or
// what could not be checked here): a plugin that uses a feature as the spec designed it passes
const strictCases = [
  ["a single runtime is a note (derived tag single-runtime)", false, (d) => { writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace(/^runtimes: .*$/m, "runtimes: [nodejs]").replace(/^  php: .*\n/m, "")); rmSync(join(d, "src/php"), { recursive: true }); rmSync(join(d, "tests/php"), { recursive: true, force: true }); }],
  ["an unknown category is a warning", true, (d) => writeFileSync(join(d, "plugin.yaml"), readFileSync(join(d, "plugin.yaml"), "utf8").replace(/^category: \S+/m, "category: integrations"))],
];
for (const [label, failsStrict, mutate] of strictCases) {
  const tmp = mkdtempSync(join(tmpdir(), "plugin-"));
  const dir = join(tmp, "example");
  cpSync(ex, dir, { recursive: true });
  mutate(dir);
  const r = spawnSync(process.execPath, [validator, "--json", "--strict", dir], { encoding: "utf8" });
  const report = JSON.parse(r.stdout)[0];
  check(report.errors.length === 0 && r.status === (failsStrict ? 1 : 0) && (failsStrict ? report.warnings.length > 0 : report.warnings.length === 0 && report.notes.length > 0), `--strict: ${label}`, JSON.stringify({ status: r.status, errors: report.errors, warnings: report.warnings, notes: report.notes }).slice(0, 400));
  rmSync(tmp, { recursive: true, force: true });
}
if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
