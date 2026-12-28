// The translations of what plugins say about themselves (registries/locales/ and blocks' <tag>.haxProperties files,
// spec/07; scripts/plugin-text.mjs reads the English), then those of their front ends.
//
// The translations of plugins' front ends (optional-plugins/*/frontend/dist/words.js and locales/). Every plugin that has
// them carries the same words.js; an element's English is in its own code, locales/<element>.en.json lists it for
// translators, and every language in LOCALES has a file with the same keys and the same {placeholders}.
// Run: node tests/check-locales.mjs          check
//      node tests/check-locales.mjs --write  rewrite the English lists from the code first
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blockText, pluginText } from "../scripts/plugin-text.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../optional-plugins");
const failures = [];
const fail = (message) => failures.push(message);
// what a static copy carries of one plugin's front end (haxcms-nodejs, staticPlugins.js): a plugin over it loses files
const MOST_FILES = 200;

const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const placeholders = (text) => (text.match(/\{\w+\}/g) || []).sort().join(" ");
// a block's settings labels (<tag>.haxProperties.<language>.json) are for the editor: a static copy leaves them out
const editorOnly = (name) => /\.haxProperties\.[A-Za-z-]+\.json$/.test(name);
const count = (folder) => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !editorOnly(f.name)).length;
// every text in a file, by where it is; the names that say which field it belongs to are part of where
const ID = ["property", "attribute", "slot"];
function flat(value, at = "", out = {}) {
  if (typeof value === "string") out[at] = value;
  else for (const [k, v] of Object.entries(value || {})) flat(v, `${at}/${k}`, out);
  return out;
}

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

// what each plugin says about itself: an English list per file set, and the same texts in every language
const { LOCALES: LANGUAGES } = await import(pathToFileURL(path.join(root, "comments/frontend/dist/words.js")).href);
for (const plugin of fs.readdirSync(root).sort()) {
  const dir = path.join(root, plugin);
  const sets = [["registries/locales/", pluginText(dir)]];
  for (const [tag, text] of Object.entries(blockText(dir))) sets.push([`frontend/dist/locales/${tag}.haxProperties.`, text]);
  for (const [start, text] of sets) {
    const file = (code) => path.join(dir, `${start}${code}.json`);
    if (process.argv.includes("--write")) fs.writeFileSync(file("en"), `${JSON.stringify(text, null, 2)}\n`);
    if (!fs.existsSync(file("en")) || JSON.stringify(read(file("en"))) !== JSON.stringify(text)) {
      fail(`${plugin}: ${start}en.json is not what the plugin says; run node tests/check-locales.mjs --write, and translate what changed`);
      continue;
    }
    const words = flat(text);
    for (const code of LANGUAGES) {
      if (!fs.existsSync(file(code))) {
        fail(`${plugin}: no ${start}${code}.json`);
        continue;
      }
      files++;
      const theirs = flat(read(file(code)));
      const bad = [...new Set([...Object.keys(words), ...Object.keys(theirs)])].filter((k) => {
        const text = theirs[k];
        if (!(k in words) || typeof text !== "string" || text.trim() === "") return true;
        return ID.includes(k.split("/").pop()) ? text !== words[k] : placeholders(text) !== placeholders(words[k]);
      });
      if (bad.length) fail(`${plugin}: ${start}${code}.json does not match the English at ${bad.join(", ")}`);
    }
  }
  const used = new Set(["en", ...LANGUAGES].map((code) => `${code}.json`));
  const extra = fs.readdirSync(path.join(dir, "registries/locales")).filter((n) => !used.has(n));
  if (extra.length) fail(`${plugin}: registries/locales/ has files no language uses: ${extra.join(", ")}`);
}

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
  const lists = fs.readdirSync(locales).filter((n) => n.endsWith(".en.json") && !editorOnly(n));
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
  const extra = fs.readdirSync(locales).filter((n) => !editorOnly(n) && n !== lists[0] && !LOCALES.some((c) => n === `${element}.${c}.json`));
  if (extra.length) fail(`${plugin}: locales/ has files no language uses: ${extra.join(", ")}`);
  const total = count(dist);
  if (total > MOST_FILES) fail(`${plugin}: ${total} files in frontend/dist; a static copy carries ${MOST_FILES}`);
}

if (failures.length) {
  failures.forEach((f) => console.error(`FAIL ${f}`));
  process.exit(1);
}
console.log(`ok   locales: ${files} translation files match their English`);
