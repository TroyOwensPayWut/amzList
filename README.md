# amzList

macOS app for tagging Shopify products against Amazon Seller Central. The automation drives the app's own embedded browser tabs — no separate Chrome window.

## Mac app (for non-technical users)

Build the `.dmg` with `pnpm dist:mac` (output in `release/`), drag **amzList** to Applications, and open it.

The app is not notarized by Apple, so the first launch is blocked: open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to amzList. This is needed once.

In the app (all pages open as tabs inside the window — no separate browser):

1. Click **Log in (Shopify + Amazon)** the first time (complete login + 2FA in the Shopify and Amazon tabs; the sessions are remembered).
2. Drop CSV files onto the window (or **Add CSV files…**), then **Start run**. For each product that needs a decision, the prompt row shows the barcode with one button per tag and a field for a custom tag.

Inputs are stored in `~/Documents/amzList/inputs`; results land in `~/Downloads/amzList`.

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
- `pnpm typecheck` - type-check the sources

## How it works

For every CSV row with a barcode, the app evaluates these rules in order and stops at the first match:

1. Shopify product already has any `AMZ` tag - skip
2. CSV status contains `Not in Amazon` - add `amz not listed`
3. Shopify category contains `clothing`, `shoes`, or `pants` - add `amz do not list`
4. Amazon Seller Central returns zero results - add `amz not listed`
5. Amazon Seller Central returns results - operator picks the tag

Config (store domain, tag names, timeouts, Amazon URL) lives in `src/config.ts`.
