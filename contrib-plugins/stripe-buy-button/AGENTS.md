# AGENTS.md (stripe-buy-button)

## Purpose
A Stripe Buy Button block with a Payment Link fallback; the publishable key is a site setting, written into published pages as a meta tag the block reads.

## Rules
- Never store, log or render a secret or restricted Stripe key (sk_, rk_), and never echo one in a veto. Publishable keys (pk_) are public by design.
- The key lives only in plugin settings, never on the block. Node and PHP hooks stay mirrored.
- The Payment Link fallback renders before Stripe's script loads; the block must keep working without it.
- Load js.stripe.com only from the block, only near the viewport and never in the HAX editor.
- Tags start with stripe-checkout- (tagPrefix). Stripe's own script defines stripe-buy-button; never define that tag.
- Use DDD tokens for spacing, borders and color.

## Build, test, validate
`hax plugin validate`; `node harness/run-cases.mjs contrib-plugins/stripe-buy-button`; element tests with `npx web-test-runner "test/**/*.test.js" --node-resolve`.
