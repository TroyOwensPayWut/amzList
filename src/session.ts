import type { BrowserContext, Page } from "playwright"

import type { AppConfig } from "./types.js"

/**
 * One logged-in browsing session: the Shopify admin page and the Amazon Seller
 * Central page, plus the ability to open more tabs (e.g. Amazon's "Sell this
 * product" popup). The Electron app backs this with tabs embedded in the app
 * window (its own Chromium, driven over CDP — see electron/main.js).
 */
export type BrowserSession = {
  context: BrowserContext
  shopifyPage: Page
  amazonPage: Page
  newPage(label?: string): Promise<Page>
  close(): Promise<void>
}

export type OpenSession = (config: AppConfig) => Promise<BrowserSession>
