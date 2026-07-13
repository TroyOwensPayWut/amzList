import fs from "node:fs/promises"

import type { BrowserContext, Page } from "playwright"

import { openAuthenticatedAmazonPage } from "./amazon.js"
import { createContext, ensureLoggedIn } from "./shopify.js"
import type { AppConfig } from "./types.js"

/**
 * One logged-in browsing session: the Shopify admin page and the Amazon Seller
 * Central page, plus the ability to open more tabs (e.g. Amazon's "Sell this
 * product" popup). The CLI backs this with a real Chrome window; the Electron
 * app backs it with tabs embedded in the app window (driven over CDP).
 */
export type BrowserSession = {
  context: BrowserContext
  shopifyPage: Page
  amazonPage: Page
  newPage(label?: string): Promise<Page>
  close(): Promise<void>
}

export type OpenSession = (config: AppConfig) => Promise<BrowserSession>

/** CLI default: launch a real Chrome window logged into Shopify + Amazon. */
export const launchChromeSession: OpenSession = async (config) => {
  await fs.mkdir(config.profileDir, { recursive: true })
  const context = await createContext(config)

  try {
    const shopifyPage = context.pages()[0] ?? (await context.newPage())
    await ensureLoggedIn(shopifyPage, config)
    const amazonPage = await openAuthenticatedAmazonPage(context, config)

    return {
      context,
      shopifyPage,
      amazonPage,
      newPage: () => context.newPage(),
      close: () => context.close(),
    }
  } catch (error) {
    await context.close()
    throw error
  }
}
