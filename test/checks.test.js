// Unit tests for the parts of the checker that don't need the network: robots.txt rules, product data, readable text,
// shopper questions and store-address cleanup. Run: npm test

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkAiBotAccess,
  checkShopperQuestionCoverage,
  extractReadableText,
  isAdOrBundleProductUrl,
  isPathAllowedByRobotsRules,
  isProductReadableWithoutJavascript,
  getRobotsRulesForBot,
  normaliseStoreHost,
  parseRobotsTxt,
  readProductStructuredData,
} from "../src/checks.js";

test("normaliseStoreHost keeps only the hostname", () => {
  assert.equal(normaliseStoreHost("https://www.MyStore.com/collections/x"), "www.mystore.com");
  assert.equal(normaliseStoreHost("mystore.in"), "mystore.in");
  assert.equal(normaliseStoreHost("not a url"), null);
  assert.equal(normaliseStoreHost(""), null);
});

test("robots.txt: a bot's own group wins over *, longest rule wins, Allow wins a tie", () => {
  const robots = parseRobotsTxt("User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /\nDisallow: /products/\nSitemap: https://s.com/sitemap.xml");
  assert.deepEqual(robots.sitemapUrls, ["https://s.com/sitemap.xml"]);
  const gptRules = getRobotsRulesForBot(robots.groups, "GPTBot");
  assert.equal(isPathAllowedByRobotsRules(gptRules, "/"), true);
  assert.equal(isPathAllowedByRobotsRules(gptRules, "/products/shirt"), false);
  assert.equal(isPathAllowedByRobotsRules(getRobotsRulesForBot(robots.groups, "PerplexityBot"), "/"), false);
  assert.equal(isPathAllowedByRobotsRules([[false, "/p"], [true, "/p"]], "/p/x"), true);
  assert.equal(isPathAllowedByRobotsRules([[false, "/*.json$"]], "/a.json"), false);
});

test("bot access: a 404 robots.txt allows everything, a 5xx is unknown", () => {
  const missingRobots = checkAiBotAccess({ ok: false, status: 404, body: "" }, "/products/x");
  assert.ok(missingRobots.bots.every((bot) => bot.access === "allowed"));
  const brokenRobots = checkAiBotAccess({ ok: false, status: 503, body: "" }, "/products/x");
  assert.ok(brokenRobots.bots.every((bot) => bot.access === "unknown"));
});

test("product data: JSON-LD Product with offers, image and brand", () => {
  const productHtml = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"Linen Shirt",
    "image":"a.jpg","brand":{"name":"B"},"offers":[{"price":"1,299.00","priceCurrency":"INR","availability":"https://schema.org/InStock"}]}]}</script>
    <h1>Linen Shirt</h1><p>Rs. 1,299</p>`;
  const productData = readProductStructuredData(productHtml);
  assert.equal(productData.found, true);
  assert.equal(productData.price, "1,299.00");
  assert.equal(productData.hasAvailability && productData.hasImage && productData.hasBrand, true);
  assert.equal(isProductReadableWithoutJavascript(productHtml, productData), true);
  assert.equal(isProductReadableWithoutJavascript("<div id=app></div>", productData), false);
});

test("product data: none found", () => {
  assert.equal(readProductStructuredData("<html><body>Hello</body></html>").found, false);
});

test("readable text drops scripts and tags", () => {
  assert.equal(extractReadableText("<p>Free&nbsp;shipping</p><script>var x='COD'</script><div>over ₹499</div>"), "Free shipping over ₹499");
});

test("shopper questions are found in page text and contact links", () => {
  const pages = new Map([["https://s.com/", { text: "Cash on delivery available. Delivered in 3-5 working days. 7-day easy returns.", linkTargets: "https://wa.me/919999999999" }]]);
  const foundIds = checkShopperQuestionCoverage(pages).filter((result) => result.found).map((result) => result.id);
  assert.deepEqual(foundIds, ["cod", "deliveryTime", "returnWindow", "contact"]);
});

test("ad and bundle product handles are skipped", () => {
  assert.equal(isAdOrBundleProductUrl("https://s.com/products/summer-combo-pack"), true);
  assert.equal(isAdOrBundleProductUrl("https://s.com/products/linen-shirt"), false);
});
