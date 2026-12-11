// The host an egress entry { input: url } opens belongs to the one contract call that named it (spec/13 ctx.fetch):
// two calls running at once, each with its own address, each reach their own host, and neither opens the other's or
// closes its own when the other ends. Run by npm test.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryBackend } from "../harness/memory-backend.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} input host: ${what}`); if (!cond) failed++; };

const site = (title) => ({ id: "s", title, metadata: { site: { name: "s" } }, items: [{ id: "p1", title: "One", slug: "one", location: "pages/one/index.html", order: 0, indent: 0, parent: null }] });
const TITLES = { "slow.example.edu": "Slow Site", "fast.example.edu": "Fast Site" };

// answers each host with its own site, the slow host after the fast call has come and gone
class Backend extends MemoryBackend {
  async fetchOnce(p, url, init, host) {
    this.reached.push(host);
    if (host === "slow.example.edu") await new Promise((r) => setTimeout(r, 60));
    const body = url.endsWith("/site.json") ? JSON.stringify(site(TITLES[host])) : "<p>page</p>";
    return { status: 200, ok: true, url, headers: new Map(), text: async () => body, json: async () => JSON.parse(body) };
  }
}

const backend = new Backend();
backend.reached = [];
await backend.load([join(root, "optional-plugins", "importer-elmsln")]);
const convert = (host) => backend.callContract("import.platform", "convert", { url: `https://${host}/sites/a/` }, { only: "importer-elmsln" });
const title = (r) => (r[0] && r[0].result ? r[0].result.title : null);
const items = (r) => (r[0] && r[0].result && Array.isArray(r[0].result.items) ? r[0].result.items : []);

const [slow, fast] = await Promise.all([convert("slow.example.edu"), convert("fast.example.edu")]);
ok(title(fast) === "Fast Site", "the call that ends first read its own site");
ok(title(slow) === "Slow Site", "the call still running when the other ended read its own site");
ok(items(slow).length === 1 && items(slow)[0].content === "<p>page</p>", "and its pages, fetched after the other call ended");

// a call reaches only the host of its own address, also while another call has a different one open
const plugin = backend.plugins.find((x) => x.id === "importer-elmsln");
const ctxA = backend.makeCtx(plugin, { call: { inputHost: "a.example.edu" } });
backend.makeCtx(plugin, { call: { inputHost: "b.example.edu" } });
let refused = null;
try { await ctxA.fetch("https://b.example.edu/site.json"); } catch (e) { refused = e.message; }
ok(/not allowed/.test(String(refused)), `a call does not reach another call's host: ${refused}`);
let own = null;
try { own = await ctxA.fetch("https://a.example.edu/site.json"); } catch (e) { own = e.message; }
ok(own && own.status === 200, "and does reach its own");

// outside a contract call there is no input host
let outside = null;
try { await backend.makeCtx(plugin).fetch("https://a.example.edu/site.json"); } catch (e) { outside = e.message; }
ok(/not allowed/.test(String(outside)), `no call, no input host: ${outside}`);

if (failed) { console.error(`\n${failed} input host check(s) failed`); process.exit(1); }
console.log("\ninput host checks pass");
