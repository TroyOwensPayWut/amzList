import type { BrowserContext, Page } from "playwright"

import type { AppConfig } from "./types.js"

/** Opens a new Seller Central tab on an existing context and ensures it is authenticated. */
export const openAuthenticatedAmazonPage = async (context: BrowserContext, config: AppConfig) => {
  const page = await context.newPage()

  try {
    await ensureSellerCentralLoggedIn(page, config)
    return page
  } catch (error) {
    await page.close().catch(() => undefined)
    throw error
  }
}

/** Navigates to Seller Central and waits for an authenticated dashboard. */
export const ensureSellerCentralLoggedIn = async (page: Page, config: AppConfig) => {
  await page.goto(config.amazonSellerCentralUrl, { waitUntil: "domcontentloaded" })

  if (await isSellerCentralAuthenticated(page)) {
    return
  }

  if (config.headless) {
    throw new Error("Amazon Seller Central is not authenticated. Re-run with --auth-only (without --headless) to log in.")
  }

  console.log(
    "Complete the Amazon Seller Central login in the opened browser tab. The local browser profile will remember the session for future runs.",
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

/** Runs a Seller Central catalog search for a barcode and reports whether any results rendered. */
export const searchSellerCentralForBarcode = async (page: Page, _config: AppConfig, barcode: string) => {
  const searchUrl = `https://sellercentral.amazon.com/product-search/keywords/search?q=${encodeURIComponent(barcode)}`
  await page.goto(searchUrl, { waitUntil: "domcontentloaded" })
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined)

  const hasNoResults = await page
    .getByText(/no results found for your search query/i)
    .first()
    .isVisible({ timeout: 3000 })
    .catch(() => false)

  if (hasNoResults) {
    return { hasResults: false, isSingleResult: false }
  }

  const sellButtonCount = await page
    .getByRole("button", { name: /^sell this product$/i })
    .count()
    .catch(() => 0)

  return { hasResults: true, isSingleResult: sellButtonCount === 1 }
}

/** Selects "New", clicks "Sell this product", and returns the popup Amazon opens (or null if none). */
export const clickSellThisProductWithNewCondition = async (page: Page): Promise<Page | null> => {
  await selectNewCondition(page)

  const sellButton = page.getByRole("button", { name: /^sell this product$/i }).first()

  const newPagePromise = page.context().waitForEvent("page", { timeout: 5000 }).catch(() => null)
  await sellButton.click({ timeout: 5000 })
  const newPage = await newPagePromise

  if (newPage) {
    await newPage.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => undefined)
  }

  return newPage
}

/** Returns true when the "Request approval" button appears within the timeout (Selling Application page). */
export const detectSellingApplicationPage = async (page: Page, timeoutMs = 8000) => {
  const button = page
    .locator('input[data-csm="saw-landing-page-request-approval-button-click"]')
    .or(page.getByRole("button", { name: /request approval/i }))
    .first()

  return button
    .waitFor({ state: "visible", timeout: timeoutMs })
    .then(() => true)
    .catch(() => false)
}

/** Opens the kat-dropdown condition picker and selects "New". */
const selectNewCondition = async (page: Page) => {
  const dropdown = page.locator('[data-testid="conditions-dropdown"]').first()
  await dropdown.waitFor({ state: "attached", timeout: 5000 })

  await dropdown.click({ timeout: 3000 })

  const newOption = page
    .locator('[data-testid="conditions-dropdown"] kat-option[value="new"]')
    .or(page.getByRole("option", { name: /^new$/i }))
    .first()

  await newOption.click({ timeout: 3000 })
}
