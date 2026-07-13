# amzList — Shopify Amazon Tagger

macOS app that opens Shopify Admin and Amazon Seller Central as tabs inside its own window, lets you log in manually once, reads CSV files, and tags Shopify products based on the CSV row, the Shopify product category, the Amazon Seller Central search result, and an interactive operator prompt.

It does not automate the Shopify or Amazon login forms. That is intentional because both providers' CAPTCHA and bot checks can get stuck in a loop during scripted login attempts. Instead, you complete each login yourself in the app's tabs one time, and the app reuses the saved session after that.

## What it does

For every row that has a barcode, the app:

- searches Shopify by barcode, retrying with up to three leading zeros if the first lookup misses
- skips the row if the matching Shopify product already has any tag starting with `AMZ`
- if the CSV status contains `Not in Amazon`, adds the `amz not listed` tag and moves on
- otherwise reads the Shopify product category and adds `amz do not list` when the category contains `clothing`, `shoes`, or `pants`
- if the row was not auto-tagged by the rules above and the product page is open, runs the same barcode through Amazon Seller Central
  - if Amazon returns zero results, auto-adds the `amz not listed` tag
  - if Amazon returns results, prompts the operator to choose a tag (or skip)
- writes a combined filtered copy of the remaining rows to `ProcessedProducts.csv`
- removes a row from that processed file when the row has no barcode or the product qualified for any tag (including dry-run matches, newly tagged products, and products that already had a matching tag)
- writes run logs to `logs/results-<timestamp>.tsv`
- saves failure screenshots to `logs/screenshots/`

## Mac app

Build the downloadable app:

```bash
pnpm dist:mac
```

The signed-ad-hoc universal `.dmg` lands in `release/`. To install:

1. Open the `.dmg` and drag **amzList** to Applications.
2. First launch is blocked by macOS ("cannot verify the developer").
3. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** (once).

In the app: **Log in (Shopify + Amazon)** once (complete login + 2FA in the Shopify and Amazon tabs; the sessions are remembered), drop CSV files onto the window (or **Add CSV files…**), tick **Dry run** to preview, then **Start run**. When a product needs an operator decision, the prompt row shows the barcode with one button per tag and a field for a custom tag. Inputs are stored in `~/Documents/amzList/inputs`; results land in `~/Downloads/amzList`.

The automation drives the app's own embedded browser tabs — no separate Chrome window or install is needed.

## Running from source

```bash
pnpm install
pnpm ui
```

Configuration lives as constants at the top of `src/config.ts`. Edit it directly to change the Shopify store domain, tag names, login timeouts, or Amazon Seller Central URL:

- `SHOPIFY_STORE_DOMAIN` - example: `your-store.myshopify.com`
- `SHOPIFY_NOT_LISTED_TAG_NAME` - default `amz not listed`
- `SHOPIFY_DO_NOT_LIST_TAG_NAME` - default `amz do not list`
- `SHOPIFY_LOGIN_TIMEOUT_MS` / `AMAZON_LOGIN_TIMEOUT_MS` - default `180000`
- `AMAZON_SELLER_CENTRAL_URL` - default `https://sellercentral.amazon.com`; use a regional URL such as `https://sellercentral.amazon.co.uk` if needed

CSV format: the first column must be the barcode; remaining columns are joined into the row status (the `Not in Amazon` check looks at this combined text).

## Operator prompt

When the auto-rules do not apply and Amazon Seller Central returns at least one match, the app shows the barcode with these choices:

```
1) Skip (keep in CSV, no tag)
2) amz not listed
3) amz do not list
4) AMZF: MM-DD-YYYY   (today's date)
5) AMZ wrong pack size
6) amz not worth listing
7) Type your own tag
```

Pick **Skip** to leave the row in `ProcessedProducts.csv` without changing Shopify, enter any custom tag, or click an option to apply that tag to the open Shopify product. Dry runs report what they would have done without saving.

## Tagging precedence

Per row, the app evaluates in this order and stops at the first match:

1. Shopify product already has any `AMZ` tag - skip, mark `already_tagged`
2. CSV status contains `Not in Amazon` - add `amz not listed`
3. Shopify category contains `clothing`, `shoes`, or `pants` - add `amz do not list`
4. Amazon Seller Central returns zero results - auto-add `amz not listed`
5. Amazon Seller Central returns results - operator prompt decides

## Notes

- The app automates Shopify and Amazon admin navigation, but never credential entry.
- The manual-login-first setup is the main fix for the CAPTCHA loop issue.
- Login sessions persist in the app's own data folder (Electron `userData`).
- Successfully processed CSV files are moved from the inputs folder to `inputs/archive/` after the run; failed files stay for retry.
- Rows without a barcode are omitted from `ProcessedProducts.csv`. Rows are also removed whenever they qualify for any tag, even if Shopify already had it.
- Shopify or Amazon may still ask for 2FA or an email code; the app waits up to the configured login timeout for you to finish.
- The product search and tag selectors are written to be resilient, but Shopify UI changes can still require small selector tweaks in `src/shopify.ts`. Amazon search lives in `src/amazon.ts`.
