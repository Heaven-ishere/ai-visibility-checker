#!/usr/bin/env node
// Command line: checks one or more stores and prints a readable report (or JSON with --json).
// Exits with code 1 when a store scores below --min-score, or when a store can't be checked.

import { formatReport, describeCheckError } from "../src/report.js";
import { normaliseStoreHost, runAiVisibilityCheck } from "../src/checks.js";

const USAGE = `Usage: ai-visibility-check <store> [<store> …] [--json] [--min-score <0-100>]

  <store>          a store address, e.g. yourstore.com or https://www.yourstore.com
  --json           print the full result as JSON instead of text
  --min-score N    exit with code 1 if any store scores below N (useful in CI)

Example: ai-visibility-check yourstore.com --min-score 80`;

// Reads the command-line arguments into { storeAddresses, printJson, minimumScore }, or null when they are invalid
function readArguments(commandLineArguments) {
  const parsedArguments = { storeAddresses: [], printJson: false, minimumScore: null };
  for (let argumentIndex = 0; argumentIndex < commandLineArguments.length; argumentIndex++) {
    const argument = commandLineArguments[argumentIndex];
    if (argument === "--json") {
      parsedArguments.printJson = true;
    } else if (argument === "--min-score") {
      parsedArguments.minimumScore = Number(commandLineArguments[++argumentIndex]);
      if (!Number.isInteger(parsedArguments.minimumScore) || parsedArguments.minimumScore < 0 || parsedArguments.minimumScore > 100) {
        return null;
      }
    } else if (argument === "--help" || argument === "-h" || argument.startsWith("--")) {
      return null;
    } else {
      parsedArguments.storeAddresses.push(argument);
    }
  }
  return parsedArguments.storeAddresses.length > 0 ? parsedArguments : null;
}

// Runs the checks one store at a time, prints the results and sets the exit code
async function main() {
  const parsedArguments = readArguments(process.argv.slice(2));
  if (parsedArguments === null) {
    console.log(USAGE);
    process.exitCode = 2;
    return;
  }
  const allResults = [];
  for (const storeAddress of parsedArguments.storeAddresses) {
    const storeHost = normaliseStoreHost(storeAddress);
    const checkResult = storeHost === null ? { ok: false, error: "invalid_url", storeAddress } : await runAiVisibilityCheck(storeHost);
    allResults.push(checkResult);
    if (!parsedArguments.printJson) {
      console.log(checkResult.ok ? formatReport(checkResult) : `${storeAddress}: ${describeCheckError(checkResult)}`);
      console.log("");
    }
  }
  if (parsedArguments.printJson) {
    console.log(JSON.stringify(allResults.length === 1 ? allResults[0] : allResults, null, 2));
  }
  const hasFailure = allResults.some((checkResult) => !checkResult.ok
    || (parsedArguments.minimumScore !== null && checkResult.score < parsedArguments.minimumScore));
  process.exitCode = hasFailure ? 1 : 0;
}

main();
