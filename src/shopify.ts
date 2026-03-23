import fs from "node:fs/promises"
import path from "node:path"

import { chromium, type Locator, type Page } from "playwright"

import type { AppConfig, InputRow, ProcessResult, SearchMatch } from "./types.js"

const PRODUCT_LINK_PATTERN = /\/products\/\d+/

/** Runs the browser automation that tags Shopify products from barcode rows. */
export const processRowsInShopify = async (config: AppConfig, rows: InputRow[]) => {
  await fs.mkdir(config.profileDir, { recursive: true })
  await fs.mkdir(config.screenshotDir, { recursive: true })

  const context = await createContext(config)

  try {
    const page = await context.newPage()
    await ensureLoggedIn(page, config)

    const results: ProcessResult[] = []

    for (const row of rows) {
      const result = await processSingleRow(page, config, row)
      results.push(result)
      console.log(`[${result.result}] ${row.barcode} - ${result.detail}`)
    }

    return results
  } finally {
    await context.close()
  }
}

/** Opens Shopify and lets the user complete a one-time manual login. */
export const initializeShopifySession = async (config: AppConfig) => {
  await fs.mkdir(config.profileDir, { recursive: true })

  const interactiveConfig = {
    ...config,
    headless: false,
  } satisfies AppConfig

  const context = await createContext(interactiveConfig)

  try {
    const page = context.pages()[0] ?? (await context.newPage())
    await ensureLoggedIn(page, interactiveConfig)
  } finally {
    await context.close()
  }
}

/** Creates a persistent browser profile that can reuse a real Shopify session. */
const createContext = async (config: AppConfig) => {
  return chromium.launchPersistentContext(config.profileDir, {
    channel: config.browserChannel,
    headless: config.headless,
    slowMo: config.slowMoMs,
    viewport: { width: 1440, height: 960 },
    args: ["--disable-blink-features=AutomationControlled"],
  })
}

/** Opens Shopify and waits for a valid authenticated admin session. */
const ensureLoggedIn = async (page: Page, config: AppConfig) => {
  await page.goto(config.productsUrl, { waitUntil: "domcontentloaded" })

  if (await isProductsPage(page)) {
    return
  }

  if (config.headless) {
    throw new Error("Shopify is not authenticated. Re-run without --headless and complete the login manually.")
  }

  console.log("Complete the Shopify login in the opened browser window. The local browser profile will remember the session for future runs.")
  await waitForAuthenticatedAdmin(page, config)
}

/** Searches for a barcode and updates the product tag when needed. */
const processSingleRow = async (page: Page, config: AppConfig, row: InputRow) => {
  if (!row.barcode) {
    return buildResult(row, "skipped", "Skipped empty barcode")
  }

  try {
    const matches = await findProductMatches(page, config, row.barcode)

    if (matches.length === 0) {
      return buildResult(row, "not_found", "No Shopify product found for barcode")
    }

    if (matches.length > 1) {
      return buildResult(row, "multiple_matches", `Found ${matches.length} possible Shopify products`)
    }

    await openMatch(page, matches[0])

    if (await productAlreadyHasTag(page, config.tagName)) {
      return buildResult(row, "already_tagged", `Product already has tag '${config.tagName}'`)
    }

    if (config.dryRun) {
      return buildResult(row, "skipped", `Dry run would add tag '${config.tagName}'`)
    }

    await addTagToProduct(page, config.tagName)
    return buildResult(row, "tagged", `Added tag '${config.tagName}'`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await saveFailureScreenshot(page, config, row.barcode)
    return buildResult(row, "error", message)
  }
}

/** Opens the product list filtered to a specific barcode and collects visible matches. */
const findProductMatches = async (page: Page, config: AppConfig, barcode: string) => {
  const searchUrl = `${config.productsUrl}?query=${encodeURIComponent(barcode)}`

  await page.goto(searchUrl, { waitUntil: "domcontentloaded" })
  await waitForAdminShell(page)
  await waitForSearchResults(page)

  if (await page.getByText(/no products found|0 products/i).first().isVisible().catch(() => false)) {
    return []
  }

  return collectSearchMatches(page)
}

/** Extracts product links from the current Shopify search results page. */
const collectSearchMatches = async (page: Page) => {
  const links = page.locator("main a[href*='/products/']")
  const linkCount = await links.count()
  const seen = new Map<string, SearchMatch>()

  for (let index = 0; index < linkCount; index += 1) {
    const link = links.nth(index)
    const href = await link.getAttribute("href")
    const label = (await link.innerText().catch(() => "")).trim()

    if (!href || !PRODUCT_LINK_PATTERN.test(href) || label.length === 0) {
      continue
    }

    const absoluteHref = new URL(href, page.url()).toString()
    seen.set(absoluteHref, { href: absoluteHref, label })
  }

  return Array.from(seen.values())
}

/** Waits for Shopify product search results to finish loading before reading the page. */
const waitForSearchResults = async (page: Page) => {
  const loadingLocators = [
    page.locator("main [aria-busy='true']"),
    page.getByRole("progressbar"),
    page.getByText(/loading/i),
  ]

  await waitForLoadingIndicatorsToClear(loadingLocators)
  await waitForSearchOutcome(page)
  await waitForStableProductLinkCount(page)
}

/** Waits until common Shopify loading indicators are no longer visible. */
const waitForLoadingIndicatorsToClear = async (locators: Locator[]) => {
  const startedAt = Date.now()
  const timeoutMs = 30000

  while (Date.now() - startedAt < timeoutMs) {
    const loadingVisible = await isAnyLocatorVisible(locators)

    if (!loadingVisible) {
      return
    }

    await wait(250)
  }
}

/** Waits until Shopify shows either results or an explicit no-results state. */
const waitForSearchOutcome = async (page: Page) => {
  const productLinks = page.locator("main a[href*='/products/']")
  const noResults = page.getByText(/no products found|0 products/i).first()
  const startedAt = Date.now()
  const timeoutMs = 30000

  while (Date.now() - startedAt < timeoutMs) {
    const [linkCount, noResultsVisible, loadingVisible] = await Promise.all([
      productLinks.count(),
      noResults.isVisible().catch(() => false),
      isAnyLocatorVisible([
        page.locator("main [aria-busy='true']"),
        page.getByRole("progressbar"),
        page.getByText(/loading/i),
      ]),
    ])

    if (noResultsVisible || (!loadingVisible && linkCount > 0)) {
      return
    }

    await wait(250)
  }

  throw new Error("Timed out waiting for Shopify search results to finish loading")
}

/** Waits until the number of visible product links stays stable across repeated checks. */
const waitForStableProductLinkCount = async (page: Page) => {
  const productLinks = page.locator("main a[href*='/products/']")
  let previousCount = -1
  let stableChecks = 0
  const startedAt = Date.now()
  const timeoutMs = 5000

  while (Date.now() - startedAt < timeoutMs) {
    const currentCount = await productLinks.count()

    if (currentCount === previousCount) {
      stableChecks += 1
    } else {
      stableChecks = 0
      previousCount = currentCount
    }

    if (stableChecks >= 2) {
      return
    }

    await wait(300)
  }
}

/** Opens a single matched Shopify product page. */
const openMatch = async (page: Page, match: SearchMatch) => {
  await page.goto(match.href, { waitUntil: "domcontentloaded" })
  await waitForAdminShell(page)
}

/** Detects whether the tag is already visible on the current product page. */
const productAlreadyHasTag = async (page: Page, tagName: string) => {
  const escapedTag = escapeRegex(tagName)
  return page.getByText(new RegExp(`^${escapedTag}$`, "i")).first().isVisible().catch(() => false)
}

/** Adds a tag to the current Shopify product page and saves the edit. */
const addTagToProduct = async (page: Page, tagName: string) => {
  const tagsInput = await firstVisibleLocator([
    page.getByRole("combobox", { name: /tags/i }),
    page.getByLabel(/tags/i),
    page.locator("input[aria-label*='Tags']"),
    page.locator("input[placeholder*='Tags']"),
    page.locator("input[name*='tag']"),
  ])

  if (!tagsInput) {
    throw new Error("Could not find the Shopify tags input on the product page")
  }

  await tagsInput.click()
  await tagsInput.fill(tagName)
  await page.keyboard.press("Enter")

  const addOption = page.getByRole("option", { name: new RegExp(escapeRegex(tagName), "i") }).first()

  if (await addOption.isVisible().catch(() => false)) {
    await addOption.click()
  }

  const saveButton = await firstVisibleLocator([
    page.getByRole("button", { name: /^save$/i }),
    page.getByRole("button", { name: /save/i }),
  ])

  if (!saveButton) {
    throw new Error("Could not find the Shopify save button on the product page")
  }

  await saveButton.click()
  await page.waitForLoadState("networkidle")

  const saveConfirmationVisible = await page.getByText(/saved|changes saved/i).first().isVisible().catch(() => false)
  const buttonDisabled = await saveButton.isDisabled().catch(() => false)

  if (!saveConfirmationVisible && !buttonDisabled) {
    throw new Error("Shopify did not confirm that the product was saved")
  }
}

/** Waits for the authenticated Shopify admin shell, including manual 2FA if needed. */
const waitForAuthenticatedAdmin = async (page: Page, config: AppConfig) => {
  const startedAt = Date.now()

  while (Date.now() - startedAt < config.loginTimeoutMs) {
    if (await isProductsPage(page)) {
      return
    }

    const challengeVisible = await page.getByText(/code|verify|two-step|2-step|authenticator|security check/i).first().isVisible().catch(() => false)

    if (challengeVisible) {
      console.log("Waiting for Shopify verification to finish in the browser...")
    }

    await page.waitForTimeout(2000)
  }

  throw new Error("Timed out waiting for Shopify admin login to finish")
}

/** Waits for the basic Shopify admin shell so selectors are stable enough to read. */
const waitForAdminShell = async (page: Page) => {
  await page.waitForLoadState("domcontentloaded")
  await page.locator("main").first().waitFor({ state: "visible", timeout: 30000 })
}

/** Checks whether the current page appears to be the Shopify products admin page. */
const isProductsPage = async (page: Page) => {
  const url = page.url()

  if (/\/admin\/products/i.test(url)) {
    return true
  }

  return page.getByRole("heading", { name: /products/i }).first().isVisible().catch(() => false)
}

/** Returns the first visible locator from a list of candidate selectors. */
const firstVisibleLocator = async (locators: Locator[]) => {
  for (const locator of locators) {
    if (await locator.first().isVisible().catch(() => false)) {
      return locator.first()
    }
  }

  return null
}

/** Checks whether any locator in a list is currently visible. */
const isAnyLocatorVisible = async (locators: Locator[]) => {
  for (const locator of locators) {
    if (await locator.first().isVisible().catch(() => false)) {
      return true
    }
  }

  return false
}

/** Pauses briefly so the Shopify UI has time to settle between polling attempts. */
const wait = async (milliseconds: number) => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

/** Saves a screenshot that can be used to debug a failed barcode run. */
const saveFailureScreenshot = async (page: Page, config: AppConfig, barcode: string) => {
  const safeBarcode = barcode.replace(/[^a-z0-9_-]/gi, "_")
  const screenshotPath = path.join(config.screenshotDir, `${safeBarcode}.png`)
  await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => undefined)
}

/** Formats a per-row result object for the output report. */
const buildResult = (row: InputRow, result: ProcessResult["result"], detail: string) => {
  return {
    lineNumber: row.lineNumber,
    barcode: row.barcode,
    inputStatus: row.status,
    result,
    detail,
  } satisfies ProcessResult
}

/** Escapes a string so it can be safely embedded in a regular expression. */
const escapeRegex = (value: string) => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
