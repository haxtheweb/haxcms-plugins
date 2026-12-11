#!/usr/bin/env node
// Golden import snapshots: each sample in corpus/<name>/ is a real site from its own ecosystem (source.json says where
// from, at which commit, under which license; pack.py makes site.zip from a checkout). Every sample is imported by its
// importer in Node and in PHP through the reference harness, then checked three ways:
//   1. invariants any import must keep (below);
//   2. Node and PHP give the same result, exactly;
//   3. the result matches expected.json, the reviewed snapshot (file data shown as size and sha256).
// Usage: node corpus/run.mjs [sample ...] [--update] [--runtime nodejs|php|both]
//   --update rewrites expected.json from the Node result once the invariants and parity hold; review the diff.
// corpus/ is not in package.json `files`: the samples are test data, not part of what ships.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { MemoryBackend } from "../harness/memory-backend.mjs";
import { canon } from "../harness/expect.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const args = process.argv.slice(2);
const update = args.includes("--update");
const runtimeArg = args.includes("--runtime") ? args[args.indexOf("--runtime") + 1] : "both";
const named = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--runtime");
let runtimes = runtimeArg === "both" ? ["nodejs", "php"] : [runtimeArg];
if (runtimes.includes("php") && spawnSync("php", ["-v"]).status !== 0) {
  if (runtimeArg === "php") { console.error("php is not installed"); process.exit(1); }
  console.log("skip php (not installed): parity is not checked");
  runtimes = ["nodejs"];
}
const samples = readdirSync(here, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(here, d.name, "source.json"))).map((d) => d.name).sort();
for (const n of named) if (!samples.includes(n)) { console.error(`no sample ${n} (have: ${samples.join(", ")})`); process.exit(1); }

async function importSample(source, zip, runtime) {
  const backend = new MemoryBackend({ haxcmsVersion: "26.10.1", runtime });
  // the importer with the plugins it depends on (plugin.yaml dependencies), as an install would enable them
  const dir = join(root, "optional-plugins", source.importer);
  const deps = (readFileSync(join(dir, "plugin.yaml"), "utf8").match(/^dependencies:\s*\[([^\]]*)\]/m) || [, ""])[1].split(",").map((s) => s.trim()).filter(Boolean);
  await backend.load([dir, ...deps.map((d) => join(root, "optional-plugins", d))], { settings: {}, stores: {} });
  // the name a person's upload would have: some importers name the site after it
  const body = await backend.callContract("import.platform", "convert", { files: [{ name: source.upload || source.file || "site.zip", data: zip.toString("base64") }] }, { only: source.importer });
  const fetched = (backend.fetchCalls || []).length;
  return { body, fetched };
}

// file data stands in the snapshot as its size and hash: the snapshot shows that a file changed, not its bytes
const condense = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === "data" && typeof x === "string" ? { bytes: Buffer.from(x, "base64").length, sha256: createHash("sha256").update(Buffer.from(x, "base64")).digest("hex").slice(0, 16) } : x)));

// the content outside code (<pre> and <code>, which the importers write): where template syntax must not survive.
// Used on the importers' own output to find leftovers, never to make HTML safe.
const prose = (html) => String(html || "").split(/<pre\b|<code\b/).map((piece, i) => (i === 0 ? piece : piece.replace(/^[\s\S]*?<\/(?:pre|code)>/, ""))).join("");
const LEAKS = [
  [/\{\{[<%]/, "a Hugo shortcode ({{< or {{%)"],
  [/\{%-?\s*\w/, "a Liquid or Twig tag ({% ...)"],
  [/\{\{-?\s*(page|site|include|layout|content|config|theme)\b/, "a Liquid or Twig expression ({{ page... }})"],
  [/^\s*(import|export)\s+[\w{*]/m, "an MDX import or export line"],
  [/<[A-Z][A-Za-z0-9]*[\s/>]/, "a JSX or MDX component tag"],
];

function invariants(result) {
  const errs = [];
  if (!result || typeof result !== "object") return ["no result"];
  if (result.error) errs.push(`error: ${result.error}`);
  const items = result.items || [];
  if (!items.length) errs.push("no items");
  const ids = new Set(), slugs = new Set();
  for (const it of items) {
    if (ids.has(it.id)) errs.push(`duplicate id ${it.id}`);
    ids.add(it.id);
    if (slugs.has(it.slug)) errs.push(`duplicate slug ${it.slug}`);
    slugs.add(it.slug);
    if (!it.title) errs.push(`${it.id} has no title`);
  }
  for (const it of items) if (it.parent != null && !ids.has(it.parent)) errs.push(`${it.id} has parent ${it.parent}, which is not an item`);
  const listed = new Set((result.files || []).map((f) => String(f.path || "").replace(/^files\//, "")));
  for (const it of items) {
    const text = prose(it.content);
    for (const [re, what] of LEAKS) { const m = re.exec(text); if (m) errs.push(`${it.slug}: ${what} left in the content: ${JSON.stringify(text.slice(Math.max(0, m.index - 30), m.index + 50))}`); }
    // in a link (an author's own text may name one; that is the course's wording, not a link)
    const token = /\s(?:href|src|poster|data)="(?:\$|%24)(?:IMS[-_]CC[-_]FILEBASE|WIKI_REFERENCE|CANVAS_(?:OBJECT|COURSE)_REFERENCE)(?:\$|%24)|\sdata-api-[a-z-]+=/.exec(String(it.content || ""));
    if (token) errs.push(`${it.slug}: an LMS link token or API attribute left in the content: ${token[0].trim()}`);
    for (const m of String(it.content || "").matchAll(/(?:src|source|href)="files\/([^"#?]+)"/g)) if (!listed.has(decodeURIComponent(m[1]))) errs.push(`${it.slug}: links files/${m[1]}, which is not in files`);
  }
  return errs;
}

let failed = 0;
const say = (ok, msg, detail = []) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${msg}${detail.length ? "\n      " + detail.slice(0, 20).join("\n      ") + (detail.length > 20 ? `\n      ... ${detail.length - 20} more` : "") : ""}`); };

for (const name of named.length ? named : samples) {
  const sdir = join(here, name);
  const source = JSON.parse(readFileSync(join(sdir, "source.json"), "utf8"));
  const zip = readFileSync(join(sdir, source.file || "site.zip"));
  const per = {};
  for (const rt of runtimes) {
    try {
      const { body, fetched } = await importSample(source, zip, rt);
      const hit = (body || []).find((b) => b.plugin === source.importer);
      per[rt] = condense(hit ? hit.result : null);
      const errs = invariants(per[rt]);
      if (fetched) errs.push(`fetched ${fetched} URL(s): a zip must fetch nothing`);
      say(!errs.length, `${name} [${rt}] ${per[rt] ? `${(per[rt].items || []).length} pages, ${(per[rt].files || []).length} files` : ""}`, errs);
    } catch (e) { per[rt] = null; say(false, `${name} [${rt}]`, [String(e && e.stack || e)]); }
  }
  if (per.nodejs && per.php) {
    const a = canon(per.nodejs), b = canon(per.php);
    let at = 0; while (at < a.length && a[at] === b[at]) at++;
    say(a === b, `${name} [parity]`, a === b ? [] : [`differ at ${at}:`, `nodejs ...${a.slice(Math.max(0, at - 80), at + 120)}`, `php    ...${b.slice(Math.max(0, at - 80), at + 120)}`]);
  }
  const got = per.nodejs || per.php;
  const file = join(sdir, "expected.json");
  if (update && got && !failed) { writeFileSync(file, JSON.stringify(got, null, 2) + "\n"); console.log(`     wrote ${name}/expected.json`); }
  else if (!existsSync(file)) say(false, `${name} [snapshot]`, ["no expected.json: run with --update and review it"]);
  else if (got) {
    const a = canon(JSON.parse(readFileSync(file, "utf8"))), b = canon(got);
    let at = 0; while (at < a.length && a[at] === b[at]) at++;
    say(a === b, `${name} [snapshot]`, a === b ? [] : [`differs from expected.json at ${at}:`, `expected ...${a.slice(Math.max(0, at - 80), at + 120)}`, `got      ...${b.slice(Math.max(0, at - 80), at + 120)}`, "if the change is intended: node corpus/run.mjs --update, and review the diff"]);
  }
}
console.log(`${failed ? "FAIL" : "ok  "} corpus: ${failed} failing check(s)`);
process.stdout.write("", () => process.exit(failed ? 1 : 0));
