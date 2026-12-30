// The gzipped tar half of the archive reader core owns (spec/13 ctx.archive, haxtheweb/issues/3585): core copies an
// importer's files out of one in a single pass, archive.extract writes from one as from a zip, and the limits hold. What
// a plugin reads from one is conformance case plat-027. Run by npm test.
import { gzipSync } from "node:zlib";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readArchive, listArchive, extractArchiveEntries, planArchiveExtract } from "../harness/memory-backend.mjs";

let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} tar: ${what}`); if (!cond) failed++; };
const throws = async (fn, re, what) => { try { await fn(); ok(false, `${what} (no error)`); } catch (e) { ok(re.test(e.message), `${what}: ${e.message}`); } };

/** A tar of [name, Buffer, type?] entries; `size` states another size than the entry has. */
const block = (name, body, type = "0", size = body.length) => {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write("0000644\0", 100);
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  h.write("        ", 148);
  h.write(type, 156);
  h.write("ustar\0" + "00", 257);
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
};
const tar = (entries) => Buffer.concat([...entries.map((e) => block(...e)), Buffer.alloc(1024)]);

const dir = mkdtempSync(join(tmpdir(), "hax-tar-"));
const save = (name, data) => { const path = join(dir, name); writeFileSync(path, data); return { path }; };
// random bytes do not compress, so the file is read in many parts
const photo = Buffer.alloc(700 * 1024);
for (let i = 0; i < photo.length; i++) photo[i] = (i * 2654435761) >>> 24;
const site = save("site.mbz", gzipSync(tar([["site/", Buffer.alloc(0), "5"], ["site/index.md", Buffer.from("# Hello\n")], ["site/photo.jpg", photo], ["site/link", Buffer.alloc(0), "2"], ["site/empty.txt", Buffer.alloc(0)], ["../out.txt", Buffer.from("out")], ["site/run.php", Buffer.from("<?php")]])));

ok(JSON.stringify(await listArchive(site, { match: "^site/" })) === JSON.stringify({ "site/index.md": 8, "site/photo.jpg": photo.length, "site/empty.txt": 0, "site/run.php": 5 }), "list gives names and sizes, no folders and no links");
const wanted = ["site/photo.jpg", "site/nope.png", "site/index.md", "site/photo.jpg", "site/empty.txt"].map((entry, i) => ({ entry, dest: join(dir, `out-${i}`) }));
const done = await extractArchiveEntries(site, wanted);
ok(done.map((d) => d.bytes).join() === [photo.length, undefined, 8, photo.length, 0].join() && done[1].problem === "the archive has no entry site/nope.png", "one pass copies every wanted entry, in the order asked, and names the one that is not there");
ok(readFileSync(join(dir, "out-0")).equals(photo) && readFileSync(join(dir, "out-3")).equals(photo) && readFileSync(join(dir, "out-4")).length === 0 && !existsSync(join(dir, "out-1")), "byte for byte, also twice over");
const capped = await extractArchiveEntries(site, wanted.slice(0, 3), { maxEntryBytes: 1024 });
ok(/larger than 1024 bytes/.test(capped[0].problem) && capped[2].bytes === 8, "an entry past maxEntryBytes is refused alone");
const plan = await planArchiveExtract(site, "files/x");
ok(plan.write.map((w) => w.path).join() === "files/x/site/index.md,files/x/site/photo.jpg,files/x/site/empty.txt" && plan.skipped.map((s) => s.entry).join() === "../out.txt,site/run.php", "extract leaves out what may not be a site file");
await throws(() => planArchiveExtract(site, "files/x", { maxTotalBytes: 1024 }), /tar archive expands beyond 1024 bytes/, "and refuses past maxTotalBytes before writing");

await throws(() => readArchive(save("bomb.tgz", gzipSync(tar([["zeros", Buffer.alloc(8 * 1024 * 1024)]]))), { match: "^nothing$" }), /zip bomb/, "a bomb is refused even in an entry nobody asked for");
await throws(() => readArchive(save("lies.tgz", gzipSync(block("big", Buffer.from("small"), "0", 5000000)))), /ends early/, "an entry shorter than it states is refused");
await throws(() => readArchive(save("meta.tgz", gzipSync(tar([["x", Buffer.alloc(100000), "L"], ["a", Buffer.alloc(1)]])))), /corrupt tar/, "a name of 100 KB is refused");
await throws(() => readArchive(save("neither.mbz", Buffer.from("hello"))), /not a zip archive/, "what is neither kind is refused");
if (failed) { console.error(`${failed} tar checks failed`); process.exit(1); }
