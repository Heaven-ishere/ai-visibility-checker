// GitHub Action entry: checks the store named in the "store" input, writes the report to the job summary,
// sets the "score" output, and fails the step when the score is below "min-score" (if given).

import { appendFileSync } from "node:fs";
import { formatReport, describeCheckError } from "../src/report.js";
import { normaliseStoreHost, runAiVisibilityCheck } from "../src/checks.js";

// Reads an action input the way GitHub passes it (INPUT_<NAME> environment variable), or "" when missing
function readActionInput(inputName) {
  return (process.env[`INPUT_${inputName.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}

// Appends text to a file GitHub gives the step (job summary or outputs), when that file exists
function appendToGithubFile(environmentName, text) {
  if (process.env[environmentName]) {
    appendFileSync(process.env[environmentName], text + "\n");
  }
}

// Runs the check and reports the result to GitHub
async function main() {
  const storeAddress = readActionInput("store");
  const minimumScoreInput = readActionInput("min-score");
  const storeHost = normaliseStoreHost(storeAddress);
  const checkResult = storeHost === null ? { ok: false, error: "invalid_url" } : await runAiVisibilityCheck(storeHost);

  if (!checkResult.ok) {
    const errorText = `${storeAddress}: ${describeCheckError(checkResult)}`;
    appendToGithubFile("GITHUB_STEP_SUMMARY", `### AI visibility check could not run\n\n${errorText}`);
    console.log(`::error::${errorText}`);
    process.exitCode = 1;
    return;
  }
  console.log(formatReport(checkResult));
  appendToGithubFile("GITHUB_STEP_SUMMARY", formatReport(checkResult, true));
  appendToGithubFile("GITHUB_OUTPUT", `score=${checkResult.score}`);

  const minimumScore = minimumScoreInput === "" ? null : Number(minimumScoreInput);
  if (minimumScore !== null && checkResult.score < minimumScore) {
    console.log(`::error::${checkResult.storeHost} scored ${checkResult.score}/100, below the minimum of ${minimumScore}.`);
    process.exitCode = 1;
  }
}

main();
