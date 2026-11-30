// Element tests in the webcomponents monorepo style (web-test-runner + @open-wc/testing). Run with:
//   npx web-test-runner "test/**/*.test.js" --node-resolve
import { fixture, expect, html } from "@open-wc/testing";
import "../frontend/dist/stripe-checkout-block.js";

// the plugin writes the site's key into the head; tests set it the same way
function setSiteKey(value) {
  let meta = document.querySelector('meta[name="stripe-checkout-publishable-key"]');
  if (value === null) {
    if (meta) meta.remove();
    return;
  }
  if (!meta) {
    meta = document.createElement("meta");
    meta.setAttribute("name", "stripe-checkout-publishable-key");
    document.head.appendChild(meta);
  }
  meta.setAttribute("content", value);
}

describe("stripe-checkout-block", () => {
  afterEach(() => setSiteKey(null));

  // no valid button ID here, so the test never reaches out to js.stripe.com
  it("renders the Payment Link as a plain link", async () => {
    const el = await fixture(html`<stripe-checkout-block
      payment-link="https://buy.stripe.com/test_abc"
      label="Buy the workbook"
    ></stripe-checkout-block>`);
    const link = el.querySelector("a");
    expect(link.getAttribute("href")).to.equal("https://buy.stripe.com/test_abc");
    expect(link.textContent).to.equal("Buy the workbook");
    await expect(el).to.be.accessible();
  });

  it("ignores a fallback link that is not a Stripe Payment Link", async () => {
    const el = await fixture(html`<stripe-checkout-block
      payment-link="javascript:alert(1)"
    ></stripe-checkout-block>`);
    expect(el.querySelector("a")).to.equal(null);
  });

  it("ignores a publishable-key attribute: the key comes from the site", async () => {
    const el = await fixture(html`<stripe-checkout-block
      buy-button-id="buy_btn_1Abc"
      publishable-key="pk_test_FromThePage"
    ></stripe-checkout-block>`);
    expect(el.problem).to.equal("no-key");
    expect(await el.upgrade()).to.equal(false);
  });

  it("refuses a secret key in the page and never prints it", async () => {
    setSiteKey("sk_live_SECRET123");
    const el = await fixture(html`<stripe-checkout-block
      buy-button-id="buy_btn_1Abc"
    ></stripe-checkout-block>`);
    expect(el.problem).to.equal("secret-key");
    expect(el.querySelector("[role=alert]")).to.exist;
    expect(el.innerHTML).to.not.contain("SECRET123");
    expect(await el.upgrade()).to.equal(false);
  });

  it("does not load Stripe without a valid button ID", async () => {
    setSiteKey("pk_test_Abc");
    const el = await fixture(html`<stripe-checkout-block
      buy-button-id="nope"
    ></stripe-checkout-block>`);
    expect(el.problem).to.equal("no-button");
    expect(await el.upgrade()).to.equal(false);
    expect(document.querySelector('script[src*="js.stripe.com"]')).to.equal(null);
  });

  it("is ready to load once the site key and a button ID are set", async () => {
    setSiteKey("pk_test_Abc");
    const el = await fixture(html`<stripe-checkout-block
      buy-button-id="buy_btn_1Abc"
    ></stripe-checkout-block>`);
    expect(el.problem).to.equal("");
  });
});
