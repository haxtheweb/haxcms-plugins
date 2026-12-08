# Markdown to HTML (core helper)

**Not a file importer.** Uploaded `.md` files are imported by core (`importMd` in [haxcms-nodejs](https://github.com/haxtheweb/haxcms-nodejs) and [haxcms-php](https://github.com/haxtheweb/haxcms-php)); this plugin does not replace that. It is hidden, like `import-source` and `import-frontmatter`: nothing for a person to choose.

**As a plugin:** defines and implements `import-markdown.html`, which the site importers that read Markdown sources (astro, grav, hugo, jekyll) call as `ctx.contracts.call("import-markdown.html", "convert", { text })`. A small converter (`src/nodejs/markdown.js`, mirrored by `src/php/Markdown.php`) handles headings, paragraphs, emphasis, inline code, links, autolinks, images, ordered and unordered lists (one level), blockquotes, fenced code and rules; raw HTML passes through for core to sanitize on save. A front matter `title` becomes the title. Core makes the pages by heading. Site importers that read markdown (GitHub-based sources) reach it through `ctx.contracts.call("import.file", ...)` instead of shipping their own converter.

- **Input:** `{ text }`.
- **Output:** `{ html, title? }`, or `{ error }` (empty text).

## What it implements

Contract `import-markdown.html`, operation `convert`, which it also defines (`config/contracts.yaml`). It has an `Implements contract import-markdown.html, operation convert` docblock directly above the implementation in `src/nodejs` and `src/php`.
