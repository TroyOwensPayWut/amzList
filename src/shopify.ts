import fs from "node:fs/promises"
import path from "node:path"
import readline from "node:readline/promises"
import { stdin as processStdin, stdout as processStdout } from "node:process"

import { chromium, type BrowserContext, type Frame, type Locator, type Page } from "playwright"

import {
    clickSellThisProductWithNewCondition,
    detectSellingApplicationPage,
    ensureSellerCentralLoggedIn,
    openAuthenticatedAmazonPage,
    searchSellerCentralForBarcode,
} from "./amazon.js"
import type { AppConfig, InputRow, ProcessResult, PromptTag, SearchMatch, TagOption } from "./types.js"

const PRODUCT_LINK_PATTERN = /\/products\/\d+/
const CATEGORY_KEYWORDS = ["clothing", "shoes", "pants", "vests", "coats", "jackets"] as const;
const CATEGORY_PAGE_LABELS = ["description", "media", "price", "inventory", "variants", "save"] as const
const CATEGORY_DEBUG_TEXT_LIMIT = 400

/** Runs the browser automation that tags Shopify products from barcode rows. */
export const processRowsInShopify = async (config: AppConfig, rows: InputRow[], promptTag: PromptTag = promptViaTerminal) => {
    await fs.mkdir(config.profileDir, { recursive: true })
    await fs.mkdir(config.screenshotDir, { recursive: true })

    const context = await createAuthenticatedContext(config)

    try {
        const amazonPage = await openAuthenticatedAmazonPage(context, config)
        return await processRowsInContext(context, amazonPage, config, rows, promptTag)
    } finally {
        await context.close()
    }
}

/** Runs multiple row batches in a single authenticated browser context. */
export const processRowFilesInShopify = async (config: AppConfig, rowGroups: InputRow[][], promptTag: PromptTag = promptViaTerminal) => {
    await fs.mkdir(config.profileDir, { recursive: true })
    await fs.mkdir(config.screenshotDir, { recursive: true })

    const context = await createAuthenticatedContext(config)

    try {
        const amazonPage = await openAuthenticatedAmazonPage(context, config)

        const outcomes: FileProcessingOutcome[] = []

        for (const rows of rowGroups) {
            try {
                outcomes.push({
                    results: await processRowsInContext(context, amazonPage, config, rows, promptTag),
                })
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                const page = context.pages()[0] ?? (await context.newPage())

                await ensureLoggedIn(page, config).catch(() => undefined)
                outcomes.push({ error: message, results: [] })
            }
        }

        return outcomes
    } finally {
        await context.close()
    }
}

/** Opens Shopify and Amazon Seller Central as two tabs in one window for a one-time manual login. */
export const runAuthOnly = async (config: AppConfig) => {
    await fs.mkdir(config.profileDir, { recursive: true })

    const interactiveConfig = {
        ...config,
        headless: false,
    } satisfies AppConfig

    const context = await createContext(interactiveConfig)

    try {
        const shopifyPage = context.pages()[0] ?? (await context.newPage())
        await ensureLoggedIn(shopifyPage, interactiveConfig)

        const amazonPage = await context.newPage()
        await ensureSellerCentralLoggedIn(amazonPage, interactiveConfig)
    } finally {
        await context.close()
    }
}

/** Creates a persistent browser profile that can reuse a real Shopify session. */
const createContext = async (config: AppConfig) => {
    const context = await chromium.launchPersistentContext(config.profileDir, {
        channel: config.browserChannel,
        headless: config.headless,
        slowMo: config.slowMoMs,
        viewport: { width: 1440, height: 960 },
        args: ["--disable-blink-features=AutomationControlled"],
    })

    // tsx/esbuild injects __name() calls to preserve Function.name. Playwright
    // serialises evaluate callbacks into the browser where that helper is absent.
    // Defining a no-op shim via a string avoids esbuild transforming it too.
    await context.addInitScript("window.__name = function(fn) { return fn; };")

    return context
}

/** Creates an authenticated browser context that can be reused across multiple files. */
const createAuthenticatedContext = async (config: AppConfig) => {
    const context = await createContext(config)

    try {
        const page = context.pages()[0] ?? (await context.newPage())
        await ensureLoggedIn(page, config)
        return context
    } catch (error) {
        await context.close()
        throw error
    }
}

/** Processes rows using an existing authenticated browser context. */
const processRowsInContext = async (
    context: BrowserContext,
    amazonPage: Page,
    config: AppConfig,
    rows: InputRow[],
    promptTag: PromptTag,
) => {
    const page = context.pages()[0] ?? (await context.newPage())
    const results: ProcessResult[] = []

    for (const row of rows) {
        const result = await processSingleRow(page, config, row)
        results.push(result)
        console.log(`[${result.result}] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)

        if (!result.removeFromProcessedFile && row.barcode.length > 0 && result.result !== "not_found") {
            const searchBarcode = result.exportBarcode || row.barcode
            let amazonHasResults = true
            let amazonIsSingleResult = false
            try {
                const searchOutcome = await searchSellerCentralForBarcode(amazonPage, config, searchBarcode)
                amazonHasResults = searchOutcome.hasResults
                amazonIsSingleResult = searchOutcome.isSingleResult
                const searchSummary = amazonHasResults
                    ? amazonIsSingleResult
                        ? "single result"
                        : "multiple results"
                    : "no results"
                console.log(
                    `[amazon-search] ${row.sourceFileName}:${row.lineNumber} ${searchBarcode} - ${searchSummary}`,
                )
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                console.log(`[amazon-search-error] ${row.sourceFileName}:${row.lineNumber} ${searchBarcode} - ${message}`)
            }

            if (result.productPageOpened) {
                if (!amazonHasResults) {
                    await autoApplyNotListedTag(page, config, row, result)
                } else {
                    let approvalRequired = false
                    let approvalPopup: Page | null = null
                    if (amazonIsSingleResult) {
                        try {
                            approvalPopup = await clickSellThisProductWithNewCondition(amazonPage)
                            const popupNote = approvalPopup ? " (popup opened)" : ""
                            console.log(
                                `[amazon-sell-click] ${row.sourceFileName}:${row.lineNumber} ${searchBarcode} - clicked Sell this product${popupNote}`,
                            )
                            if (approvalPopup) {
                                approvalRequired = await detectSellingApplicationPage(approvalPopup)
                                if (approvalRequired) {
                                    console.log(
                                        `[amazon-approval-required] ${row.sourceFileName}:${row.lineNumber} ${searchBarcode} - applying AMZF tag`,
                                    )
                                }
                            }
                        } catch (error) {
                            const message = error instanceof Error ? error.message : String(error)
                            console.log(
                                `[amazon-sell-click-warn] ${row.sourceFileName}:${row.lineNumber} ${searchBarcode} - ${message}`,
                            )
                        }
                    }
                    if (approvalRequired) {
                        await autoApplyApprovalRequiredTag(page, config, row, result)
                    } else {
                        await applyOperatorTagDecision(page, config, row, result, promptTag)
                    }
                    if (approvalPopup) {
                        await approvalPopup.close().catch(() => undefined)
                    }
                }
            }
        }
    }

    return results
}

/** Prompts the operator after an Amazon search and optionally tags the open Shopify product. */
/** The preset operator choices; option order matches the terminal menu. "" tag = skip. */
const buildTagOptions = (): TagOption[] => [
    { label: "Skip (keep in CSV, no tag)", tag: "" },
    { label: "amz not listed", tag: "AMZ not listed" },
    { label: "amz do not list", tag: "AMZ do not list" },
    { label: `AMZF: ${formatTodayMonthDayYear()}`, tag: `AMZF: ${formatTodayMonthDayYear()}` },
    { label: "AMZ wrong pack size", tag: "AMZ wrong pack size" },
    { label: "amz not worth listing", tag: "AMZ not worth listing" },
]

const applyOperatorTagDecision = async (page: Page, config: AppConfig, row: InputRow, result: ProcessResult, promptTag: PromptTag) => {
    const customTag = await promptTag(row, buildTagOptions())

    if (!customTag) {
        return
    }

    if (await productAlreadyHasTag(page, customTag)) {
        result.removeFromProcessedFile = true
        result.result = "already_tagged"
        result.detail = `Product already has operator tag '${customTag}'`
        console.log(`[already_tagged] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
        return
    }

    if (config.dryRun) {
        result.removeFromProcessedFile = true
        result.result = "skipped"
        result.detail = `Dry run would add operator tag '${customTag}'`
        console.log(`[skipped] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
        return
    }

    try {
        await addTagToProduct(page, customTag)
        result.removeFromProcessedFile = true
        result.result = "tagged"
        result.detail = `Added operator tag '${customTag}'`
        console.log(`[tagged] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.log(`[tag-error] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${message}`)
    }
}

/** Auto-tags the open Shopify product when Amazon search returned zero results. */
const autoApplyNotListedTag = async (page: Page, config: AppConfig, row: InputRow, result: ProcessResult) => {
    const tagName = config.notListedTagName

    if (await productAlreadyHasTag(page, tagName)) {
        result.removeFromProcessedFile = true
        result.result = "already_tagged"
        result.detail = `Product already has tag '${tagName}'`
        console.log(`[auto-already-tagged] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
        return
    }

    if (config.dryRun) {
        result.removeFromProcessedFile = true
        result.result = "skipped"
        result.detail = `Dry run would auto-add tag '${tagName}' (no Amazon results)`
        console.log(`[auto-skipped] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
        return
    }

    try {
        await addTagToProduct(page, tagName)
        result.removeFromProcessedFile = true
        result.result = "tagged"
        result.detail = `Auto-added tag '${tagName}' (no Amazon results)`
        console.log(`[auto-tagged] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.log(`[auto-tag-error] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${message}`)
    }
}

/** Auto-tags the open Shopify product when Amazon shows the Selling Application approval-required page. */
const autoApplyApprovalRequiredTag = async (page: Page, config: AppConfig, row: InputRow, result: ProcessResult) => {
    const tagName = `AMZF: ${formatTodayMonthDayYear()}`

    if (await productAlreadyHasTag(page, tagName)) {
        result.removeFromProcessedFile = true
        result.result = "already_tagged"
        result.detail = `Product already has tag '${tagName}'`
        console.log(`[approval-already-tagged] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
        return
    }

    if (config.dryRun) {
        result.removeFromProcessedFile = true
        result.result = "skipped"
        result.detail = `Dry run would auto-add tag '${tagName}' (Amazon requires approval)`
        console.log(`[approval-skipped] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
        return
    }

    try {
        await addTagToProduct(page, tagName)
        result.removeFromProcessedFile = true
        result.result = "tagged"
        result.detail = `Auto-added tag '${tagName}' (Amazon requires approval)`
        console.log(`[approval-tagged] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${result.detail}`)
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.log(`[approval-tag-error] ${row.sourceFileName}:${row.lineNumber} ${row.barcode} - ${message}`)
    }
}

/** Default operator prompt: a readline menu. Returns the chosen tag ("" = skip). */
export const promptViaTerminal: PromptTag = async (row, options) => {
    const rl = readline.createInterface({ input: processStdin, output: processStdout })

    try {
        const prefix = `[input-tag] ${row.sourceFileName}:${row.lineNumber} ${row.barcode}`
        const customIndex = options.length + 1
        const menu = options.map((option, index) => `  ${index + 1}) ${option.label}`).join("\n")

        while (true) {
            const answer = (
                await rl.question(`${prefix}\n${menu}\n  ${customIndex}) Type your own tag\nSelect 1-${customIndex}: `)
            ).trim()
            const choice = Number(answer)

            if (Number.isInteger(choice) && choice >= 1 && choice <= options.length) {
                return options[choice - 1].tag
            }

            if (choice === customIndex) {
                const custom = (await rl.question("Enter tag: ")).trim()

                if (custom.length === 0) {
                    console.log("Empty tag entered; please choose again.")
                    continue
                }

                return custom
            }

            console.log(`Invalid selection; enter 1-${customIndex}.`)
        }
    } finally {
        rl.close()
    }
}

/** Formats today's date as MM-DD-YYYY in the local timezone. */
const formatTodayMonthDayYear = () => {
    const now = new Date()
    const month = String(now.getMonth() + 1).padStart(2, "0")
    const day = String(now.getDate()).padStart(2, "0")
    const year = now.getFullYear()
    return `${month}-${day}-${year}`
}

type FileProcessingOutcome = {
    error?: string
    results: ProcessResult[]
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
        const searchResult = await findProductMatchesWithLeadingZeroFallback(page, config, row.barcode)
        const { barcode: resolvedBarcode, matches } = searchResult

        if (matches.length === 0) {
            return buildResult(row, "not_found", "No Shopify product found for barcode")
        }

        if (matches.length > 1) {
            return buildResult(row, "multiple_matches", `Found ${matches.length} possible Shopify products`, false, resolvedBarcode)
        }

        await openMatch(page, matches[0])

        if (await productHasAnyAmzTag(page)) {
            return buildResult(row, "already_tagged", "Product already has an AMZ tag", true, resolvedBarcode, true)
        }

        if (hasNotInAmazonStatus(row.status)) {
            return tagProductForReason(
                page,
                row,
                config.notListedTagName,
                "CSV status contains 'Not in Amazon'",
                config,
                resolvedBarcode,
            )
        }

        const category = await getProductCategory(page)

        if (!category) {
            await logCategoryLookupFailure(page, row.barcode)
            return buildResult(row, "skipped", "Product category was not found; no tag applied", false, resolvedBarcode, true)
        }

        if (!shouldBlockCategory(category)) {
            return buildResult(
                row,
                "skipped",
                `Product category '${category}' does not match clothing/shoes/pants rules`,
                false,
                resolvedBarcode,
                true,
            )
        }

        return tagProductForReason(
            page,
            row,
            config.doNotListTagName,
            `Product category '${category}' matched clothing/shoes/pants rules`,
            config,
            resolvedBarcode,
        )
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await saveFailureScreenshot(page, config, row.barcode)
        return buildResult(row, "error", message)
    }
}

/** Applies a tag when it is missing and reports the reason for the action. */
const tagProductForReason = async (
    page: Page,
    row: InputRow,
    tagName: string,
    reason: string,
    config: AppConfig,
    resolvedBarcode: string,
) => {
    if (await productAlreadyHasTag(page, tagName)) {
        return buildResult(row, "already_tagged", `Product already has tag '${tagName}' (${reason})`, true, resolvedBarcode, true)
    }

    if (config.dryRun) {
        return buildResult(row, "skipped", `Dry run would add tag '${tagName}' (${reason})`, true, resolvedBarcode, true)
    }

    await addTagToProduct(page, tagName)
    return buildResult(row, "tagged", `Added tag '${tagName}' (${reason})`, true, resolvedBarcode, true)
}

/** Searches for a barcode, retrying with up to 3 prepended zeros until a match is found. */
const findProductMatchesWithLeadingZeroFallback = async (page: Page, config: AppConfig, barcode: string) => {
    const attempts = Array.from({ length: 4 }, (_, zeroCount) => `${"0".repeat(zeroCount)}${barcode}`)

    for (const attemptBarcode of attempts) {
        const matches = await findProductMatches(page, config, attemptBarcode)

        if (matches.length > 0) {
            return { barcode: attemptBarcode, matches }
        }
    }

    return { barcode, matches: [] }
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
    await waitForLoadingIndicatorsToClear(getLoadingLocators(page))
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
            isAnyLocatorVisible(getLoadingLocators(page)),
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
    await waitForProductDetails(page)
}

/** Reads the Shopify product category from the current product page when available. */
const getProductCategory = async (page: Page) => {
    for (const scope of getCategoryScopes(page)) {
        const category = await getProductCategoryFromScope(scope)

        if (category) {
            return category
        }
    }

    return null
}

/** Reads the Shopify product category from a specific page or frame scope. */
const getProductCategoryFromScope = async (scope: Page | Frame) => {
    const anchor = await firstVisibleLocator([scope.locator("#ProductCategoryPickerAnchor")])

    if (anchor) {
        const anchorValue = await readCategoryFromAnchor(anchor)

        if (anchorValue) {
            return anchorValue
        }
    }

    const inputField = await firstVisibleLocator([
        scope.locator("#ProductCategoryPickerId"),
        scope.locator("input[name='productTaxonomyNodeId']"),
    ])

    if (inputField) {
        const inputValue = normalizeText((await readLocatorValue(inputField)) ?? "")

        if (inputValue && isLikelyCategoryValue(inputValue)) {
            return inputValue
        }
    }

    return null
}

/** Reads category breadcrumb from descendant text of the picker anchor, ignoring metafield/help noise. */
const readCategoryFromAnchor = async (anchor: Locator) => {
    const candidateLocators = [
        anchor.locator("[aria-hidden='true'] p"),
        anchor.locator("[aria-hidden='true'] span"),
        anchor.locator("p"),
        anchor.locator("span"),
    ]

    const candidates = new Set<string>()

    for (const candidateLocator of candidateLocators) {
        const texts = await candidateLocator.allInnerTexts().catch(() => [])

        for (const text of texts) {
            const normalized = normalizeText(text)

            if (isAnchorCategoryCandidate(normalized)) {
                candidates.add(normalized)
            }
        }
    }

    return Array.from(candidates).sort(compareCategoryCandidates)[0] ?? null
}

/** Reads the nearest plausible category value from the exact Category label. */
const readCategoryNearLabel = async (label: Locator) => {
    const nearbyValue = await label.evaluate((node, pageLabels) => {
        const normalize = (value: string) => {
            return value.replace(/\s+/g, " ").trim()
        }

        const readElementValue = (element: Element | null) => {
            if (!element) {
                return null
            }

            if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
                return normalize(element.value)
            }

            return normalize(element.textContent ?? "")
        }

        const isLikelyValue = (value: string) => {
            if (!value || /^product category$/i.test(value) || /^category$/i.test(value) || value.length > 160) {
                return false
            }

            const lowercaseValue = value.toLowerCase()
            const matchedPageLabels = pageLabels.filter((labelText) => lowercaseValue.includes(labelText)).length
            return matchedPageLabels < 2
        }

        const candidateElements = new Set<Element>()
        const parent = node.parentElement
        const grandparent = parent?.parentElement ?? null

        const addCandidate = (element: Element | null) => {
            if (element && element !== node) {
                candidateElements.add(element)
            }
        }

        addCandidate(node.nextElementSibling)
        addCandidate(parent?.nextElementSibling ?? null)

        for (const sibling of Array.from(parent?.children ?? [])) {
            addCandidate(sibling)
        }

        for (const sibling of Array.from(grandparent?.children ?? [])) {
            if (sibling !== parent) {
                addCandidate(sibling)
            }
        }

        for (const candidate of candidateElements) {
            const directValue = readElementValue(candidate)

            if (directValue && isLikelyValue(directValue)) {
                return directValue
            }

            const nestedValueElements = candidate.querySelectorAll("[role='combobox'], input, textarea, select, button, dd, span, div")

            for (const nestedElement of Array.from(nestedValueElements)) {
                const nestedValue = readElementValue(nestedElement)

                if (nestedValue && isLikelyValue(nestedValue)) {
                    return nestedValue
                }
            }
        }

        return null
    }, [...CATEGORY_PAGE_LABELS])

    if (!nearbyValue) {
        return null
    }

    const normalizedNearbyValue = normalizeText(nearbyValue)
    return isLikelyCategoryValue(normalizedNearbyValue) ? normalizedNearbyValue : null
}

/** Logs category lookup diagnostics so Shopify selector misses are easier to debug. */
const logCategoryLookupFailure = async (page: Page, barcode: string) => {
    const diagnostics = await collectCategoryDiagnostics(page)

    console.warn(`[category-debug] ${barcode} - category not found`)
    console.warn(`[category-debug] URL: ${page.url()}`)

    for (const detail of diagnostics) {
        console.warn(`[category-debug] ${detail}`)
    }
}

/** Collects selector and nearby-text details for category lookup failures. */
const collectCategoryDiagnostics = async (page: Page) => {
    const details: string[] = []
    const scopes = getCategoryScopes(page)

    for (const [index, scope] of scopes.entries()) {
        details.push(`scope ${index}: ${describeCategoryScope(scope)}`)

        const scopeDetails = await collectCategoryScopeDiagnostics(scope)

        for (const detail of scopeDetails) {
            details.push(`scope ${index} ${detail}`)
        }
    }

    return details
}

/** Collects category selector diagnostics for a single page or frame scope. */
const collectCategoryScopeDiagnostics = async (scope: Page | Frame) => {
    const details: string[] = []
    const directCandidates = [
        {
            name: "ProductCategoryPickerId",
            locator: scope.locator("#ProductCategoryPickerId"),
        },
        {
            name: "productTaxonomyNodeId input",
            locator: scope.locator("input[name='productTaxonomyNodeId']"),
        },
        {
            name: "ProductCategoryPickerAnchor",
            locator: scope.locator("#ProductCategoryPickerAnchor"),
        },
        {
            name: "combobox role",
            locator: scope.getByRole("combobox", { name: /product category|category/i }),
        },
        {
            name: "label",
            locator: scope.getByLabel(/product category|category/i),
        },
        {
            name: "input aria-label",
            locator: scope.locator("input[aria-label*='Category']"),
        },
        {
            name: "input name",
            locator: scope.locator("input[name*='category']"),
        },
        {
            name: "button aria-label",
            locator: scope.locator("button[aria-label*='Category']"),
        },
    ] as const

    for (const candidate of directCandidates) {
        const value = await readVisibleLocatorSnapshot(candidate.locator)
        details.push(`${candidate.name}: ${value ?? "not visible"}`)
    }

    const exactLabels = [
        {
            name: "Product category",
            locator: scope.getByText(/^Product category$/i),
        },
        {
            name: "Category",
            locator: scope.getByText(/^Category$/i),
        },
    ] as const

    for (const labelEntry of exactLabels) {
        const label = labelEntry.locator.first()
        const count = await labelEntry.locator.count().catch(() => 0)
        const visible = await label.isVisible().catch(() => false)
        details.push(`${labelEntry.name} label count=${count} visible=${visible}`)

        if (!visible) {
            continue
        }

        const nearbyCategory = await readCategoryNearLabel(label)

        if (nearbyCategory) {
            details.push(`${labelEntry.name} nearby value: ${truncateDebugText(nearbyCategory)}`)
        }

        const nearestContainer = label.locator("xpath=ancestor::*[self::div or self::section or self::li][1]").first()
        const nearestContainerText = await nearestContainer.innerText().catch(() => "")

        if (nearestContainerText.trim().length > 0) {
            details.push(`${labelEntry.name} container: ${truncateDebugText(normalizeText(nearestContainerText))}`)
        }
    }

    const genericCategoryMentions = await scope
        .locator("main :text-matches('category', 'i'), :text-matches('category', 'i')")
        .evaluateAll((elements, maxLength) => {
            const normalize = (value: string) => value.replace(/\s+/g, " ").trim()
            const seen = new Set<string>()
            const snippets: string[] = []

            for (const element of elements) {
                const text = normalize(element.textContent ?? "")

                if (!text || seen.has(text)) {
                    continue
                }

                seen.add(text)
                snippets.push(text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text)

                if (snippets.length === 5) {
                    break
                }
            }

            return snippets
        }, CATEGORY_DEBUG_TEXT_LIMIT)
        .catch(() => [] as string[])

    if (genericCategoryMentions.length > 0) {
        details.push(`category mentions: ${genericCategoryMentions.join(" | ")}`)
    }

    return details
}

/** Detects whether the tag is already visible on the current product page. */
const productAlreadyHasTag = async (page: Page, tagName: string) => {
    const escapedTag = escapeRegex(tagName)
    return page.getByText(new RegExp(`^${escapedTag}$`, "i")).first().isVisible().catch(() => false)
}

/** Detects whether the product page already shows any AMZ-prefixed tag. */
const productHasAnyAmzTag = async (page: Page) => {
    return page.getByText(/^AMZ($|[\s:].*)/i).first().isVisible().catch(() => false)
}

/** Adds a tag to the current Shopify product page and saves the edit. */
const addTagToProduct = async (page: Page, tagName: string) => {
    const tagsInput = await openTagsEditor(page)

    if (!tagsInput) {
        throw new Error("Could not find the Shopify tags input on the product page")
    }

    await tagsInput.click()
    await clearTagsInput(tagsInput)
    await tagsInput.pressSequentially(tagName, { delay: 60 })
    await wait(500)
    await waitForLoadingIndicatorsToClear(getLoadingLocators(page))
    await tagsInput.press("Enter")

    const tagCommitted = await waitForTagCommit(page, tagName)

    if (!tagCommitted) {
        const pendingValue = await readLocatorValue(tagsInput)
        throw new Error(`Shopify did not show the tag '${tagName}' after entry. Pending field value: '${normalizeText(pendingValue ?? "") || "(empty)"}'`)
    }

    await waitForLoadingIndicatorsToClear(getLoadingLocators(page))

    const saveButton = await waitForEnabledSaveButton(page)

    if (!saveButton) {
        throw new Error(`Could not find an enabled Shopify save button after adding tag '${tagName}'`)
    }

    await saveButton.click()
    const saveCompleted = await waitForSaveCompletion(page)

    if (!saveCompleted) {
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

/** Waits for the Shopify product form to finish rendering before field reads begin. */
const waitForProductDetails = async (page: Page) => {
    await waitForLoadingIndicatorsToClear(getLoadingLocators(page))
    await waitForProductDetailOutcome(page)
}

/** Waits until Shopify shows stable product-detail markers after a product page navigation. */
const waitForProductDetailOutcome = async (page: Page) => {
    const startedAt = Date.now()
    const timeoutMs = 30000
    let stableChecks = 0
    let previousMarkerCount = -1

    while (Date.now() - startedAt < timeoutMs) {
        const [markerCount, loadingVisible, categoryPickerVisible] = await Promise.all([
            countVisibleProductDetailMarkers(page),
            isAnyLocatorVisible(getLoadingLocators(page)),
            isCategoryPickerVisible(page),
        ])

        if (!loadingVisible && markerCount > 0 && categoryPickerVisible) {
            if (markerCount === previousMarkerCount) {
                stableChecks += 1
            } else {
                stableChecks = 0
                previousMarkerCount = markerCount
            }

            if (stableChecks >= 2) {
                return
            }
        }

        await wait(300)
    }

    throw new Error("Timed out waiting for Shopify product details to finish loading")
}

/** Checks whether Shopify's explicit product category picker is rendered yet. */
const isCategoryPickerVisible = async (page: Page) => {
    for (const scope of getCategoryScopes(page)) {
        const visible = await isAnyLocatorVisible([
            scope.locator("#ProductCategoryPickerId"),
            scope.locator("input[name='productTaxonomyNodeId']"),
            scope.locator("#ProductCategoryPickerAnchor"),
        ])

        if (visible) {
            return true
        }
    }

    return false
}

/** Counts visible product-detail markers across the page and any child frames. */
const countVisibleProductDetailMarkers = async (page: Page) => {
    let visibleMarkerCount = 0

    for (const scope of getCategoryScopes(page)) {
        const markers = [
            scope.getByRole("combobox", { name: /tags/i }),
            scope.getByLabel(/tags/i),
            scope.getByText(/^Product organization$/i),
            scope.getByText(/^Inventory$/i),
            scope.getByText(/^Category$/i),
            scope.getByText(/^Product category$/i),
        ]

        for (const marker of markers) {
            if (await marker.first().isVisible().catch(() => false)) {
                visibleMarkerCount += 1
            }
        }
    }

    return visibleMarkerCount
}

/** Returns the common Shopify loading indicators used during search and product-page hydration. */
const getLoadingLocators = (page: Page) => {
    return [page.locator("main [aria-busy='true']"), page.getByRole("progressbar"), page.getByText(/loading/i)]
}

/** Checks whether the current page appears to be the Shopify products admin page. */
const isProductsPage = async (page: Page) => {
    const url = page.url()

    if (/\/admin\/products/i.test(url)) {
        return true
    }

    return page.getByRole("heading", { name: /products/i }).first().isVisible().catch(() => false)
}

/** Returns the main page plus child frames that may hold Shopify product content. */
const getCategoryScopes = (page: Page) => {
    return [page, ...page.frames().filter((frame) => frame !== page.mainFrame())]
}

/** Formats a page or frame target for category debug logs. */
const describeCategoryScope = (scope: Page | Frame) => {
    if ("mainFrame" in scope) {
        return `page url=${scope.url()}`
    }

    return `frame name=${scope.name() || "(unnamed)"} url=${scope.url()}`
}

/** Returns the first visible locator from a list of candidate selectors. */
const firstVisibleLocator = async (locators: Locator[]) => {
    for (const locator of locators) {
        const count = await locator.count().catch(() => 0)

        for (let index = 0; index < count; index += 1) {
            const candidate = locator.nth(index)

            if (await candidate.isVisible().catch(() => false)) {
                return candidate
            }
        }
    }

    return null
}

/** Returns the first locator that is both visible and enabled. */
const firstEnabledVisibleLocator = async (locators: Locator[]) => {
    for (const locator of locators) {
        const count = await locator.count().catch(() => 0)

        for (let index = 0; index < count; index += 1) {
            const candidate = locator.nth(index)

            if (!(await candidate.isVisible().catch(() => false))) {
                continue
            }

            if (await candidate.isDisabled().catch(() => false)) {
                continue
            }

            return candidate
        }
    }

    return null
}

/** Finds the editable Shopify tags textbox instead of a non-editable combobox wrapper. */
const findEditableTagsInput = async (page: Page) => {
    const directInput = await firstVisibleLocator([
        page.getByRole("searchbox", { name: /tags/i }),
        page.getByRole("textbox", { name: /tags/i }),
        page.locator("input[aria-label*='tags' i]"),
        page.locator("input[placeholder*='tags' i]"),
        page.locator("input[placeholder*='search or add tags' i]"),
        page.locator("input[name*='tag' i]"),
        page.locator("[contenteditable='true'][aria-label*='tags' i]"),
    ])

    if (directInput) {
        return directInput
    }

    const tagsField = await firstVisibleLocator([
        page.getByRole("combobox", { name: /tags/i }),
        page.getByLabel(/tags/i),
    ])

    if (!tagsField) {
        return null
    }

    return firstVisibleLocator([
        tagsField.locator("input"),
        tagsField.locator("textarea"),
        tagsField.locator("[contenteditable='true']"),
    ])
}

/** Opens the Shopify tags editor popover if needed and returns the editable search input. */
const openTagsEditor = async (page: Page) => {
    const existing = await findEditableTagsInput(page)

    if (existing) {
        return existing
    }

    const editButton = await firstEnabledVisibleLocator([
        page.getByRole("button", { name: /edit tags/i }),
        page.getByRole("button", { name: /^tags$/i }),
    ])

    if (!editButton) {
        return null
    }

    await editButton.click()

    const startedAt = Date.now()
    const timeoutMs = 5000

    while (Date.now() - startedAt < timeoutMs) {
        const input = await findEditableTagsInput(page)

        if (input) {
            return input
        }

        await wait(150)
    }

    return null
}

/** Clears any pending text from the Shopify tags input before typing a new tag. */
const clearTagsInput = async (tagsInput: Locator) => {
    await tagsInput.press("ControlOrMeta+A").catch(() => undefined)
    await tagsInput.press("Backspace").catch(() => undefined)
    await tagsInput.press("Delete").catch(() => undefined)
}

/** Waits until Shopify shows the new tag or enables save after tag entry. */
const waitForTagCommit = async (page: Page, tagName: string) => {
    const escapedTagName = escapeRegex(tagName)
    const tagLocator = page.getByText(new RegExp(`^${escapedTagName}$`, "i")).first()
    const saveLocators = [
        page.getByRole("button", { name: /^save$/i }),
        page.getByRole("button", { name: /save/i }),
    ]
    const startedAt = Date.now()
    const timeoutMs = 10000

    while (Date.now() - startedAt < timeoutMs) {
        if (await tagLocator.isVisible().catch(() => false)) {
            return true
        }

        if (await hasEnabledVisibleLocator(saveLocators)) {
            return true
        }

        await wait(200)
    }

    return false
}

/** Waits until Shopify exposes an enabled save button after form edits settle. */
const waitForEnabledSaveButton = async (page: Page) => {
    const saveLocators = [
        page.getByRole("button", { name: /^save$/i }),
        page.getByRole("button", { name: /save/i }),
    ]
    const startedAt = Date.now()
    const timeoutMs = 10000

    while (Date.now() - startedAt < timeoutMs) {
        await waitForLoadingIndicatorsToClear(getLoadingLocators(page))

        const saveButton = await firstEnabledVisibleLocator(saveLocators)

        if (saveButton) {
            return saveButton
        }

        await wait(200)
    }

    return null
}

/** Waits until Shopify confirms the save or the save button returns to an idle state. */
const waitForSaveCompletion = async (page: Page) => {
    const saveConfirmation = page.getByText(/saved|changes saved/i).first()
    const saveLocators = [
        page.getByRole("button", { name: /^save$/i }),
        page.getByRole("button", { name: /save/i }),
    ]
    const startedAt = Date.now()
    const timeoutMs = 15000

    while (Date.now() - startedAt < timeoutMs) {
        await waitForLoadingIndicatorsToClear(getLoadingLocators(page))

        if (await saveConfirmation.isVisible().catch(() => false)) {
            return true
        }

        if (!(await hasEnabledVisibleLocator(saveLocators))) {
            return true
        }

        await wait(200)
    }

    return false
}

/** Checks whether any locator in a list is currently visible and enabled. */
const hasEnabledVisibleLocator = async (locators: Locator[]) => {
    return (await firstEnabledVisibleLocator(locators)) !== null
}

/** Reads the current value from a field-like locator when possible. */
const readLocatorValue = async (locator: Locator | null) => {
    if (!locator) {
        return null
    }

    const inputValue = await locator.inputValue().catch(() => "")

    if (inputValue.trim().length > 0) {
        return inputValue
    }

    const textContent = await locator.textContent().catch(() => "")

    if (textContent?.trim().length) {
        return textContent
    }

    return locator.getAttribute("value")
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

/** Checks whether the CSV status should immediately apply the not-listed tag. */
const hasNotInAmazonStatus = (status: string) => {
    return status.toLowerCase().includes("not in amazon")
}

/** Checks whether the Shopify category should block Amazon listing. */
const shouldBlockCategory = (category: string) => {
    const normalizedCategory = category.toLowerCase()
    return CATEGORY_KEYWORDS.some((keyword) => normalizedCategory.includes(keyword))
}

/** Rejects suspicious category text that looks like a large page extract instead of a field value. */
const isLikelyCategoryValue = (value: string) => {
    const normalizedValue = normalizeText(value)

    if (!normalizedValue || normalizedValue.length > 160) {
        return false
    }

    if (/^\d+\s+metafields?$/i.test(normalizedValue)) {
        return false
    }

    if (/^\d+\s+suggestions?$/i.test(normalizedValue)) {
        return false
    }

    const lowercaseValue = normalizedValue.toLowerCase()

    if (lowercaseValue.includes("metafield") || lowercaseValue.includes("suggestions")) {
        return false
    }

    const matchedPageLabels = CATEGORY_PAGE_LABELS.filter((label) => lowercaseValue.includes(label)).length

    return matchedPageLabels < 2
}

/** Filters anchor descendant text to keep only plausible category breadcrumbs. */
const isAnchorCategoryCandidate = (value: string) => {
    if (!value || value.length > 160) {
        return false
    }

    const lowercaseValue = value.toLowerCase()

    if (/^\d+\s+metafields?$/i.test(value)) {
        return false
    }

    if (/^\d+\s+suggestions?$/i.test(value)) {
        return false
    }

    if (/^category$/i.test(value)) {
        return false
    }

    if (/^category metafields?$/i.test(value)) {
        return false
    }

    if (/^back to /i.test(value)) {
        return false
    }

    if (lowercaseValue.includes("metafield") || lowercaseValue.includes("suggestion")) {
        return false
    }

    if (lowercaseValue.includes("determines tax rates")) {
        return false
    }

    const matchedPageLabels = CATEGORY_PAGE_LABELS.filter((labelText) => lowercaseValue.includes(labelText)).length
    return matchedPageLabels < 2
}

/** Sorts category candidates so the full breadcrumb beats the leaf value or noisy wrappers. */
const compareCategoryCandidates = (left: string, right: string) => {
    const leftHasBreadcrumb = left.toLowerCase().includes(" in ")
    const rightHasBreadcrumb = right.toLowerCase().includes(" in ")

    if (leftHasBreadcrumb !== rightHasBreadcrumb) {
        return leftHasBreadcrumb ? -1 : 1
    }

    return left.length - right.length
}

/** Reads a visible locator value for logging without throwing when the selector misses. */
const readVisibleLocatorSnapshot = async (locator: Locator) => {
    const visibleLocator = await firstVisibleLocator([locator])

    if (!visibleLocator) {
        return null
    }

    const value = await readLocatorValue(visibleLocator)
    return value ? truncateDebugText(normalizeText(value)) : "visible but empty"
}

/** Normalizes extracted UI text before it is used in decisions or logs. */
const normalizeText = (value: string) => {
    return value.replace(/\s+/g, " ").trim()
}

/** Truncates verbose UI text so category debug logs stay readable. */
const truncateDebugText = (value: string) => {
    return value.length > CATEGORY_DEBUG_TEXT_LIMIT ? `${value.slice(0, CATEGORY_DEBUG_TEXT_LIMIT - 3)}...` : value
}

/** Saves a screenshot that can be used to debug a failed barcode run. */
const saveFailureScreenshot = async (page: Page, config: AppConfig, barcode: string) => {
    const safeBarcode = barcode.replace(/[^a-z0-9_-]/gi, "_")
    const screenshotPath = path.join(config.screenshotDir, `${safeBarcode}.png`)
    await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => undefined)
}

/** Formats a per-row result object for the output report. */
const buildResult = (
    row: InputRow,
    result: ProcessResult["result"],
    detail: string,
    removeFromProcessedFile = false,
    exportBarcode = row.barcode,
    productPageOpened = false,
) => {
    return {
        sourceFileName: row.sourceFileName,
        lineNumber: row.lineNumber,
        barcode: row.barcode,
        exportBarcode,
        inputStatus: row.status,
        result,
        detail,
        removeFromProcessedFile,
        productPageOpened,
    } satisfies ProcessResult
}

/** Escapes a string so it can be safely embedded in a regular expression. */
const escapeRegex = (value: string) => {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
