// Front-end delivery (spec/07): what the editor and the page shell load from plugins. Blocks reach the appstore
// autoloader with their haxProperties and an absolute URL under the site; apps pointing at their own routes are
// rewritten to the site API with the site token; Merlin module programs and admin elements get asset URLs; the
// element registry keeps a disabled plugin's elements so placed blocks keep rendering. Run by npm test.
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryBackend } from "../harness/memory-backend.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} front end: ${what}`); if (!cond) failed++; };

const backend = new MemoryBackend();
await backend.load([join(root, "conformance", "reference", "example")], { enabled: ["example"], settings: { example: { greeting: "hi" } } });
const base = "https://haxcms.example.edu/sites/demo/";
const fe = backend.frontEnd(base, { siteToken: "tok" });
const asset = (file) => `${base}x/api/v1/plugins/example/assets/${file}`;

ok(fe.autoloader["awesome-explosion"] && fe.autoloader["awesome-explosion"].import === asset("awesome-explosion.js"), "a block is in the autoloader at an absolute URL under the site");
ok(fe.autoloader["awesome-explosion"].haxProperties && typeof fe.autoloader["awesome-explosion"].haxProperties === "object", "with its haxProperties");
ok(!fe.autoloader["awesome-counter"], "an injected element is not an insertable block");
ok(fe.registry["awesome-explosion"] === asset("awesome-explosion.js") && fe.registry["awesome-counter"] === asset("awesome-counter.js"), "the registry lists every element of the plugin");
const app = fe.apps.find((a) => a.details && a.details.title === "Awesome explosions");
ok(app && app.connection.protocol === "https" && app.connection.url === "haxcms.example.edu/sites/demo/x/api/v1/plugins/example/appstore", "an app on its own routes points at this site's API");
ok(app && app.connection.headers["X-HAXCMS-Site-Token"] === "tok", "and carries the site token");
// every shipped source that searches through its own plugin's route, written with or without a trailing part
const shipped = new MemoryBackend();
const sources = readdirSync(join(root, "optional-plugins")).filter((id) => existsSync(join(root, "optional-plugins", id, "registries", "appstore")));
await shipped.load(sources.map((id) => join(root, "optional-plugins", id)), { enabled: sources, settings: Object.fromEntries(sources.map((id) => [id, { apiKey: "k" }])) });
const shippedApps = shipped.frontEnd(base, { siteToken: "tok" }).apps;
ok(shippedApps.length === sources.length, "every shipped media source adds its app");
ok(shippedApps.every((a) => !a.connection.url.startsWith("/")), "and none keeps an address with no host");
const youtube = shippedApps.find((a) => a.details.title === "Youtube");
ok(youtube && youtube.connection.url === "haxcms.example.edu/sites/demo/x/api/v1/plugins/youtube" && youtube.connection.headers["X-HAXCMS-Site-Token"] === "tok", "an app whose address is its plugin's own route points at this site's API");
const program = fe.merlin.find((m) => m.program && m.program.kind === "module");
ok(program && program.plugin === "example" && program.program.module === asset("explode-program.js"), "a Merlin module program is served from the plugin's assets");
ok(fe.merlin.some((m) => !m.program && m.option && m.option.eventName === "hax-super-daemon-insert-tag"), "a plain Merlin option comes as declared");

await backend.disable("example");
const off = backend.frontEnd(base);
ok(Object.keys(off.autoloader).length === 0 && off.apps.length === 0 && off.merlin.length === 0, "a disabled plugin adds no blocks, apps or Merlin options");
ok(off.registry["awesome-explosion"] === asset("awesome-explosion.js"), "but its elements stay in the registry, so placed blocks keep rendering");
const sys = new MemoryBackend({ site: null });
await sys.load([join(root, "conformance", "reference", "example")], { enabled: ["example"], settings: { example: { greeting: "hi" } } });
const sfe = sys.frontEnd("https://haxcms.example.edu/");
ok(sfe.merlin.find((m) => m.program && m.program.kind === "module").program.module === "https://haxcms.example.edu/system/api/v1/plugins/example/assets/explode-program.js", "the system engine serves plugin files under system/api");
let threw = false;
try { backend.frontEnd("javascript:alert(1)"); } catch { threw = true; }
ok(threw, "a base URL that is not http(s) is refused");

if (failed) { console.log(`FAIL front end: ${failed} check(s) failed`); process.exit(1); }
