import path from "node:path"
import process from "node:process"

import type { AppConfig, CliOptions } from "./types.js"

const SHOPIFY_STORE_DOMAIN = "paywut.myshopify.com"
const SHOPIFY_NOT_LISTED_TAG_NAME = "amz not listed"
const SHOPIFY_DO_NOT_LIST_TAG_NAME = "amz do not list"
const SHOPIFY_LOGIN_TIMEOUT_MS = 180000
const AMAZON_LOGIN_TIMEOUT_MS = 180000
const AMAZON_SELLER_CENTRAL_URL = "https://sellercentral.amazon.com"
// "chrome" uses the user's installed Google Chrome. undefined would need Playwright's
// downloaded Chromium, which packaged end users won't have. Google Chrome must be installed.
const SHOPIFY_BROWSER_CHANNEL: "chrome" | "msedge" | undefined = "chrome"

/** Parses CLI flags into normalized script options. */
export const parseCliOptions = () => {
  const args = process.argv.slice(2)
  const options: Partial<CliOptions> = {
    dryRun: false,
    headless: false,
    authOnly: false,
    slowMoMs: 250,
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]

    if (arg === "--dry-run") {
      options.dryRun = true
      continue
    }

    if (arg === "--headless") {
      options.headless = true
      continue
    }

    if (arg === "--auth-only") {
      options.authOnly = true
      continue
    }

    if (arg === "--slow-mo") {
      const nextValue = Number(args[index + 1])

      if (!Number.isFinite(nextValue) || nextValue < 0) {
        throw new Error("--slow-mo must be a non-negative number of milliseconds")
      }

      options.slowMoMs = nextValue
      index += 1
      continue
    }

    throw new Error(`Unknown argument: ${arg}`)
  }

  return options as CliOptions
}

/** Builds the full application config from constants and CLI flags. */
export const buildConfig = (cliOptions: CliOptions) => {
  const outputRootDir = cliOptions.outputRootDir ?? path.resolve(process.cwd(), "output")
  const logsDir = path.join(outputRootDir, "logs")
  const processedProductsDir = path.join(outputRootDir, "processedProducts")
  const inputsDir = cliOptions.inputsDir ?? path.resolve(process.cwd(), "inputs")
  const archivedInputsDir = path.join(inputsDir, "archive")
  const screenshotDir = path.join(logsDir, "screenshots")
  const profileDir = cliOptions.profileDir ?? path.resolve(process.cwd(), ".auth", "profile")
  const productsUrl = `https://${SHOPIFY_STORE_DOMAIN}/admin/products`

  return {
    ...cliOptions,
    shopDomain: SHOPIFY_STORE_DOMAIN,
    notListedTagName: SHOPIFY_NOT_LISTED_TAG_NAME,
    doNotListTagName: SHOPIFY_DO_NOT_LIST_TAG_NAME,
    loginTimeoutMs: SHOPIFY_LOGIN_TIMEOUT_MS,
    amazonLoginTimeoutMs: AMAZON_LOGIN_TIMEOUT_MS,
    amazonSellerCentralUrl: AMAZON_SELLER_CENTRAL_URL,
    outputRootDir,
    logsDir,
    processedProductsDir,
    inputsDir,
    archivedInputsDir,
    screenshotDir,
    profileDir,
    productsUrl,
    browserChannel: SHOPIFY_BROWSER_CHANNEL,
  } satisfies AppConfig
}
