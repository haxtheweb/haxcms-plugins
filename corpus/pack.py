#!/usr/bin/env python3
"""Pack a corpus sample: a folder of a real site, zipped the way GitHub's "Download ZIP" gives it.

Usage: python3 corpus/pack.py <sample folder> <checkout>

Reads <sample folder>/source.json (repo, commit, path or archive, license, layout, rename, render) and writes the
sample's upload (`file`, site.zip unless it says): the files under <checkout>/<path>, or the entries of the archive
<checkout>/<archive> (a cartridge kept as an .imscc), entries sorted by name with a fixed timestamp so the same
checkout always packs to the same bytes. Layout "download" (the default) is GitHub's "Download ZIP": one top folder
named <repo>-<commit>/ holding the files and the repository's LICENSE. Layout "root" is a package whose own root
matters (a Common Cartridge, imsmanifest.xml at the top): the files at the root, nothing added; the repository's
LICENSE is copied next to the sample instead. An image over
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
    layout = source.get("layout", "download")
    top = f"{repo}-{source['commit']}/" if layout == "download" else ""
    entries = {}
    swapped = []

    def add(rel, data):
        ext = os.path.splitext(rel)[1].lower()
        if ext in PLACEHOLDERS and len(data) > LIMIT:
            data = base64.b64decode(PLACEHOLDERS[ext])
            swapped.append(rel)
        entries[rel] = data

    if source.get("archive"):
        with zipfile.ZipFile(os.path.join(checkout, source["archive"])) as z:
            for info in z.infolist():
                if not info.is_dir():
                    add(info.filename, z.read(info))
    else:
        base = os.path.join(checkout, source.get("path", ""))
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
            for name in filenames:
                full = os.path.join(dirpath, name)
                # a root layout keeps paths from the package's own root; a download keeps them from the repository's
                rel = os.path.relpath(full, base if layout == "root" else checkout).replace(os.sep, "/")
                with open(full, "rb") as f:
                    add(rel, f.read())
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
        license_text = f.read()
    if layout == "download":
        entries["LICENSE"] = license_text
    else:
        with open(os.path.join(sample, "LICENSE"), "wb") as f:
            f.write(license_text)
    out = os.path.join(sample, source.get("file", "site.zip"))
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
