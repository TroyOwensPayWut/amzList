import fs from "node:fs/promises"

import { chromium, type Page } from "playwright"

import type { AppConfig } from "./types.js"

/** Opens Amazon Seller Central and lets the user complete a one-time manual login. */
export const initializeAmazonSession = async (config: AppConfig) => {
  await fs.mkdir(config.amazonProfileDir, { recursive: true })

  const context = await chromium.launchPersistentContext(config.amazonProfileDir, {
    channel: config.browserChannel,
    headless: false,
    slowMo: config.slowMoMs,
    viewport: { width: 1440, height: 960 },
    args: ["--disable-blink-features=AutomationControlled"],
  })

  await context.addInitScript("window.__name = function(fn) { return fn; };")

  try {
    const page = context.pages()[0] ?? (await context.newPage())
    await ensureSellerCentralLoggedIn(page, config)
  } finally {
    await context.close()
  }
}

/** Navigates to Seller Central and waits for an authenticated dashboard. */
const ensureSellerCentralLoggedIn = async (page: Page, config: AppConfig) => {
  await page.goto(config.amazonSellerCentralUrl, { waitUntil: "domcontentloaded" })

  if (await isSellerCentralAuthenticated(page)) {
    return
  }

  console.log(
    "Complete the Amazon Seller Central login in the opened browser window. The local browser profile will remember the session for future runs.",
  )
  await waitForAuthenticatedSellerCentral(page, config)
}

/** Polls until Seller Central appears authenticated or the configured timeout elapses. */
const waitForAuthenticatedSellerCentral = async (page: Page, config: AppConfig) => {
  const startedAt = Date.now()

  while (Date.now() - startedAt < config.amazonLoginTimeoutMs) {
    if (await isSellerCentralAuthenticated(page)) {
      return
    }

    await page.waitForTimeout(2000)
  }

  throw new Error("Timed out waiting for Amazon Seller Central login to finish")
}

/** Checks whether the current page looks like an authenticated Seller Central dashboard. */
const isSellerCentralAuthenticated = async (page: Page) => {
  const url = page.url()

  if (/\/ap\/signin|\/ap\/mfa|\/ap\/cvf/i.test(url)) {
    return false
  }

  if (!/sellercentral\.amazon\./i.test(url)) {
    return false
  }

  if (/\/home|\/gp\/homepage|\/picker|\/account-picker/i.test(url)) {
    return true
  }

  return page
    .getByRole("link", { name: /sign out|log out/i })
    .first()
    .isVisible()
    .catch(() => false)
}
