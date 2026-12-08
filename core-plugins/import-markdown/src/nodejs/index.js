// Markdown to HTML for the site importers (Node). The converter is in markdown.js (mirrored by src/php/Markdown.php).
import { markdownToHtml } from "./markdown.js";

export default {
  contracts: {
    "import-markdown.html": {
      /**
       * Implements contract import-markdown.html, operation convert.
       *
       * Converts Markdown to HTML (a front matter title at the very top, if any, becomes the title).
       *
       * @param {object} ctx    Platform context (spec/13).
       * @param {object} input  { text }.
       * @returns {Promise<object>}  { html, title? } or { error }.
       */
      async convert(ctx, input) {
        const text = String((input && input.text) || "");
        if (!text.trim()) return { error: "the text is empty" };
        const { html, title } = markdownToHtml(text);
        return { html, ...(title ? { title } : {}) };
      },
    },
  },
};
