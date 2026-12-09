// The trace export for comparing engines (spec/06, Comparing engines in CI): a runner with --traces writes each
// transaction as a format 1 line with a labelled id, the same case recorded through the Node and PHP plugin runtimes
// matches, and scripts/trace-diff.mjs names the first event where two traces part.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "trace-export-"));
const failures = [];
const node = (...a) => spawnSync(process.execPath, a, { encoding: "utf8" });
const expect = (ok, what) => { if (!ok) failures.push(what); };

for (const rt of ["nodejs", "php"]) {
  const r = node(join(root, "conformance/run.mjs"), "--case", "hook-111", "--runtime", rt, "--traces", join(dir, `${rt}.ndjson`));
  expect(r.status === 0, `conformance --traces (${rt}) failed: ${r.stdout}${r.stderr}`);
}
const lines = readFileSync(join(dir, "nodejs.ndjson"), "utf8").split("\n").filter((l) => l);
expect(lines.length === 3, `hook-111 opens three transactions, got ${lines.length} trace lines`);
const first = JSON.parse(lines[0] || "{}");
expect(first.format === 1 && first.trace === "hook-111.1@reference-nodejs", `first line is format 1 with a labelled id: ${lines[0]}`);
expect(first.haxcms && first.haxcms.runtime === "nodejs" && first.caller && first.caller.name === "hax-cli" && first.actor === "agent", "the line carries haxcms, caller and actor");
expect(!/robot/.test(lines.join("\n")), "an actor that is not agent or human is never written");

const same = node(join(root, "scripts/trace-diff.mjs"), join(dir, "nodejs.ndjson"), join(dir, "php.ndjson"));
expect(same.status === 0 && /3\/3 match/.test(same.stdout), `the two runtimes match: ${same.stdout}`);

// the trace ends at response: what the trace subscriber does in transaction.after.end is not in it
expect(JSON.parse(lines[1]).events.at(-1).kind === "response", "the last event is the response");
// a write where the other engine wrote nothing: reported at that event, exit 1
const php = readFileSync(join(dir, "php.ndjson"), "utf8").split("\n").filter((l) => l).map((l) => JSON.parse(l));
const i = php[1].events.findIndex((e) => e.kind === "write");
expect(i >= 0, "the page save is on the trace");
php[1].events[i] = { ...php[1].events[i], kind: "delete" };
writeFileSync(join(dir, "changed.ndjson"), php.map((t) => JSON.stringify(t)).join("\n") + "\n");
const differ = node(join(root, "scripts/trace-diff.mjs"), join(dir, "nodejs.ndjson"), join(dir, "changed.ndjson"), "--summary", join(dir, "summary.md"));
expect(differ.status === 1 && differ.stdout.includes(`DIFF hook-111.2 at event ${i}`), `a changed event is found: ${differ.stdout}`);
expect(readFileSync(join(dir, "summary.md"), "utf8").includes("| `hook-111.2` | event " + i), "the step summary lists it");

if (failures.length) {
  for (const f of failures) console.log(`FAIL ${f}`);
  process.exit(1);
}
console.log("ok   trace export: labelled lines, runtimes match, a difference is found at its event");
