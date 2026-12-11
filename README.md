# AI visibility checker for online stores

Checks whether AI assistants (ChatGPT, Claude, Perplexity, Google AI Overviews and Copilot) can read an online store,
and what to fix when they can't. It scores a store out of 100 and gives a fix for every gap.

It is the open-source version of the free [Krunk.ai AI visibility checker](https://krunk.ai/tools/ai-visibility-checker/):
the same checks, the same scoring and the same advice, as a command-line tool and a GitHub Action.
No dependencies, no API key, nothing sent anywhere except requests to the store you check.

## What it checks

| Group | Points | What it looks at |
|---|---|---|
| Can AI bots get in? | 30 | Whether robots.txt lets in the bots that fetch pages for live answers: OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Googlebot and Bingbot. Training bots (GPTBot, ClaudeBot, Google-Extended) are reported but cost no points: blocking them is a fair choice. |
| Can AI read your products? | 25 | On a sample product page: Product structured data (JSON-LD or microdata), price and stock, image and brand, and whether the name and price are in the HTML without JavaScript. |
| Store basics | 15 | HTTPS, homepage title and meta description, Organization structured data, and a sitemap that lists pages. |
| Can AI answer your shoppers' questions? | 30 | Whether the store's own pages answer: cash on delivery, delivery time in days, return window in days, exchanges, shipping cost, and contact details (WhatsApp, phone or email). |

Score bands: 80 and above "Easy for AI to read", 55 to 79 "Partly visible to AI", below 55 "Hard for AI to read".
The bot list, shopper-question patterns and points are in [`data/settings.json`](data/settings.json).

## Use it from the command line

Needs Node.js 20 or newer.

```bash
git clone https://github.com/Heaven-ishere/ai-visibility-checker.git
cd ai-visibility-checker
node bin/ai-visibility-check.js yourstore.com
```

Options:

```bash
node bin/ai-visibility-check.js yourstore.com --json            # full result as JSON
node bin/ai-visibility-check.js storeA.com storeB.in            # several stores, one after another
node bin/ai-visibility-check.js yourstore.com --min-score 80    # exit code 1 if the score is below 80
```

Example output (shortened):

```text
AI visibility report for yourstore.com (Shopify store): 84/100, Easy for AI to read.

## Can AI bots get in? (30/30 points)
- [PASS] AI search and answer bots allowed (30/30)

## Can AI answer your shoppers' questions? (20/30 points)
- [FAIL] Can I return it, and within how many days? (0/5)
  Fix: State your return window in days (for example "7-day easy returns") and how to start a return. ...
```

## Use it as a GitHub Action

Check your store on a schedule (or after every theme deploy) and fail the run when the score drops:

```yaml
name: AI visibility
on:
  schedule:
    - cron: "30 3 * * 1"   # every Monday
  workflow_dispatch:

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: Heaven-ishere/ai-visibility-checker@v1
        id: visibility
        with:
          store: yourstore.com
          min-score: 80
      - run: echo "Score ${{ steps.visibility.outputs.score }}"
```

The report appears in the run's summary page.

## What it can't see

- It reads pages the way a crawler that doesn't run JavaScript does. Text that only appears in pop-ups, chat widgets or images counts as missing, because many AI crawlers miss it too.
- It reads the homepage, robots.txt, the sitemap, one or two product pages and up to six policy, FAQ and contact pages linked from the homepage. An answer that only sits deeper in the site is reported as missing.
- It finds answers by pattern (for example "7-day returns" or "delivered in 3-5 days"). Unusual wording can be missed.
- A firewall that blocks unknown bots (for example Cloudflare bot protection) may also block this check. The tool says so when it happens; it may mean AI assistants are being turned away the same way.
- A good score means AI can read the store. It does not guarantee that an assistant will recommend it.

## Study data

[`data/study-2026-12-indian-d2c/`](data/study-2026-12-indian-d2c/) holds the totals from our December 2026 study of 50 Indian D2C stores
(no store names or individual scores): [read the study](https://krunk.ai/resources/indian-d2c-stores-ai-visibility-study/).

## Run the tests

```bash
npm test
```

## About

Made by [Krunk.ai](https://krunk.ai/), which builds AI sales agents for WhatsApp, Instagram and websites for D2C brands in India.
Issues and pull requests are welcome. Code: MIT licence. Study data: CC BY 4.0.
