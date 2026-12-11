// Fetches web pages for the checker: http/https only, redirects followed by hand (so every hop is recorded),
// a time budget shared by the whole check, and a size cap so a huge page can't stall it.

const MAX_REDIRECTS = 4;
const MAX_SECONDS_PER_REQUEST = 7;
export const CHECKER_USER_AGENT =
  "Mozilla/5.0 (compatible; KrunkVisibilityChecker/1.0; +https://krunk.ai/tools/ai-visibility-checker/)";

// Turns a link found on a page (absolute, protocol-relative, root-relative or relative) into an absolute URL
export function resolveUrlAgainstPage(pageUrl, link) {
  const decodedLink = decodeHtmlEntities(String(link)).trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(decodedLink)) {
    return decodedLink;
  }
  try {
    return new URL(decodedLink, pageUrl).href;
  } catch {
    return decodedLink;
  }
}

// Decodes the HTML entities that matter for text and links (&amp; &quot; &#39; &#x27; &nbsp; &rsquo; …)
export function decodeHtmlEntities(text) {
  const namedEntities = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
    ndash: "–", mdash: "—", hellip: "…", rarr: "→", copy: "©", reg: "®", trade: "™", rupee: "₹", bull: "•",
  };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, entityName) => {
    if (entityName[0] === "#") {
      const codePoint = entityName[1].toLowerCase() === "x" ? parseInt(entityName.slice(2), 16) : parseInt(entityName.slice(1), 10);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
    }
    return namedEntities[entityName.toLowerCase()] ?? entity;
  });
}

// Reads a response body as UTF-8 text, stopping once maxBytes have arrived
async function readBodyUpTo(response, maxBytes) {
  if (!response.body) {
    return "";
  }
  const bodyReader = response.body.getReader();
  const receivedChunks = [];
  let receivedBytes = 0;
  while (receivedBytes < maxBytes) {
    const { done, value } = await bodyReader.read();
    if (done) {
      break;
    }
    receivedChunks.push(value);
    receivedBytes += value.length;
  }
  await bodyReader.cancel().catch(() => {});
  const bodyBytes = Buffer.concat(receivedChunks).subarray(0, maxBytes);
  return new TextDecoder("utf-8").decode(bodyBytes);
}

// Builds a failed-fetch result in the same shape as a successful one
function buildFailedFetch(url, error, status = 0, headers = {}) {
  return { ok: false, status, finalUrl: url, headers, body: "", error };
}

// Fetches one URL (GET), following up to 4 redirects, and stops reading after maxBytes.
// Returns { ok, status, finalUrl, headers (lower-case name -> value), body, error }.
export async function fetchPage(url, maxBytes, deadlineTimestamp) {
  let currentUrl = url;
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
    const secondsLeft = (deadlineTimestamp - Date.now()) / 1000;
    if (secondsLeft < 1) {
      return buildFailedFetch(currentUrl, "time_budget_used");
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(currentUrl);
    } catch {
      return buildFailedFetch(currentUrl, "address_not_allowed");
    }
    if (!["http:", "https:"].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      return buildFailedFetch(currentUrl, "address_not_allowed");
    }

    let response;
    try {
      response = await fetch(currentUrl, {
        redirect: "manual",
        signal: AbortSignal.timeout(Math.max(1, Math.min(MAX_SECONDS_PER_REQUEST, Math.floor(secondsLeft))) * 1000),
        headers: {
          "User-Agent": CHECKER_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.5",
          "Accept-Language": "en-IN,en;q=0.9",
        },
      });
    } catch {
      return buildFailedFetch(currentUrl, "fetch_failed");
    }
    const responseHeaders = Object.fromEntries([...response.headers].map(([name, value]) => [name.toLowerCase(), value]));

    if (response.status >= 300 && response.status < 400 && responseHeaders.location) {
      await response.body?.cancel().catch(() => {});
      currentUrl = resolveUrlAgainstPage(currentUrl, responseHeaders.location);
      continue;
    }
    let responseBody;
    try {
      responseBody = await readBodyUpTo(response, maxBytes);
    } catch {
      return buildFailedFetch(currentUrl, "fetch_failed", response.status, responseHeaders);
    }
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      finalUrl: currentUrl,
      headers: responseHeaders,
      body: responseBody,
      error: null,
    };
  }
  return buildFailedFetch(currentUrl, "too_many_redirects");
}
