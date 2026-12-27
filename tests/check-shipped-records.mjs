// Shipped records and admin screens a plugin draws itself, on the reference engine with the fixtures' Node and PHP code.
// Shipped records (spec/04): an active plugin's records are listed beside the site's own, read-only; a copy is the
// site's; turning the plugin off takes them away and still says whose they were. Screens (spec/07, A screen of its
// own): an element named in admin.yaml is listed as a screen, so the host loads it when it is opened. Run by npm test.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryBackend } from "../harness/memory-backend.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fx = (...ids) => ids.map((id) => join(root, "conformance/fixtures", id));
let failed = 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const BUILT_IN = "11111111-1111-4111-8111-111111111111";
const PACK = "22222222-2222-4222-8222-222222222222";
const SOFT = "55555555-5555-4555-8555-555555555555";
const COPY = "77777777-7777-4777-8777-777777777777";

const runtimes = ["nodejs", ...(spawnSync("php", ["-v"]).status === 0 ? ["php"] : [])];
for (const runtime of runtimes) {
  const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} shipped records [${runtime}]: ${what}`); if (!cond) failed++; };
  const b = new MemoryBackend({ runtime });
  await b.load(fx("fx-records", "fx-ships", "fx-ships-soft", "fx-ships-unrelated"));
  const call = async (operation, body = {}) => b.call(operation, { params: {}, query: {}, body, headers: {} }, { credentials: "both" });
  const titles = async () => (await call("fxRecordsList")).body.cards.map((c) => c.title).sort();

  const first = (await call("fxRecordsList")).body;
  ok(same(first.cards.map((c) => c.title).sort(), ["Built in", "From a pack", "When cards are on"]), "the definer's own, a dependent's and a suggesting plugin's records are listed");
  ok(first.cards.find((c) => c.uuid === PACK).shipped.plugin === "fx-ships", "each says which plugin ships it");
  ok(first.other.length === 0, "an entity that is not shippable takes none");
  const warned = b.log.filter((l) => l.level === "warn" && l.plugin === "fx-ships").map((l) => l.message);
  ok(["b-no-title.yaml: missing title", "c-no-uuid.yaml: not a record with a uuid", `${BUILT_IN}: already shipped by fx-records`].every((t) => warned.some((w) => w.includes(t))), "a record left out is in the log with why");

  const save = await call("fxRecordsSave", { uuid: PACK, title: "Changed" });
  ok(save.status === 409 && save.body.error.includes("make a copy"), "saving over a shipped record is refused");
  ok((await call("fxRecordsDelete", { uuid: PACK })).status === 409, "so is deleting one");
  ok((await titles()).includes("From a pack"), "and it is unchanged");

  const copied = await call("fxRecordsCopy", { uuid: PACK, as: COPY });
  ok(copied.status === 200 && b.records.fxCard[COPY] && b.records.fxCard[COPY].shipped === undefined, "a copy is stored as the site's own");
  ok((await call("fxRecordsSave", { uuid: COPY, title: "Mine" })).status === 200, "and can be changed");
  ok(same(Object.keys(b.records.fxCard), [COPY]), "shipped records are never stored");

  await b.disable("fx-ships");
  ok(same(await titles(), ["Built in", "Mine", "When cards are on"]), "turned off, its records go and the copy stays");
  ok(same((await call("fxRecordsWho", { uuid: PACK })).body.by, { plugin: "fx-ships", title: "fx-ships (conformance fixture)", status: "disabled" }), "the plugin to turn back on can still be named");
  ok((await call("fxRecordsWho", { uuid: "99999999-9999-4999-8999-999999999999" })).body.by === null, "an unknown record belongs to nobody");
  await b.enable("fx-ships");
  ok((await titles()).includes("From a pack"), "turned on again, they are back under the same uuid");

  b.records.fxCard[SOFT] = { uuid: SOFT, title: "The site's own" };
  ok((await titles()).includes("The site's own") && !(await titles()).includes("When cards are on"), "a stored record with the same uuid is used instead");
}

const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} admin screens: ${what}`); if (!cond) failed++; };
const s = new MemoryBackend();
await s.load(fx("fx-screen"), { enabled: ["fx-screen"] });
ok(same(s.registry()[0].admin, { panel: { title: "Builder", group: "Conformance" }, screen: { element: "fx-screen-builder" } }), "the registry names the element that is the screen");
const admin = s.frontEnd("https://haxcms.example.edu/sites/demo/").admin;
ok(admin.find((e) => e.tag === "fx-screen-builder").screen === true && admin.find((e) => e.tag === "fx-screen-helper").screen === undefined, "only that admin element is marked as a screen");
await s.disable("fx-screen");
ok(s.frontEnd("https://haxcms.example.edu/sites/demo/").admin.length === 0, "a disabled plugin lists none");
process.exit(failed ? 1 : 0);
