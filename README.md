# Shopify Amazon Not Listed Tagger

This script opens Shopify Admin in a persistent Playwright browser profile, lets you log in manually once, reads CSV files from the `inputs/` directory, and applies Shopify product tags based on CSV status and Shopify category rules.

It does not automate the Shopify login form. That was intentionally removed because Shopify CAPTCHA and bot checks can get stuck in a loop during scripted login attempts. Instead, you complete the login yourself in a real browser window one time, and the script reuses that saved browser profile after that.

## What it does

- reads CSV input files from `inputs/`
- evaluates every row that has a barcode
- reuses a dedicated local browser profile for Shopify auth
- uses a one-time manual login flow to avoid CAPTCHA loops
- searches products by barcode
- waits for Shopify search loading states to finish before reading matches
- opens the matching product when exactly one match is found
- adds `amz not listed` when the CSV status contains `Not in Amazon`
- otherwise checks the Shopify product category and adds `amz do not list` when the category contains `clothing`, `shoes`, or `pants`
- writes a combined filtered copy of the remaining rows to `output/processedProducts/ProcessedProducts.csv`
- removes rows from that processed file when the row has no barcode or the product qualifies for a tag, including dry-run matches, newly tagged products, and products that already had the matching tag
- writes run logs to `output/logs/results-<timestamp>.tsv`
- saves failure screenshots to `output/logs/screenshots/`

## Setup

1. Install dependencies:

```bash
pnpm install
pnpm exec playwright install chromium
```

2. Copy the env template and fill in your Shopify store domain:

```bash
cp .env.example .env
```

Required values:

- `SHOPIFY_STORE_DOMAIN` - example: `your-store.myshopify.com`

Optional values:

- `SHOPIFY_NOT_LISTED_TAG_NAME` - defaults to `amz not listed`
- `SHOPIFY_DO_NOT_LIST_TAG_NAME` - defaults to `amz do not list`
- `SHOPIFY_LOGIN_TIMEOUT_MS` - defaults to `180000`
- `SHOPIFY_BROWSER_CHANNEL` - set to `chrome` or `msedge`; `chrome` is recommended to look more like a normal browser session
- `AMAZON_SELLER_CENTRAL_URL` - defaults to `https://sellercentral.amazon.com`; use a regional URL such as `https://sellercentral.amazon.co.uk` if needed
- `AMAZON_LOGIN_TIMEOUT_MS` - defaults to `180000`

## Usage

Seed the Shopify and Amazon Seller Central sessions first:

```bash
pnpm auth
```

That opens a single browser window with two tabs that share the saved profile in `.auth/profile`: tab 1 is Shopify and tab 2 is Amazon Seller Central. Complete the login and any 2FA in each tab, wait until the authenticated dashboard loads, and the sessions will be reused on later runs.

> If you ran an older version that used `.auth/amazon-profile`, that directory is obsolete. Delete it and re-run `pnpm auth` once to populate the unified profile.

## Login flow

1. Run `pnpm auth`
2. A browser window opens with the Shopify tab active, using the local profile in `.auth/profile`
3. Log in manually on the Shopify tab and complete any CAPTCHA, email code, or 2FA challenge yourself
4. Wait until you land on the Shopify products page; the script then opens a second tab to Amazon Seller Central
5. Log in manually on the Seller Central tab and complete any 2FA / OTP challenge; if you have multiple accounts, finish the account picker until you reach the Seller Central home page
6. The script closes the window after both sessions are authenticated

After that, the saved profile is reused for `pnpm dry-run` and `pnpm start`, so the script should not need to log in again unless Shopify or Amazon expires the session.

Put one or more `.csv` files into `inputs/`.

Dry run first:

```bash
pnpm dry-run
```

Real run:

```bash
pnpm start
```

## Tagging rules

The script evaluates each barcode in this order:

1. If the CSV status contains `Not in Amazon`, it adds `amz not listed` and does not check the product category
2. Otherwise, it reads the Shopify product category
3. If the category contains `clothing`, `shoes`, or `pants`, it adds `amz do not list`
4. Otherwise, it skips the product and records the reason in the output report

After the run finishes, the script writes `output/processedProducts/ProcessedProducts.csv`, which keeps only rows with a barcode that did not qualify for one of the tagging rules across all successfully processed input files from that batch.

Useful flags:

- `--headless` - run without opening the browser window
- `--auth-only` - only open the Shopify and Amazon Seller Central tabs and save the authenticated session
- `--slow-mo 500` - slow down each browser action to make the flow easier to watch

## Notes

- The script automates Shopify admin navigation and tagging, but not credential entry.
- This manual-login-first setup is the main fix for the CAPTCHA loop issue.
- CSV `Not in Amazon` status always takes priority over the category-based rule.
- Successfully processed CSV files are moved from `inputs/` to `inputs/archive/` after the run.
- Failed CSV files remain in `inputs/` so they can be retried.
- Rows without a barcode are omitted from the processed file.
- Rows are removed from the processed file whenever they qualify for one of the tagging rules, even if Shopify already had the matching tag.
- Shopify may still ask for 2FA or an email code. The script waits up to `SHOPIFY_LOGIN_TIMEOUT_MS` for you to complete that step in the browser.
- The authenticated browser profile is stored in `.auth/profile` and is shared by both Shopify and Amazon Seller Central, so later runs can usually skip the login prompts entirely.
- Avoid `--headless` until you have already completed the one-time manual login.
- The product search and tag selectors are written to be resilient, but Shopify UI changes can still require small selector tweaks in `src/shopify.ts`.
