// Stripe buy button (Node). Mirrored in src/php/Plugin.php.
// Security (key handling): only a publishable key (pk_live_ / pk_test_) is ever stored or written into a page. A secret
// or restricted key (sk_ / rk_) is refused at save and its value is never echoed back, in the veto or anywhere else.
const PUBLISHABLE_KEY = /^pk_(live|test)_[A-Za-z0-9]+$/;
const SECRET_KEY = /^(sk|rk)_/;

export default {
  hooks: {
    /**
     * Implements hook config.before.save.
     *
     * Trims the publishable key and refuses anything that is not one. A secret or restricted key gets its own message
     * that never repeats the value.
     *
     * @param {object} ctx  ctx.subject: { plugin, scope, siteId, values } as submitted; ctx.previous: the stored values.
     * @returns {Promise<object>}  the subject with the trimmed key, or a veto.
     */
    "config.before.save": async (ctx) => {
      const key = String(ctx.subject.values.publishableKey || "").trim();
      if (SECRET_KEY.test(key)) return ctx.veto("That is a secret Stripe key. Use the publishable key (pk_live_ or pk_test_) instead", 422);
      if (key && !PUBLISHABLE_KEY.test(key)) return ctx.veto("A Stripe publishable key starts with pk_live_ or pk_test_", 422);
      return { ...ctx.subject, values: { ...ctx.subject.values, publishableKey: key } };
    },

    /**
     * Implements hook render.before.head.
     *
     * Writes the site's publishable key into the page head as a meta tag, which every stripe-checkout-block on the page
     * reads. Nothing is added when no valid key is set, and the blocks keep their Payment Link fallback.
     *
     * @param {object} ctx  ctx.subject: the render context ({ site, page, head, ... }); ctx.settings.publishableKey.
     * @returns {Promise<object|undefined>}  the context with the meta tag in head, or nothing when no valid key is set.
     */
    "render.before.head": async (ctx) => {
      const key = ctx.settings.publishableKey;
      if (!key || !PUBLISHABLE_KEY.test(key)) return;
      ctx.subject.head.push(`<meta name="stripe-checkout-publishable-key" content="${key}">`);
      return ctx.subject;
    },
  },
};
