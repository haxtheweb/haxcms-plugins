<?php
// Stripe buy button (PHP). Mirrors src/nodejs/index.js.
// Security (key handling): only a publishable key (pk_live_ / pk_test_) is ever stored or written into a page. A secret
// or restricted key (sk_ / rk_) is refused at save and its value is never echoed back, in the veto or anywhere else.
class StripeBuyButtonPlugin {
  const PUBLISHABLE_KEY = '/^pk_(live|test)_[A-Za-z0-9]+$/';
  const SECRET_KEY = '/^(sk|rk)_/';

  /**
   * Implements hook config.before.save.
   *
   * Trims the publishable key and refuses anything that is not one. A secret or restricted key gets its own message
   * that never repeats the value.
   *
   * @param object $ctx  subject: [plugin, scope, siteId, values] as submitted; previous: the stored values.
   * @return array  the subject with the trimmed key, or a veto.
   */
  public function configBeforeSave($ctx) {
    $key = trim((string) ($ctx->subject['values']['publishableKey'] ?? ''));
    if (preg_match(self::SECRET_KEY, $key)) { return $ctx->veto('That is a secret Stripe key. Use the publishable key (pk_live_ or pk_test_) instead', 422); }
    if ($key !== '' && !preg_match(self::PUBLISHABLE_KEY, $key)) { return $ctx->veto('A Stripe publishable key starts with pk_live_ or pk_test_', 422); }
    $out = $ctx->subject;
    $out['values']['publishableKey'] = $key;
    return $out;
  }

  /**
   * Implements hook render.before.head.
   *
   * Writes the site's publishable key into the page head as a meta tag, which every stripe-checkout-block on the page
   * reads. Nothing is added when no valid key is set, and the blocks keep their Payment Link fallback.
   *
   * @param object $ctx  subject: the render context (site, page, head, ...); settings: publishableKey.
   * @return array|null  the context with the meta tag in head, or null when no valid key is set.
   */
  public function renderBeforeHead($ctx) {
    $key = $ctx->settings['publishableKey'] ?? '';
    if (!$key || !preg_match(self::PUBLISHABLE_KEY, $key)) { return null; }
    $ctx->subject['head'][] = '<meta name="stripe-checkout-publishable-key" content="' . $key . '">';
    return $ctx->subject;
  }
}
