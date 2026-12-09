// The zip reader core owns (spec/13 ctx.archive, haxtheweb/issues/3493): reads from base64, a file entry and a path on
// disk agree; list decompresses nothing; extractZipEntry streams one entry to a file; the per-entry guards refuse a zip
// bomb and an entry past its cap. Run by npm test.
import { deflateRawSync, crc32 } from "node:zlib";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readZip, listZip, extractZipEntry, zipSource } from "../harness/memory-backend.mjs";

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

// a zip bomb: 8 MB of zeros deflates to a few KB, far past 200:1
const bomb = zip([["bomb.bin", Buffer.alloc(8 * 1024 * 1024)]]);
await throws(() => readZip(bomb.toString("base64"), { match: "." }), /zip bomb/, "read refuses an entry that expands like a zip bomb");
const bombPath = join(dir, "bomb.zip");
writeFileSync(bombPath, bomb);
await throws(() => extractZipEntry({ path: bombPath }, "bomb.bin", join(dir, "bomb.out")), /zip bomb/, "so does extract");
ok(Object.keys(listZip(bomb.toString("base64"))).length === 1, "listing it is harmless: nothing is decompressed");
await throws(() => extractZipEntry({ path }, "site/img/photo.jpg", join(dir, "cap.jpg"), { maxEntryBytes: 1024 }), /expands beyond 1024 bytes/, "an entry past maxEntryBytes is refused");
await throws(() => readZip(Buffer.from("not a zip").toString("base64")), /not a zip archive/, "something that is not a zip says so");

if (failed) { console.log(`FAIL zip: ${failed} check(s) failed`); process.exit(1); }
