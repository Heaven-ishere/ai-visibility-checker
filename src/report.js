// Turns a check result into readable text (terminal) or Markdown (GitHub job summary), using the labels and fixes in
// ../data/check-texts.json (the same words as the checker page on krunk.ai).

import { readFileSync } from "node:fs";
import { visibilitySettings } from "./checks.js";

export const checkTexts = JSON.parse(readFileSync(new URL("../data/check-texts.json", import.meta.url), "utf8"));

// Returns the score band label for a score ("Easy for AI to read", …)
export function getScoreBandLabel(score) {
  return visibilitySettings.scoreBands.find((scoreBand) => score >= scoreBand.minScore)?.label ?? "";
}

// Returns the label and fix text for one check (shopper questions are looked up by their question id)
function getCheckText(check) {
  const questionId = check.facts?.questionId;
  return (questionId ? checkTexts.shopperQuestions[questionId] : checkTexts.checks[check.id]) ?? {};
}

// Describes the facts behind one check in a few words (blocked bots, product page checked, quote found), or "" when there is nothing to add
function describeCheckFacts(check) {
  const checkFacts = check.facts ?? {};
  const factParts = [];
  if (checkFacts.blockedTokens?.length) {
    factParts.push("blocked: " + checkFacts.blockedTokens.join(", "));
  }
  if (checkFacts.productUrl) {
    factParts.push("product page checked: " + checkFacts.productUrl);
  }
  if (checkFacts.quote && checkFacts.quote.replace(/[ …]/g, "") !== "") {
    factParts.push(`found on ${checkFacts.sourceUrl ?? "the site"}: "${checkFacts.quote}"`);
  }
  return factParts.join("; ");
}

// Turns a failed check ({ ok: false, error }) into one readable sentence
export function describeCheckError(failedResult) {
  return checkTexts.errors[failedResult.error] ?? checkTexts.errors.check_failed;
}

// Formats a report as plain text (asMarkdown = false) or Markdown with a results table per group (asMarkdown = true)
export function formatReport(report, asMarkdown = false) {
  const platformName = report.platform === "shopify" ? "Shopify store" : "website";
  const reportLines = [
    asMarkdown
      ? `### AI visibility: ${report.storeHost} scores ${report.score}/100 (${getScoreBandLabel(report.score)})`
      : `AI visibility report for ${report.storeHost} (${platformName}): ${report.score}/100, ${getScoreBandLabel(report.score)}. Checked ${report.checkedAt}.`,
  ];
  for (const group of report.groups) {
    reportLines.push("", `${asMarkdown ? "####" : "##"} ${checkTexts.groupTitles[group.id] ?? group.id} (${group.pointsEarned}/${group.pointsMax} points)`);
    for (const check of group.checks) {
      const checkText = getCheckText(check);
      const factsSummary = describeCheckFacts(check);
      const needsFix = !["pass", "info"].includes(check.status) && checkText.fix;
      reportLines.push(`- [${check.status.toUpperCase()}] ${checkText.label ?? check.id} (${check.pointsEarned}/${check.pointsMax})${factsSummary ? ` — ${factsSummary}` : ""}`);
      if (needsFix) {
        reportLines.push(`  Fix: ${checkText.fix}`);
      }
    }
  }
  if (report.pagesNotReadInTime) {
    reportLines.push("", "Some linked pages took too long to load and were not read, so a few answers may be missing.");
  }
  reportLines.push("", `Same checks as the free web version: ${checkTexts.checkerPageUrl}`);
  return reportLines.join("\n");
}
