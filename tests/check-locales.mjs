// The translations of plugins' front ends (optional-plugins/*/frontend/dist/words.js and locales/). Every plugin that has
// them carries the same words.js; an element's English is in its own code, locales/<element>.en.json lists it for
// translators, and every language in LOCALES has a file with the same keys and the same {placeholders}.
// Run: node tests/check-locales.mjs          check
//      node tests/check-locales.mjs --write  rewrite the English lists from the code first
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../optional-plugins");
const failures = [];
const fail = (message) => failures.push(message);
// what a static copy carries of one plugin's front end (haxcms-nodejs, staticPlugins.js): a plugin over it loses files
const MOST_FILES = 200;

const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const placeholders = (text) => (text.match(/\{\w+\}/g) || []).sort().join(" ");
const count = (folder) => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;

// an element's English: `const ENGLISH = {…}`, `const LABELS = {…}`, or the words set on `this.t` before it registers
function english(source) {
  const all = {};
  for (const [, body] of source.matchAll(/^(?:const (?:ENGLISH|LABELS) =|\s+this\.t =) \{\n([\s\S]*?)\n\s*\};/gm)) {
    for (const [, key, quoted, text] of body.matchAll(/^\s*(?:([A-Za-z]\w*)|"([^"]+)"):\s*("(?:[^"\\]|\\.)*"),?$/gm)) {
      all[key || quoted] = JSON.parse(text);
    }
  }
  return all;
}

let shared = null;
let files = 0;
for (const plugin of fs.readdirSync(root).sort()) {
  const dist = path.join(root, plugin, "frontend/dist");
  const helper = path.join(dist, "words.js");
  if (!fs.existsSync(helper)) continue;
  const text = fs.readFileSync(helper, "utf8");
  if (shared === null) shared = text;
  else if (text !== shared) fail(`${plugin}: words.js is not the same as the other plugins' copy`);
  const { LOCALES } = await import(pathToFileURL(helper).href);

  const words = {};
  for (const name of fs.readdirSync(dist).filter((n) => n.endsWith(".js") && n !== "words.js")) {
    Object.assign(words, english(fs.readFileSync(path.join(dist, name), "utf8")));
  }
  const locales = path.join(dist, "locales");
  const lists = fs.readdirSync(locales).filter((n) => n.endsWith(".en.json"));
  if (lists.length !== 1) {
    fail(`${plugin}: one list of English words is expected in locales/, there are ${lists.length}`);
    continue;
  }
  const element = lists[0].replace(".en.json", "");
  const list = path.join(locales, lists[0]);
  if (process.argv.includes("--write")) fs.writeFileSync(list, `${JSON.stringify(words, null, 2)}\n`);
  if (JSON.stringify(read(list)) !== JSON.stringify(words)) {
    fail(`${plugin}: ${lists[0]} is not what the code says; run node tests/check-locales.mjs --write`);
  }
  const keys = Object.keys(words);
  if (keys.length === 0) fail(`${plugin}: no English words found in its code`);

  for (const code of LOCALES) {
    const file = path.join(locales, `${element}.${code}.json`);
    if (!fs.existsSync(file)) {
      fail(`${plugin}: no ${path.basename(file)}`);
      continue;
    }
    files++;
    const theirs = read(file);
    const missing = keys.filter((k) => typeof theirs[k] !== "string" || theirs[k].trim() === "");
    const unknown = Object.keys(theirs).filter((k) => !(k in words));
    const changed = keys.filter((k) => typeof theirs[k] === "string" && placeholders(theirs[k]) !== placeholders(words[k]));
    if (missing.length) fail(`${plugin}: ${path.basename(file)} is missing ${missing.join(", ")}`);
    if (unknown.length) fail(`${plugin}: ${path.basename(file)} has keys the code does not: ${unknown.join(", ")}`);
    if (changed.length) fail(`${plugin}: ${path.basename(file)} changes the {placeholders} of ${changed.join(", ")}`);
  }
  const extra = fs.readdirSync(locales).filter((n) => n !== lists[0] && !LOCALES.some((c) => n === `${element}.${c}.json`));
  if (extra.length) fail(`${plugin}: locales/ has files no language uses: ${extra.join(", ")}`);
  const total = count(dist);
  if (total > MOST_FILES) fail(`${plugin}: ${total} files in frontend/dist; a static copy carries ${MOST_FILES}`);
}

if (failures.length) {
  failures.forEach((f) => console.error(`FAIL ${f}`));
  process.exit(1);
}
console.log(`ok   locales: ${files} translation files match their elements' English`);
