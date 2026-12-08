<?php
// Markdown to HTML for the site importers (PHP). The converter is in Markdown.php (mirrors src/nodejs/markdown.js).
require_once __DIR__ . '/Markdown.php';

class ImportMarkdownPlugin {
  /**
   * Implements contract import-markdown.html, operation convert.
   *
   * Converts Markdown to HTML (a front matter title at the very top, if any, becomes the title).
   *
   * @param object $ctx    Platform context (spec/13).
   * @param array  $input  [text].
   * @return array  [html, title?] or [error].
   */
  public function importMarkdownHtmlConvert($ctx, $input) {
    $text = (string) ($input['text'] ?? '');
    if (trim($text) === '') { return ['error' => 'the text is empty']; }
    $r = ImportMarkdownConverter::toHtml($text);
    $out = ['html' => $r['html']];
    if ($r['title'] !== '') { $out['title'] = $r['title']; }
    return $out;
  }
}
