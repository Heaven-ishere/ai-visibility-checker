// The AI visibility checks for one store: which AI bots robots.txt lets in, whether a product page carries machine-readable
// product data, store basics (HTTPS, title, organisation data, sitemap) and whether the store's own pages answer the
// questions shoppers ask most (COD, delivery time, returns, exchange, shipping cost, contact).
// Same logic and scoring as the checker on https://krunk.ai/tools/ai-visibility-checker/. Settings: ../data/settings.json.

import { readFileSync } from "node:fs";
import { decodeHtmlEntities, fetchPage, resolveUrlAgainstPage } from "./fetch-page.js";

const CHECK_TIME_BUDGET_SECONDS = 26;
const MAX_PAGE_BYTES = 1500000;
const MAX_ROBOTS_BYTES = 300000;
const MAX_POLICY_PAGES = 5;
const POLICY_LINK_PATTERN = /shipping|delivery|return|refund|exchange|faq|cancellation|polic|help/i;
const BOT_BLOCK_STATUS_CODES = [401, 403, 429];
const ORGANIZATION_SCHEMA_TYPES = ["organization", "onlinestore", "onlinebusiness", "store", "corporation", "localbusiness", "brand"];

export const visibilitySettings = JSON.parse(readFileSync(new URL("../data/settings.json", import.meta.url), "utf8"));

// Returns true when a value counts as "filled in" (not null, empty text, "0", 0, false or an empty list/object)
function isFilled(value) {
  if (value === null || value === undefined || value === false || value === "" || value === "0" || value === 0) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return typeof value !== "object" || Object.keys(value).length > 0;
}

// Rounds to one decimal place (as the scores are shown)
function roundToOneDecimal(number) {
  return Math.round(number * 10) / 10;
}

// Returns a URL's hostname, or null when it isn't a web URL
function getHostname(url) {
  try {
    const parsedUrl = new URL(url);
    return ["http:", "https:"].includes(parsedUrl.protocol) ? parsedUrl.hostname : null;
  } catch {
    return null;
  }
}

// Returns a URL's path ("/" when empty), or "" when it can't be parsed
function getPath(url) {
  try {
    return new URL(url).pathname || "/";
  } catch {
    return "";
  }
}

// Turns what the user typed ("mystore.com", "https://www.mystore.com/collections/x") into a bare hostname, or null if it isn't one
export function normaliseStoreHost(typedUrl) {
  let trimmedUrl = String(typedUrl ?? "").trim();
  if (trimmedUrl === "" || trimmedUrl.length > 300) {
    return null;
  }
  if (!/^https?:\/\//i.test(trimmedUrl)) {
    trimmedUrl = "https://" + trimmedUrl;
  }
  const host = (getHostname(trimmedUrl) ?? "").toLowerCase();
  return /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ? host : null;
}

// Strips scripts, styles and tags from HTML and returns the text a crawler that doesn't run JavaScript would read
export function extractReadableText(html) {
  const htmlWithoutCode = html.replace(/<(script|style|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  const textWithoutTags = htmlWithoutCode.replace(/<(br|p|div|li|h[1-6]|tr)\b/gi, " <$1").replace(/<\/?[a-z!][^>]*>/gi, "");
  return decodeHtmlEntities(textWithoutTags).replace(/\s+/g, " ").trim();
}

// Returns every JSON-LD node on the page (arrays and @graph flattened), skipping blocks that don't parse
export function extractJsonLdNodes(html) {
  const collectedNodes = [];
  const collectNode = (node) => {
    if (node === null || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(collectNode);
      return;
    }
    collectedNodes.push(node);
    if (node["@graph"] !== undefined) {
      collectNode(node["@graph"]);
    }
  };
  for (const scriptMatch of html.matchAll(/<script[^>]+type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      collectNode(JSON.parse(scriptMatch[1].replace(/[\x00-\x1F]/g, " ").trim()));
    } catch {
      // a block that isn't valid JSON is skipped, as search engines do
    }
  }
  return collectedNodes;
}

// Returns the lower-case schema.org types of a JSON-LD node (its @type can be a string or a list)
export function getSchemaTypes(node) {
  const rawTypes = node["@type"] === undefined || node["@type"] === null ? [] : [].concat(node["@type"]);
  return rawTypes.map((rawType) => String(rawType).replace(/^.*[/:]/, "").toLowerCase());
}

// Splits robots.txt into groups of { agents, rules } (rules are [isAllow, pathPattern]) plus the Sitemap URLs it lists
export function parseRobotsTxt(robotsText) {
  const robotsGroups = [];
  const sitemapUrls = [];
  let currentGroup = null;
  let lastLineWasRule = false;
  for (const rawLine of robotsText.split(/\r\n|\r|\n/)) {
    const lineParts = rawLine.replace(/#.*$/, "").trim().match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!lineParts) {
      continue;
    }
    const fieldName = lineParts[1].toLowerCase();
    const fieldValue = lineParts[2];
    if (fieldName === "sitemap") {
      sitemapUrls.push(fieldValue.trim());
    } else if (fieldName === "user-agent") {
      if (currentGroup === null || lastLineWasRule) {
        currentGroup = { agents: [], rules: [] };
        robotsGroups.push(currentGroup);
      }
      currentGroup.agents.push(fieldValue.split("/")[0].trim().toLowerCase());
      lastLineWasRule = false;
    } else if ((fieldName === "allow" || fieldName === "disallow") && currentGroup !== null) {
      currentGroup.rules.push([fieldName === "allow", fieldValue.trim()]);
      lastLineWasRule = true;
    }
  }
  return { groups: robotsGroups, sitemapUrls };
}

// Collects the rules that apply to one bot: the groups naming it, otherwise the "*" groups (as Google and OpenAI read robots.txt)
export function getRobotsRulesForBot(robotsGroups, botToken) {
  const lowerToken = botToken.toLowerCase();
  const pickRules = (agentName) => robotsGroups.filter((group) => group.agents.includes(agentName)).flatMap((group) => group.rules);
  const hasOwnGroup = robotsGroups.some((group) => group.agents.includes(lowerToken));
  return hasOwnGroup ? pickRules(lowerToken) : pickRules("*");
}

// Returns true when the rules allow the path: the longest matching pattern wins and Allow wins a tie (Google's rule)
export function isPathAllowedByRobotsRules(robotsRules, path) {
  let bestMatchLength = -1;
  let isAllowed = true;
  for (const [isAllowRule, pathPattern] of robotsRules) {
    if (pathPattern === "") {
      continue; // an empty Disallow means "allow everything"
    }
    const escapedPattern = pathPattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*").replace(/\\\$/g, "$");
    if (!new RegExp("^" + escapedPattern).test(path)) {
      continue;
    }
    if (pathPattern.length > bestMatchLength || (pathPattern.length === bestMatchLength && isAllowRule)) {
      bestMatchLength = pathPattern.length;
      isAllowed = isAllowRule;
    }
  }
  return isAllowed;
}

// Works out each configured AI bot's access to the homepage and to a product page: allowed, blocked, blockedProducts or unknown
export function checkAiBotAccess(robotsFetch, productPath) {
  // A 4xx robots.txt means "no rules" (allow everything) to Google and OpenAI; a 5xx or no answer means we can't tell
  const robotsAreReadable = robotsFetch.ok || (robotsFetch.status >= 400 && robotsFetch.status < 500);
  const parsedRobots = robotsFetch.ok ? parseRobotsTxt(robotsFetch.body) : { groups: [], sitemapUrls: [] };
  const botResults = visibilitySettings.aiBots.map((bot) => {
    const botRules = getRobotsRulesForBot(parsedRobots.groups, bot.token);
    let access = "unknown";
    if (robotsAreReadable) {
      const canReadHomepage = isPathAllowedByRobotsRules(botRules, "/");
      const canReadProducts = productPath === null || isPathAllowedByRobotsRules(botRules, productPath);
      access = !canReadHomepage ? "blocked" : !canReadProducts ? "blockedProducts" : "allowed";
    }
    return { token: bot.token, role: bot.role, access };
  });
  return { bots: botResults, sitemapUrls: parsedRobots.sitemapUrls, robotsFound: robotsFetch.ok };
}

// Returns the <loc> URLs listed in a sitemap file
function readSitemapLocations(sitemapXml) {
  return [...sitemapXml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)].map((locMatch) => decodeHtmlEntities(locMatch[1]));
}

// Reads the store's sitemap (the one robots.txt lists, else /sitemap.xml), following one level of sitemap index; returns page URLs
async function collectSitemapUrls(siteOrigin, sitemapUrlsFromRobots, deadlineTimestamp) {
  const sitemapFetch = await fetchPage(sitemapUrlsFromRobots[0] ?? siteOrigin + "/sitemap.xml", MAX_PAGE_BYTES, deadlineTimestamp);
  if (!sitemapFetch.ok) {
    return { found: false, pageUrls: [] };
  }
  let listedUrls = readSitemapLocations(sitemapFetch.body);
  if (/<sitemapindex/i.test(sitemapFetch.body) && listedUrls.length > 0) {
    const productSitemaps = listedUrls.filter((childUrl) => /product/i.test(childUrl));
    const childFetch = await fetchPage(productSitemaps[0] ?? listedUrls[0], MAX_PAGE_BYTES, deadlineTimestamp);
    listedUrls = readSitemapLocations(childFetch.ok ? childFetch.body : "");
  }
  return { found: true, pageUrls: listedUrls };
}

// Returns true when a product URL's handle looks like an ad, bundle or landing page (pattern in data/settings.json)
export function isAdOrBundleProductUrl(productUrl) {
  let productHandle = getPath(productUrl).split("/").pop() ?? "";
  try {
    productHandle = decodeURIComponent(productHandle);
  } catch {
    // keep the raw handle when it isn't valid percent-encoding
  }
  return new RegExp(visibilitySettings.productPagePicking.skipHandlePattern, "i").test(productHandle);
}

// Returns true when a URL's path looks like a product page (/product/… or /products/…)
function isProductPath(url) {
  return /\/products?\/[^/?]+/i.test(getPath(url));
}

// Lists the product pages worth testing, in order: Shopify's public products.json, then the sitemap, then homepage links.
// Ad, bundle and landing-page handles are dropped unless the store has nothing else; returns at most maxProductPagesToTry URLs.
async function findCandidateProductUrls(siteOrigin, isShopify, sitemapPageUrls, homepageHtml, homepageUrl, deadlineTimestamp) {
  const pickingSettings = visibilitySettings.productPagePicking;
  const foundProductUrls = [];
  if (isShopify) {
    const productsFetch = await fetchPage(`${siteOrigin}/products.json?limit=${Number(pickingSettings.shopifyProductsToScan)}`, MAX_PAGE_BYTES, deadlineTimestamp);
    let listedProducts = [];
    try {
      listedProducts = productsFetch.ok ? JSON.parse(productsFetch.body).products ?? [] : [];
    } catch {
      listedProducts = [];
    }
    for (const listedProduct of Array.isArray(listedProducts) ? listedProducts : []) {
      if (typeof listedProduct?.handle === "string" && listedProduct.handle !== "") {
        foundProductUrls.push(`${siteOrigin}/products/${encodeURIComponent(listedProduct.handle)}`);
      }
    }
  }
  foundProductUrls.push(...sitemapPageUrls.filter((pageUrl) => isProductPath(String(pageUrl))).map(String));
  const siteHost = getHostname(siteOrigin);
  for (const linkMatch of homepageHtml.matchAll(/<a\s[^>]*href=["']([^"'#]+)["']/gi)) {
    const absoluteLink = resolveUrlAgainstPage(homepageUrl, linkMatch[1]);
    if (getHostname(absoluteLink) === siteHost && isProductPath(absoluteLink)) {
      foundProductUrls.push(absoluteLink);
    }
  }
  const uniqueProductUrls = [...new Set(foundProductUrls)];
  const normalProductUrls = uniqueProductUrls.filter((productUrl) => !isAdOrBundleProductUrl(productUrl));
  return (normalProductUrls.length > 0 ? normalProductUrls : uniqueProductUrls).slice(0, Math.max(1, Number(pickingSettings.maxProductPagesToTry)));
}

// Opens the candidate product pages in order and returns the first that carries product data as { url, fetch };
// if none does, returns the first page that opened (or the first one tried), so the report can say what was missing
async function fetchBestProductPage(candidateProductUrls, deadlineTimestamp) {
  let fallbackPage = { url: candidateProductUrls[0] ?? null, fetch: null };
  for (const candidateUrl of candidateProductUrls) {
    const candidateFetch = await fetchPage(candidateUrl, MAX_PAGE_BYTES, deadlineTimestamp);
    if (candidateFetch.ok && readProductStructuredData(candidateFetch.body).found) {
      return { url: candidateUrl, fetch: candidateFetch };
    }
    if (fallbackPage.fetch === null || (!fallbackPage.fetch.ok && candidateFetch.ok)) {
      fallbackPage = { url: candidateUrl, fetch: candidateFetch };
    }
  }
  return fallbackPage;
}

// Finds the first Product (or ProductGroup) node on a page and returns the facts AI shopping tools look for
export function readProductStructuredData(productHtml) {
  for (const node of extractJsonLdNodes(productHtml)) {
    const nodeTypes = getSchemaTypes(node);
    if (!nodeTypes.includes("product") && !nodeTypes.includes("productgroup")) {
      continue;
    }
    const firstVariant = Array.isArray(node.hasVariant) ? node.hasVariant[0] : node.hasVariant;
    const offerSource = node.offers ?? firstVariant?.offers ?? null;
    const offerCandidate = Array.isArray(offerSource) ? offerSource[0] : offerSource;
    const firstOffer = offerCandidate && typeof offerCandidate === "object" && !Array.isArray(offerCandidate) ? offerCandidate : {};
    const price = firstOffer.price ?? firstOffer.lowPrice ?? null;
    return {
      found: true,
      format: "json-ld",
      name: typeof node.name === "string" ? node.name : null,
      price: ["string", "number", "boolean"].includes(typeof price) ? String(price) : null,
      currency: firstOffer.priceCurrency ?? null,
      hasAvailability: isFilled(firstOffer.availability),
      hasImage: isFilled(node.image),
      hasBrand: isFilled(node.brand),
      hasReviews: isFilled(node.aggregateRating) || isFilled(node.review),
    };
  }
  if (/itemtype=["']https?:\/\/schema\.org\/Product["']/i.test(productHtml)) {
    const priceMatch = productHtml.match(/itemprop=["']price["'][^>]*content=["']([\d.,]+)/i);
    return {
      found: true, format: "microdata", name: null, price: priceMatch?.[1] ?? null, currency: null,
      hasAvailability: /itemprop=["']availability/i.test(productHtml),
      hasImage: /itemprop=["']image/i.test(productHtml),
      hasBrand: /itemprop=["']brand/i.test(productHtml),
      hasReviews: /itemprop=["']aggregateRating/i.test(productHtml),
    };
  }
  return { found: false, format: null, name: null, price: null, currency: null, hasAvailability: false, hasImage: false, hasBrand: false, hasReviews: false };
}

// Returns true when the product's name and price appear in the page text a non-JavaScript crawler reads
export function isProductReadableWithoutJavascript(productHtml, productData) {
  const pageText = extractReadableText(productHtml);
  let productName = productData.name;
  const headingMatch = productName === null ? productHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) : null;
  if (headingMatch) {
    productName = extractReadableText(headingMatch[1]);
  }
  const nameIsInText = Boolean(productName) && pageText.toLowerCase().includes([...productName].slice(0, 60).join("").toLowerCase());
  if (productData.price === null) {
    return nameIsInText;
  }
  const parsedPrice = parseFloat(productData.price.replace(/,/g, ""));
  const wholeRupees = String(Math.floor(Number.isNaN(parsedPrice) ? 0 : parsedPrice));
  const textWithoutDigitCommas = pageText.replace(/(?<=\d),(?=\d)/g, "");
  return nameIsInText && new RegExp(`(?<!\\d)${wholeRupees}(?!\\d)`).test(textWithoutDigitCommas);
}

// Lists same-site links on the homepage that look like policy, shipping, returns, FAQ or contact pages
function findPolicyAndContactLinks(homepageHtml, homepageUrl, siteOrigin, isShopify) {
  const siteHost = getHostname(siteOrigin);
  const policyLinks = isShopify ? [`${siteOrigin}/policies/shipping-policy`, `${siteOrigin}/policies/refund-policy`] : [];
  let contactLink = null;
  for (const [, link, anchorHtml] of homepageHtml.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const absoluteLink = resolveUrlAgainstPage(homepageUrl, link).split("#")[0];
    if (getHostname(absoluteLink) !== siteHost) {
      continue;
    }
    const linkDescription = link + " " + anchorHtml.replace(/<[^>]*>/g, "");
    if (contactLink === null && /contact/i.test(linkDescription)) {
      contactLink = absoluteLink;
    } else if (POLICY_LINK_PATTERN.test(linkDescription)) {
      policyLinks.push(absoluteLink);
    }
  }
  return { policyLinks: [...new Set(policyLinks)].slice(0, MAX_POLICY_PAGES), contactLink };
}

// Returns a short quote (about 140 characters) around a match, to show where an answer was found
function quoteAroundMatch(text, matchOffset, matchLength) {
  const quoteStart = Math.max(0, matchOffset - 60);
  return (quoteStart > 0 ? "…" : "") + text.slice(quoteStart, quoteStart + matchLength + 120).trim() + "…";
}

// Returns the href targets of every link on a page (used to spot tel:, mailto: and WhatsApp contact links)
function extractLinkTargets(html) {
  return [...html.matchAll(/<a\s[^>]*href=["']([^"']+)["']/gi)].map((linkMatch) => linkMatch[1]);
}

// Checks each shopper question against the readable text of the store's own pages and notes where an answer was found
export function checkShopperQuestionCoverage(readablePages) {
  return visibilitySettings.shopperQuestions.map((shopperQuestion) => {
    const questionPattern = new RegExp(shopperQuestion.pattern, "i");
    for (const [pageUrl, pageContent] of readablePages) {
      const searchableText = shopperQuestion.id === "contact" ? `${pageContent.text} ${pageContent.linkTargets}` : pageContent.text;
      const answerMatch = questionPattern.exec(searchableText);
      if (answerMatch) {
        return { id: shopperQuestion.id, found: true, sourceUrl: pageUrl, quote: quoteAroundMatch(searchableText, answerMatch.index, answerMatch[0].length) };
      }
    }
    return { id: shopperQuestion.id, found: false, sourceUrl: null, quote: null };
  });
}

// Builds one scored check: id, status (pass / warn / fail / info), points earned and possible, and facts to show
function buildCheck(checkId, status, pointsEarned, pointsMax, facts = {}) {
  return { id: checkId, status, pointsEarned: roundToOneDecimal(pointsEarned), pointsMax, facts };
}

// Scores the crawler group: "answers" bots share the group's points; training bots are reported but cost no points
function scoreCrawlerGroup(botAccess, groupPoints) {
  const answerBots = botAccess.bots.filter((bot) => bot.role === "answers");
  const trainingBots = botAccess.bots.filter((bot) => bot.role === "training");
  const pointsPerAnswerBot = groupPoints / Math.max(1, answerBots.length);
  const accessPoints = { allowed: 1, blockedProducts: 0.5, blocked: 0, unknown: 0 };
  const answerPoints = answerBots.reduce((pointsSoFar, bot) => pointsSoFar + pointsPerAnswerBot * accessPoints[bot.access], 0);
  const notAllowedAnswerBots = answerBots.filter((bot) => bot.access !== "allowed");
  const notAllowedTrainingBots = trainingBots.filter((bot) => bot.access !== "allowed");
  const isRobotsUnknown = answerBots.length > 0 && answerBots[0].access === "unknown";
  const answerStatus = isRobotsUnknown ? "warn" : notAllowedAnswerBots.length === 0 ? "pass" : notAllowedAnswerBots.length === answerBots.length ? "fail" : "warn";
  return [
    buildCheck("answerBots", answerStatus, answerPoints, groupPoints, {
      blockedTokens: notAllowedAnswerBots.map((bot) => bot.token),
      robotsUnreadable: isRobotsUnknown,
      robotsFound: botAccess.robotsFound,
    }),
    buildCheck("trainingBots", notAllowedTrainingBots.length === 0 ? "pass" : "info", 0, 0, { blockedTokens: notAllowedTrainingBots.map((bot) => bot.token) }),
  ];
}

// Scores the product data group from the sample product page (or fails it when no product page could be found)
function scoreProductDataGroup(sampleProductUrl, productFetch, productPoints) {
  if (sampleProductUrl === null || productFetch === null || !productFetch.ok) {
    const missingFacts = { productUrl: sampleProductUrl, reason: sampleProductUrl === null ? "noProductFound" : "productPageUnreachable" };
    return [
      buildCheck("productSchema", "fail", 0, productPoints.productSchema, missingFacts),
      buildCheck("priceAndStock", "fail", 0, productPoints.priceAndStock),
      buildCheck("imageAndBrand", "fail", 0, productPoints.imageAndBrand),
      buildCheck("readableWithoutJavascript", "fail", 0, productPoints.readableWithoutJavascript),
    ];
  }
  const productData = readProductStructuredData(productFetch.body);
  const hasPriceAndStock = productData.price !== null && productData.hasAvailability;
  const hasPriceOrStock = productData.price !== null || productData.hasAvailability;
  const isReadable = isProductReadableWithoutJavascript(productFetch.body, productData);
  const imageAndBrandStatus = productData.hasImage && productData.hasBrand ? "pass" : productData.hasImage || productData.hasBrand ? "warn" : "fail";
  return [
    buildCheck("productSchema", productData.found ? "pass" : "fail", productData.found ? productPoints.productSchema : 0, productPoints.productSchema, {
      productUrl: productFetch.finalUrl, format: productData.format, productName: productData.name,
    }),
    buildCheck("priceAndStock", hasPriceAndStock ? "pass" : hasPriceOrStock ? "warn" : "fail",
      hasPriceAndStock ? productPoints.priceAndStock : hasPriceOrStock ? productPoints.priceAndStock / 2 : 0, productPoints.priceAndStock, {
        price: productData.price, currency: productData.currency, hasAvailability: productData.hasAvailability,
      }),
    buildCheck("imageAndBrand", imageAndBrandStatus, (productData.hasImage ? 1.5 : 0) + (productData.hasBrand ? 1.5 : 0), productPoints.imageAndBrand, {
      hasImage: productData.hasImage, hasBrand: productData.hasBrand, hasReviews: productData.hasReviews,
    }),
    buildCheck("readableWithoutJavascript", isReadable ? "pass" : "fail", isReadable ? productPoints.readableWithoutJavascript : 0, productPoints.readableWithoutJavascript),
  ];
}

// Scores the store basics group: HTTPS, homepage title and description, organisation data, and a sitemap that lists pages
function scoreStoreBasicsGroup(homepageFetch, sitemapResult, basicsPoints) {
  const homepageHtml = homepageFetch.body;
  const isHttps = homepageFetch.finalUrl.startsWith("https://");
  const hasTitle = /<title[^>]*>\s*\S[\s\S]*?<\/title>/i.test(homepageHtml);
  const hasDescription = /<meta[^>]+name=["']description["'][^>]+content=["']\s*[^"'\s]/i.test(homepageHtml)
    || /<meta[^>]+content=["']\s*[^"'\s][^>]+name=["']description["']/i.test(homepageHtml);
  const hasOrganizationData = extractJsonLdNodes(homepageHtml).some((node) => getSchemaTypes(node).some((type) => ORGANIZATION_SCHEMA_TYPES.includes(type)));
  const sitemapPageCount = sitemapResult.pageUrls.length;
  return [
    buildCheck("https", isHttps ? "pass" : "fail", isHttps ? basicsPoints.https : 0, basicsPoints.https),
    buildCheck("titleAndDescription", hasTitle && hasDescription ? "pass" : hasTitle || hasDescription ? "warn" : "fail",
      (hasTitle ? 2 : 0) + (hasDescription ? 2 : 0), basicsPoints.titleAndDescription, { hasTitle, hasDescription }),
    buildCheck("organizationSchema", hasOrganizationData ? "pass" : "warn", hasOrganizationData ? basicsPoints.organizationSchema : 0, basicsPoints.organizationSchema),
    buildCheck("sitemap", sitemapPageCount > 0 ? "pass" : "fail", sitemapPageCount > 0 ? basicsPoints.sitemap : 0, basicsPoints.sitemap, { pageCount: sitemapPageCount }),
  ];
}

// Turns the shopper-question results into scored checks that share the group's points equally
function scoreShopperQuestionGroup(questionResults, groupPoints) {
  const pointsPerQuestion = groupPoints / Math.max(1, questionResults.length);
  return questionResults.map((questionResult) => buildCheck(
    "question_" + questionResult.id,
    questionResult.found ? "pass" : "fail",
    questionResult.found ? pointsPerQuestion : 0,
    pointsPerQuestion,
    { questionId: questionResult.id, sourceUrl: questionResult.sourceUrl, quote: questionResult.quote },
  ));
}

// Wraps a list of checks as one result group with its total
function buildGroup(groupId, checks) {
  return {
    id: groupId,
    pointsEarned: roundToOneDecimal(checks.reduce((total, check) => total + check.pointsEarned, 0)),
    pointsMax: checks.reduce((total, check) => total + check.pointsMax, 0),
    checks,
  };
}

// Names why the homepage couldn't be read: the store's bot protection refusing us (401/403/429 or a Cloudflare challenge),
// an address that isn't a web address, or a site that didn't answer at all
function getHomepageFailureCode(failedAttempts) {
  if (failedAttempts.some((failedAttempt) => failedAttempt.error === "address_not_allowed")) {
    return "address_not_allowed";
  }
  if (failedAttempts.some((failedAttempt) => BOT_BLOCK_STATUS_CODES.includes(failedAttempt.status) || failedAttempt.headers["cf-mitigated"] !== undefined)) {
    return "store_blocks_checks";
  }
  return "site_unreachable";
}

// Runs every check for one store and returns the full scored report (or { ok: false, error } when the site can't be read)
export async function runAiVisibilityCheck(storeHost) {
  const deadlineTimestamp = Date.now() + CHECK_TIME_BUDGET_SECONDS * 1000;
  const httpsHomepageFetch = await fetchPage(`https://${storeHost}/`, MAX_PAGE_BYTES, deadlineTimestamp);
  const homepageFetch = httpsHomepageFetch.ok ? httpsHomepageFetch : await fetchPage(`http://${storeHost}/`, MAX_PAGE_BYTES, deadlineTimestamp);
  if (!homepageFetch.ok) {
    return { ok: false, error: getHomepageFailureCode([httpsHomepageFetch, homepageFetch]), status: httpsHomepageFetch.status || homepageFetch.status };
  }

  const siteOrigin = new URL(homepageFetch.finalUrl).origin;
  const homepageHtml = homepageFetch.body;
  const isShopify = homepageFetch.headers["x-shopid"] !== undefined || /shopify/i.test(homepageFetch.headers["powered-by"] ?? "")
    || homepageHtml.includes("cdn.shopify.com") || homepageHtml.includes("Shopify.theme");

  const robotsFetch = await fetchPage(siteOrigin + "/robots.txt", MAX_ROBOTS_BYTES, deadlineTimestamp);
  const robotsSitemapUrls = robotsFetch.ok ? parseRobotsTxt(robotsFetch.body).sitemapUrls : [];
  const sitemapResult = await collectSitemapUrls(siteOrigin, robotsSitemapUrls, deadlineTimestamp);

  const candidateProductUrls = await findCandidateProductUrls(siteOrigin, isShopify, sitemapResult.pageUrls, homepageHtml, homepageFetch.finalUrl, deadlineTimestamp);
  const { url: sampleProductUrl, fetch: productFetch } = await fetchBestProductPage(candidateProductUrls, deadlineTimestamp);
  const productPath = sampleProductUrl !== null ? getPath(sampleProductUrl) || "/" : null;
  const botAccess = checkAiBotAccess(robotsFetch, productPath);

  // The pages a shopper's question could be answered from: homepage, policy/FAQ pages, the contact page and the product page
  const readablePages = new Map([[homepageFetch.finalUrl, { text: extractReadableText(homepageHtml), linkTargets: extractLinkTargets(homepageHtml).join(" ") }]]);
  const linkedPages = findPolicyAndContactLinks(homepageHtml, homepageFetch.finalUrl, siteOrigin, isShopify);
  let pagesNotReadInTime = 0;
  for (const linkedPageUrl of [...linkedPages.policyLinks, linkedPages.contactLink].filter(Boolean)) {
    const linkedPageFetch = await fetchPage(linkedPageUrl, MAX_PAGE_BYTES, deadlineTimestamp);
    if (linkedPageFetch.error === "time_budget_used") {
      pagesNotReadInTime++;
    }
    if (linkedPageFetch.ok) {
      readablePages.set(linkedPageFetch.finalUrl, { text: extractReadableText(linkedPageFetch.body), linkTargets: extractLinkTargets(linkedPageFetch.body).join(" ") });
    }
  }
  if (productFetch !== null && productFetch.ok) {
    readablePages.set(productFetch.finalUrl, { text: extractReadableText(productFetch.body), linkTargets: "" });
  }

  const groups = [
    buildGroup("crawlers", scoreCrawlerGroup(botAccess, visibilitySettings.groupPoints.crawlers)),
    buildGroup("productData", scoreProductDataGroup(sampleProductUrl, productFetch, visibilitySettings.productDataPoints)),
    buildGroup("storeBasics", scoreStoreBasicsGroup(homepageFetch, sitemapResult, visibilitySettings.storeBasicsPoints)),
    buildGroup("shopperQuestions", scoreShopperQuestionGroup(checkShopperQuestionCoverage(readablePages), visibilitySettings.groupPoints.shopperQuestions)),
  ];

  return {
    ok: true,
    storeHost,
    siteOrigin,
    platform: isShopify ? "shopify" : "other",
    checkedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
    score: Math.round(groups.reduce((total, group) => total + group.pointsEarned, 0)),
    groups,
    bots: botAccess.bots,
    pagesRead: [...readablePages.keys()],
    pagesNotReadInTime,
  };
}
