// Every plugin screen a test case draws must be a valid screen document (schema/admin-screen.schema.json), in every
// runtime the plugin ships: the workbench draws whatever the backend plugin answers, so a malformed answer is a bug
// in the plugin, caught here rather than as a broken admin page. A plugin with a screen must have at least one case
// that calls it.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parse } from "yaml";
import { compileOwn } from "../scripts/manifest-schema.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const validScreen = compileOwn("admin-screen.schema.json");
let failed = 0;
let checked = 0;
const dirs = ["conformance/reference", "core-plugins", "optional-plugins"].filter((g) => existsSync(join(root, g))).flatMap((g) => readdirSync(join(root, g)).map((n) => join(root, g, n)));
for (const dir of dirs) {
  if (!existsSync(join(dir, "plugin.yaml"))) continue;
  const m = parse(readFileSync(join(dir, "plugin.yaml"), "utf8"));
  if (!m.admin || !existsSync(join(dir, m.admin))) continue;
  const admin = parse(readFileSync(join(dir, m.admin), "utf8")) || {};
  if (!admin.screen) continue;
  // a screen the plugin draws itself has no document to check; its element is checked like any other front end
  if (admin.screen.element) continue;
  const op = admin.screen.operation;
  const run = spawnSync(process.execPath, [join(root, "harness/run-cases.mjs"), dir, "--json", "--outputs"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  let report;
  try { report = JSON.parse(run.stdout); } catch { console.log(`FAIL ${m.id}: case runner gave no JSON (${(run.stderr || "").trim().split("\n").pop()})`); failed++; continue; }
  const cases = [];
  for (const f of readdirSync(join(dir, "tests/cases")).filter((x) => /\.ya?ml$/.test(x))) cases.push(...(parse(readFileSync(join(dir, "tests/cases", f), "utf8")) || []));
  const steps = Object.fromEntries(cases.filter((c) => c.run).map((c) => [c.id, c.run.steps || []]));
  let seen = 0;
  for (const r of report.results || []) {
    if (r.runtime === "parity") continue;
    (r.out || []).forEach((out, i) => {
      const s = (steps[r.id] || [])[i];
      if (!s || !s.call || s.call.operation !== op || out.status !== 200) return;
      seen++;
      checked++;
      if (!validScreen(out.body)) {
        failed++;
        console.log(`FAIL ${m.id} ${r.id} [${r.runtime}] step ${i + 1}: ${validScreen.errors.map((e) => `${e.instancePath || "/"} ${e.message}`).join("; ")}`);
      }
    });
  }
  if (!seen) { failed++; console.log(`FAIL ${m.id}: no test case calls its screen operation ${op}`); }
}
console.log(failed ? `FAIL admin screens: ${failed} problem(s)` : `ok   admin screens: ${checked} screen(s) match schema/admin-screen.schema.json`);
process.exit(failed ? 1 : 0);
