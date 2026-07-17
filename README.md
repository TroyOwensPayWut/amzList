# amzList

macOS app for tagging Shopify products against Amazon Seller Central. The automation drives the app's own embedded browser tabs — no separate Chrome window.

## Mac app (for non-technical users)

Build the `.dmg` with `pnpm dist:mac` (output in `release/`), drag **amzList** to Applications, and open it.

The app is not notarized by Apple, so the first launch is blocked: open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to amzList. This is needed once.

In the app (all pages open as tabs inside the window — no separate browser):

1. Click **Log in (Shopify + Amazon)** the first time (complete login + 2FA in the Shopify and Amazon tabs; the sessions are remembered).
2. Drop CSV files onto the window (or **Add CSV files…**), then **Start run**. For each product that needs a decision, the prompt row shows the barcode with one button per tag and a field for a custom tag.

The app keeps imported CSV copies and run files in its private application data; it leaves files created by older versions under Documents and Downloads untouched. Imported files with matching names remain separate.

After a fully or partially successful run, choose where to save `ProcessedProducts.csv`. Canceling the Save dialog requires confirmation before the export is discarded. Saving or confirming discard removes the private source copies and staged export. If the app exits before that decision, it offers the staged export again at the next launch.

If a run fails, the app removes its private source copies and retains only the latest failure evidence. Use **Reveal diagnostics** to open it.

## Running from source

```sh
pnpm install
pnpm ui
```

Log in to Shopify and Amazon inside the app the first time; the sessions are remembered in the app's own profile.

## Commands

- `pnpm ui` - build and open the app
- `pnpm dist:mac` - build the `.dmg` (output in `release/`)
- `pnpm dist:win` - build the Windows installer
- `pnpm test` - test private storage lifecycle behavior
- `pnpm typecheck` - type-check the sources

## How it works

For every CSV row with a barcode, the app evaluates these rules in order and stops at the first match:

1. Shopify product already has any `AMZ` tag - skip
2. CSV status contains `Not in Amazon` - add `amz not listed`
3. Shopify category contains `clothing`, `shoes`, or `pants` - add `amz do not list`
4. Amazon Seller Central returns zero results - add `amz not listed`
5. Amazon Seller Central returns results - operator picks the tag

Config (store domain, tag names, timeouts, Amazon URL) lives in `src/config.ts`.
