#!/usr/bin/env python3
"""Pack a corpus sample: a folder of a real site, zipped the way GitHub's "Download ZIP" gives it.

Usage: python3 corpus/pack.py <sample folder> <checkout>

Reads <sample folder>/source.json (repo, commit, path, license, rename, render) and writes <sample folder>/site.zip:
every file under <checkout>/<path> plus the repository's LICENSE, under one top folder named <repo>-<commit>/, the
entries sorted by name with a fixed timestamp so the same checkout always packs to the same bytes. An image over
16 KB is swapped for a placeholder of the same type (the importers need the file to be there, not the picture),
which keeps third-party photos and megabytes out of this repository; every swapped file is listed in source.json.
"""
import base64
import json
import os
import sys
import zipfile

PLACEHOLDERS = {
    # 1x1 images of each type, so a swapped file is still a file of the type its name says
    ".png": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    ".jpg": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=",
    ".webp": "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=",
    ".gif": "R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==",
}
PLACEHOLDERS[".jpeg"] = PLACEHOLDERS[".jpg"]
SKIP_DIRS = {".git", "node_modules", ".vscode", ".github"}
LIMIT = 16 * 1024


def main(sample, checkout):
    src_path = os.path.join(sample, "source.json")
    with open(src_path, encoding="utf-8") as f:
        source = json.load(f)
    repo = source["repo"].split("/")[-1]
    top = f"{repo}-{source['commit']}/"
    base = os.path.join(checkout, source.get("path", ""))
    entries = {}
    swapped = []
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, checkout).replace(os.sep, "/")
            with open(full, "rb") as f:
                data = f.read()
            ext = os.path.splitext(name)[1].lower()
            if ext in PLACEHOLDERS and len(data) > LIMIT:
                data = base64.b64decode(PLACEHOLDERS[ext])
                swapped.append(rel)
            entries[rel] = data
    # `render`: a template the site's own generator fills in when it makes the site (jekyll new's welcome post)
    for rel, spec in (source.get("render") or {}).items():
        text = entries.pop(rel).decode("utf-8")
        for old, new in spec["replace"].items():
            text = text.replace(old, new)
        entries[spec["as"]] = text.encode("utf-8")
    # `rename`: the path the site has once its generator copies it out (jekyll new writes site_template to the root)
    for old, new in (source.get("rename") or {}).items():
        for rel in sorted(entries):
            if rel == old or rel.startswith(old.rstrip("/") + "/"):
                entries[new.rstrip("/") + rel[len(old.rstrip("/")):]] = entries.pop(rel)
    with open(os.path.join(checkout, source.get("licenseFile", "LICENSE")), "rb") as f:
        entries["LICENSE"] = f.read()
    out = os.path.join(sample, "site.zip")
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for rel in sorted(entries):
            info = zipfile.ZipInfo(top + rel.lstrip("/"), date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, entries[rel])
    source["placeholders"] = sorted(swapped)
    with open(src_path, "w", encoding="utf-8") as f:
        json.dump(source, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"{out}: {len(entries)} files, {len(swapped)} images swapped for placeholders, {os.path.getsize(out)} bytes")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
