// Front-end delivery (spec/07): what the editor and the page shell load from plugins. Blocks reach the appstore
// autoloader with their haxProperties and an absolute URL under the site; apps pointing at their own routes are
// rewritten to the site API with the site token; Merlin module programs and admin elements get asset URLs; the
// element registry keeps a disabled plugin's elements so placed blocks keep rendering. Run by npm test.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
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
const registryUrl = `${base}x/api/v1/plugins/elements.json`;
ok(fe.registry["awesome-explosion"] === "./example/assets/awesome-explosion.js" && fe.registry["awesome-counter"] === "./example/assets/awesome-counter.js", "the registry lists every element of the plugin, relative to itself");
ok(new URL(fe.registry["awesome-explosion"], registryUrl).href === asset("awesome-explosion.js"), "which from the registry's address is the plugin's asset");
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
ok(off.registry["awesome-explosion"] === "./example/assets/awesome-explosion.js", "but its elements stay in the registry, so placed blocks keep rendering");
const sys = new MemoryBackend({ site: null });
await sys.load([join(root, "conformance", "reference", "example")], { enabled: ["example"], settings: { example: { greeting: "hi" } } });
const sfe = sys.frontEnd("https://haxcms.example.edu/");
ok(sfe.merlin.find((m) => m.program && m.program.kind === "module").program.module === "https://haxcms.example.edu/system/api/v1/plugins/example/assets/explode-program.js", "the system engine serves plugin files under system/api");
let threw = false;
try { backend.frontEnd("javascript:alert(1)"); } catch { threw = true; }
ok(threw, "a base URL that is not http(s) is refused");

// WebMCP tools (spec/07 7.3): the fixture declares five that can be used and one for every rule that refuses a tool
const mcp = new MemoryBackend();
await mcp.load([join(root, "conformance/fixtures/fx-webmcp")], { enabled: ["fx-webmcp"] });
const tools = mcp.frontEnd(base).webmcp;
ok(JSON.stringify(tools.map((t) => t.name)) === JSON.stringify(["fx_webmcp_notes", "fx_webmcp_note", "fx_webmcp_mine", "fx_webmcp_edit", "fx_webmcp_delete"]), `only tools within the rules are listed (${tools.map((t) => t.name).join(", ")})`);
const edit = tools.find((t) => t.name === "fx_webmcp_edit");
ok(edit.method === "PUT" && edit.url === "x/api/v1/plugins/fx-webmcp/notes/{id}" && edit.tier === 2 && edit.destructive === false, "a tool names the operation's method and its address under the site");
ok(JSON.stringify(edit.inputs) === '{"path":["id"],"query":[],"body":["text","pinned"]}' && JSON.stringify(edit.inputSchema) === '{"type":"object","properties":{"id":{"type":"string"},"text":{"type":"string"},"pinned":{"type":"boolean"}},"required":["id","text"]}', "its inputs come from the operation's parameters and body");
ok(tools[0].inputSchema.properties.limit.description === "How many" && !("required" in tools[0].inputSchema), "with the parameter's description");
ok(tools.find((t) => t.name === "fx_webmcp_delete").destructive === true, "a delete is destructive");
// every backend is held to this file (haxcms-php PluginFrontEndTest)
ok(JSON.stringify(tools) === JSON.stringify(JSON.parse(readFileSync(join(root, "conformance/fixtures/fx-webmcp/tools.expected.json"), "utf8"))), "and they are exactly the expected list");
await mcp.disable("fx-webmcp");
ok(mcp.frontEnd(base).webmcp.length === 0, "a disabled plugin adds no tools");
ok(sfe.webmcp.length === 0, "the system engine lists none: a tool works on the site in the tab");
const contrib = new MemoryBackend();
const withTools = ["comments", "glossary", "quick-poll"];
await contrib.load(withTools.map((id) => join(root, "optional-plugins", id)), { enabled: withTools });
ok(JSON.stringify(contrib.frontEnd(base).webmcp.map((t) => `${t.name}:${t.tier}`).sort()) === JSON.stringify(["comments_on_page:0", "glossary_terms:0", "quick_poll_clear_votes:2", "quick_poll_list:1"]), "the shipped plugins' tools are all within the rules");

// What blocks tell learner progress (spec/07 Element roles): the fixture's fx-* are usable, one x-* per rule is not
const tracking = new MemoryBackend();
const fx = join(root, "conformance/fixtures/fx-xapi");
await tracking.load([fx], { enabled: ["fx-xapi"] });
const vocabulary = tracking.frontEnd(base).xapi;
ok(JSON.stringify(vocabulary) === JSON.stringify(JSON.parse(readFileSync(join(fx, "xapi.expected.json"), "utf8"))), `the vocabulary is exactly the expected one (${Object.keys(vocabulary).join(", ")})`);
await tracking.disable("fx-xapi");
ok(Object.keys(tracking.frontEnd(base).xapi).length === 0, "a disabled plugin's blocks count toward nothing");
// a shipped block that also says it in its code (static xapiVocabulary, as core's do) says the same thing twice
const every = readdirSync(join(root, "optional-plugins")).filter((id) => existsSync(join(root, "optional-plugins", id, "registries", "elements")));
const all = new MemoryBackend();
await all.load(every.map((id) => join(root, "optional-plugins", id)), { enabled: every });
const declared = all.frontEnd(base);
ok(Object.keys(declared.autoloader).every((tag) => declared.xapi[tag]), "every shipped block says what it tracks, or that it tracks nothing");
const inCode = readFileSync(join(root, "optional-plugins/quick-poll/frontend/dist/quick-poll.js"), "utf8").match(/static get xapiVocabulary\(\) \{\s*return (\{[\s\S]*?\n {4}\});/);
ok(inCode && JSON.stringify(vm.runInNewContext(`(${inCode[1]})`)) === JSON.stringify(declared.xapi["quick-poll"]), "quick-poll's declaration is its element's own");

if (failed) { console.log(`FAIL front end: ${failed} check(s) failed`); process.exit(1); }
