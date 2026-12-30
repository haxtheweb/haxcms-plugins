// The zip reader core owns (spec/13 ctx.archive, haxtheweb/issues/3493): reads from base64, a file entry and a path on
// disk agree; list decompresses nothing; extractZipEntry streams one entry to a file; the per-entry guards refuse a zip
// bomb and an entry past its cap; archive.extract writes a package under a site folder and leaves out entries a site
// file may not be. Run by npm test.
import { deflateRawSync, crc32 } from "node:zlib";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractArchiveEntries, readZip, listZip, extractZipEntry, zipSource, planZipExtract, MemoryBackend } from "../harness/memory-backend.mjs";

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} zip: ${what}`); if (!cond) failed++; };
const throws = async (fn, re, what) => { try { await fn(); ok(false, `${what} (no error)`); } catch (e) { ok(re.test(e.message), `${what}: ${e.message}`); } };

/** A zip of [name, Buffer, stored?] entries, written the way any zip tool does. */
function zip(entries) {
  const locals = []; const central = []; let off = 0;
  for (const [name, data, stored] of entries) {
    const comp = stored ? data : deflateRawSync(data);
    const n = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(stored ? 0 : 8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    locals.push(lh, n, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(stored ? 0 : 8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    central.push(ch, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

const dir = mkdtempSync(join(tmpdir(), "hax-zip-"));
// a photo-like entry: random bytes do not compress, so it streams in several parts
const photo = Buffer.alloc(700 * 1024);
for (let i = 0; i < photo.length; i++) photo[i] = (i * 2654435761) >>> 24;
const z = zip([["site/index.md", Buffer.from("# Hello\n")], ["site/img/photo.jpg", photo], ["site/raw.txt", Buffer.from("stored"), true], ["site/empty/", Buffer.alloc(0)]]);
const path = join(dir, "site.zip");
writeFileSync(path, z);
const uploads = new Map([["u1", path]]);

const fromB64 = readZip(z.toString("base64"), { match: "\\.(md|txt)$" });
const fromUpload = readZip(zipSource({ name: "site.zip", upload: "u1" }, uploads), { match: "\\.(md|txt)$" });
const fromEntry = readZip(zipSource({ name: "site.zip", data: z.toString("base64") }), { match: "\\.(md|txt)$" });
ok(fromB64["site/index.md"] === "# Hello\n" && fromB64["site/raw.txt"] === "stored", "base64 reads text, deflated and stored");
ok(JSON.stringify(fromUpload) === JSON.stringify(fromB64) && JSON.stringify(fromEntry) === JSON.stringify(fromB64), "an upload handle and a { data } file entry read the same");
ok(JSON.stringify(listZip({ path })) === JSON.stringify({ "site/index.md": 8, "site/img/photo.jpg": photo.length, "site/raw.txt": 6 }), "list gives names and sizes, no folders");
await throws(() => zipSource({ name: "x.zip", upload: "gone" }, uploads), /no longer available/, "an unknown upload handle is refused");

const dest = join(dir, "photo.jpg");
const n = await extractZipEntry({ path }, "site/img/photo.jpg", dest);
ok(n === photo.length && readFileSync(dest).equals(photo), "extractZipEntry streams a deflated entry to a file, byte for byte");
await extractZipEntry({ path }, "site/raw.txt", join(dir, "raw.txt"));
ok(readFileSync(join(dir, "raw.txt"), "utf8") === "stored", "and a stored one");
await throws(() => extractZipEntry({ path }, "site/nope.png", join(dir, "nope.png")), /has no entry/, "a missing entry is refused");

// archive.extract (spec/13): what it writes and what it leaves out, decided before anything is decompressed
const pkg = zip([
  ["imsmanifest.xml", Buffer.from("<manifest/>")],
  ["content/index.html", Buffer.from("<p>hi</p>")],
  ["content/img/photo.jpg", photo],
  ["../escape.html", Buffer.from("x")],
  ["/abs.html", Buffer.from("x")],
  ["content/.htaccess", Buffer.from("x")],
  ["__MACOSX/._index.html", Buffer.from("x")],
  ["content/run.php", Buffer.from("x")],
  ["content/shell.php.jpg", Buffer.from("x")],
  ["content/My Image.png", Buffer.from("x")],
  ["content\\win.html", Buffer.from("x")],
]);
const pkgPath = join(dir, "pkg.zip");
writeFileSync(pkgPath, pkg);
const plan = planZipExtract({ path: pkgPath }, "files/scorm/abc");
ok(JSON.stringify(plan.write.map((w) => w.path)) === JSON.stringify(["files/scorm/abc/imsmanifest.xml", "files/scorm/abc/content/index.html", "files/scorm/abc/content/img/photo.jpg"]), "extract writes the package's own files under the folder");
const why = Object.fromEntries(plan.skipped.map((s) => [s.entry, s.reason]));
ok(/leaves the folder/.test(why["../escape.html"]) && /absolute/.test(why["/abs.html"]), "an entry that climbs out or is absolute is left out");
ok(/dot/.test(why["content/.htaccess"]) && /dot/.test(why["__MACOSX/._index.html"]), "a dotfile is left out");
ok(/server may run/.test(why["content/run.php"]) && /server may run/.test(why["content/shell.php.jpg"]), "a script a server may run is left out, in any position");
ok(/character/.test(why["content/My Image.png"]) && /backslash/.test(why["content\\win.html"]), "a name a site file may not use is left out, never renamed");
await throws(() => planZipExtract({ path: pkgPath }, "files/scorm/abc", { maxTotalBytes: 1024 }), /expands beyond 1024 bytes/, "extract refuses a package past maxTotalBytes before writing");

// through the engine: needs files:write, the folder is held to the site file rules, and files land byte for byte
const siteDir = mkdtempSync(join(tmpdir(), "hax-extract-site-"));
const caps = [];
const fake = {
  site: { path: siteDir },
  requireSite() {},
  requireCap(p, type, action) { caps.push(`${type}:${action}`); },
  rememberFile() {},
};
fake.sitePath = MemoryBackend.prototype.sitePath.bind(fake);
const out = await MemoryBackend.prototype.extractToSite.call(fake, { id: "fx" }, { path: pkgPath }, { to: "files/scorm/abc" });
ok(caps.includes("file:write"), "extract asks for files:write");
ok(out.files["files/scorm/abc/content/img/photo.jpg"] === photo.length && readFileSync(join(siteDir, "files/scorm/abc/content/img/photo.jpg")).equals(photo), "extract streams each entry into the site, byte for byte");
ok(out.skipped.length === 8 && !existsSync(join(siteDir, "files/escape.html")), "and writes nothing it left out");
// { file }: a zip already in the site (an author's upload) is read in place, with files:read and the path rules
writeFileSync(join(siteDir, "files", "pkg.zip"), pkg);
fake.uploads = new Map();
caps.length = 0;
const src = MemoryBackend.prototype.archiveSource.call(fake, { id: "fx" }, { file: "files/pkg.zip" });
ok(caps.includes("file:read") && src.path === join(siteDir, "files/pkg.zip") && Object.keys(listZip(src)).length === 11, "a site file is an archive source, read in place with files:read");
await throws(() => MemoryBackend.prototype.archiveSource.call(fake, { id: "fx" }, { file: "../outside.zip" }), /files\//, "a site file source outside files/ is refused");
await throws(() => MemoryBackend.prototype.extractToSite.call(fake, { id: "fx" }, { path: pkgPath }, { to: "files/../x" }), /files\//, "a folder outside files/ is refused");
await throws(() => MemoryBackend.prototype.extractToSite.call(fake, { id: "fx" }, { path: pkgPath }, { to: "files/.hidden" }), /dot/, "and a dot folder");

// a zip bomb: 8 MB of zeros deflates to a few KB, far past 200:1
const bomb = zip([["bomb.bin", Buffer.alloc(8 * 1024 * 1024)]]);
await throws(() => readZip(bomb.toString("base64"), { match: "." }), /zip bomb/, "read refuses an entry that expands like a zip bomb");
const bombPath = join(dir, "bomb.zip");
writeFileSync(bombPath, bomb);
await throws(() => extractZipEntry({ path: bombPath }, "bomb.bin", join(dir, "bomb.out")), /zip bomb/, "so does extract");
ok(Object.keys(listZip(bomb.toString("base64"))).length === 1, "listing it is harmless: nothing is decompressed");
await throws(() => extractZipEntry({ path }, "site/img/photo.jpg", join(dir, "cap.jpg"), { maxEntryBytes: 1024 }), /expands beyond 1024 bytes/, "an entry past maxEntryBytes is refused");
await throws(() => readZip(Buffer.from("not a zip").toString("base64")), /not a zip archive/, "something that is not a zip says so");

// an archive in the archive: core copies files out of several at once, each inner one opened from a temporary copy
const inTmp = () => readdirSync(tmpdir()).filter((n) => n.startsWith("hax-archive-")).length;
const nested = join(dir, "nested.zip");
writeFileSync(nested, zip([["Part-1.zip", zip([["a.jpg", photo], ["b.txt", Buffer.from("one")]])], ["Part-2.zip", zip([["b.txt", Buffer.from("two")]])], ["top.txt", Buffer.from("top")], ["bad.zip", Buffer.from("no")]]));
const before = inTmp();
const at = (n) => join(dir, `nested-${n}`);
const copied = await extractArchiveEntries({ path: nested }, [{ entry: "b.txt", inside: "Part-2.zip", dest: at(0) }, { entry: "top.txt", dest: at(1) }, { entry: "a.jpg", inside: "Part-1.zip", dest: at(2) }, { entry: "b.txt", inside: "Part-1.zip", dest: at(3) }, { entry: "x", inside: "Part-1.zip", dest: at(4) }, { entry: "x", inside: "bad.zip", dest: at(5) }, { entry: "x", inside: "gone.zip", dest: at(6) }]);
ok(readFileSync(at(0), "utf8") === "two" && readFileSync(at(1), "utf8") === "top" && readFileSync(at(2)).equals(photo) && readFileSync(at(3), "utf8") === "one", "entries of the archive and of two archives in it are copied in one call, each from its own");
ok(copied.slice(0, 4).every((c) => c.problem === undefined) && copied[2].bytes === photo.length && /no entry x/.test(copied[4].problem) && /not a zip/.test(copied[5].problem) && /no entry gone.zip/.test(copied[6].problem), "answers come in the order asked for, and one that fails does not stop the others");
ok(inTmp() === before, "no temporary copy is left behind");

if (failed) { console.log(`FAIL zip: ${failed} check(s) failed`); process.exit(1); }
