// scripts/contract-copy.mjs (haxtheweb/issues#3450): the copy each backend
// carries is exactly what this package publishes, and --check catches any
// file that is missing, changed or added.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCopy, contractFiles } from "../scripts/contract-copy.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "contract-copy.mjs");
let failures = 0;
const ok = (cond, label) => {
  console.log(`${cond ? "ok  " : "FAIL"} contract-copy: ${label}`);
  if (!cond) failures++;
};

const files = contractFiles(root);
ok(files.includes("package.json") && files.includes("harness/memory-backend.mjs"), "the copy holds package.json and the reference engine");
ok(files.includes("schema/plugin-record.schema.json"), "the copy holds the schemas");
ok(!files.some((f) => f.startsWith("tests/") || f.startsWith("node_modules/") || f.startsWith(".github/")), "nothing the package does not publish");

const clean = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim() === "";
if (!clean) {
  console.log("skip contract-copy: making a copy needs a clean checkout (it refuses otherwise); commit, then run again");
} else {
  const tmp = mkdtempSync(join(tmpdir(), "contract-copy-"));
  const dest = join(tmp, "spec");
  try {
    execFileSync(process.execPath, [script, dest], { stdio: "pipe" });
    const manifest = JSON.parse(readFileSync(join(dest, "CONTRACT.json"), "utf8"));
    ok(manifest.commit === execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(), "CONTRACT.json names the commit copied");
    ok(Object.keys(manifest.files).length === files.filter((f) => existsSync(join(root, f))).length, "every published file is listed with its hash");
    let r = checkCopy(dest);
    ok(!r.missing.length && !r.changed.length && !r.extra.length, "a fresh copy checks clean");
    appendFileSync(join(dest, "harness", "memory-backend.mjs"), "\n// edited by hand\n");
    writeFileSync(join(dest, "harness", "extra.mjs"), "export {};\n");
    unlinkSync(join(dest, "package.json"));
    r = checkCopy(dest);
    ok(r.changed.includes("harness/memory-backend.mjs"), "a changed file is caught");
    ok(r.extra.includes("harness/extra.mjs"), "an added file is caught");
    ok(r.missing.includes("package.json"), "a missing file is caught");
    let failed = false;
    try {
      execFileSync(process.execPath, [script, "--check", dest], { stdio: "pipe" });
    } catch {
      failed = true;
    }
    ok(failed, "--check exits non-zero on drift");
    execFileSync(process.execPath, [script, dest], { stdio: "pipe" });
    r = checkCopy(dest);
    ok(!r.missing.length && !r.changed.length && !r.extra.length && !existsSync(join(dest, "harness", "extra.mjs")), "copying again replaces the folder whole");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
if (failures) process.exit(1);
