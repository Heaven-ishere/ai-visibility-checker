# Study data: 50 Indian D2C stores, December 2026

Totals from the study [We checked 50 Indian D2C stores: can ChatGPT read them?](https://krunk.ai/resources/indian-d2c-stores-ai-visibility-study/).
50 widely covered Indian D2C brands that sell on their own websites, across 12 sectors, were run through this checker once each
between 9 and 11 December 2026. 3 stores blocked the check, so the results cover 47.

Store names and individual scores are not published. Any store can check itself with this tool or the
[free web checker](https://krunk.ai/tools/ai-visibility-checker/).

| File | What it holds |
|---|---|
| `summary.csv` | Stores attempted and checked, sectors, score median, mean, minimum and maximum, Shopify vs other platforms |
| `check-results.csv` | For each check: how many stores passed, got a warning or failed, and the pass rate |
| `score-bands.csv` | How many stores scored 90-100, 80-89, 55-79 and 0-54 |

Check ids match `data/check-texts.json` (labels and fixes) and the `id` fields in the checker's JSON output.
`trainingBots` "info" means the store blocks at least one AI training bot (such as GPTBot); it costs no points.

Licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): reuse freely, with credit to Krunk.ai and a link to the study.
