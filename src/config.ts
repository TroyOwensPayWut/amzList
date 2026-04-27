import path from "node:path"
import process from "node:process"
import dotenv from "dotenv"

import type { AppConfig, CliOptions } from "./types.js"

dotenv.config()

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

/** Builds the full application config from env vars and CLI flags. */
export const buildConfig = (cliOptions: CliOptions) => {
  const shopDomain = getRequiredEnv("SHOPIFY_STORE_DOMAIN")
  const notListedTagName = process.env.SHOPIFY_NOT_LISTED_TAG_NAME?.trim() || process.env.SHOPIFY_TAG_NAME?.trim() || "amz not listed"
  const doNotListTagName = process.env.SHOPIFY_DO_NOT_LIST_TAG_NAME?.trim() || "amz do not list"
  const loginTimeoutMs = Number(process.env.SHOPIFY_LOGIN_TIMEOUT_MS || "180000")
  const amazonLoginTimeoutMs = Number(process.env.AMAZON_LOGIN_TIMEOUT_MS || "180000")
  const amazonSellerCentralUrl = process.env.AMAZON_SELLER_CENTRAL_URL?.trim() || "https://sellercentral.amazon.com"
  const outputRootDir = path.resolve(process.cwd(), "output")
  const logsDir = path.join(outputRootDir, "logs")
  const processedProductsDir = path.join(outputRootDir, "processedProducts")
  const inputsDir = path.resolve(process.cwd(), "inputs")
  const archivedInputsDir = path.join(inputsDir, "archive")
  const screenshotDir = path.join(logsDir, "screenshots")
  const profileDir = path.resolve(process.cwd(), ".auth", "profile")
  const amazonProfileDir = path.resolve(process.cwd(), ".auth", "amazon-profile")
  const productsUrl = `https://${shopDomain}/admin/products`
  const browserChannel = getOptionalBrowserChannel()

  if (!Number.isFinite(loginTimeoutMs) || loginTimeoutMs < 30000) {
    throw new Error("SHOPIFY_LOGIN_TIMEOUT_MS must be a number greater than or equal to 30000")
  }

  if (!Number.isFinite(amazonLoginTimeoutMs) || amazonLoginTimeoutMs < 30000) {
    throw new Error("AMAZON_LOGIN_TIMEOUT_MS must be a number greater than or equal to 30000")
  }

  try {
    new URL(amazonSellerCentralUrl)
  } catch {
    throw new Error("AMAZON_SELLER_CENTRAL_URL must be a valid URL")
  }

  return {
    ...cliOptions,
    shopDomain,
    notListedTagName,
    doNotListTagName,
    loginTimeoutMs,
    amazonLoginTimeoutMs,
    amazonSellerCentralUrl,
    outputRootDir,
    logsDir,
    processedProductsDir,
    inputsDir,
    archivedInputsDir,
    screenshotDir,
    profileDir,
    amazonProfileDir,
    productsUrl,
    browserChannel,
  } satisfies AppConfig
}

/** Reads and validates the optional browser channel env var. */
const getOptionalBrowserChannel = () => {
  const channel = process.env.SHOPIFY_BROWSER_CHANNEL?.trim()

  if (!channel) {
    return undefined
  }

  if (channel === "chrome" || channel === "msedge") {
    return channel
  }

  throw new Error("SHOPIFY_BROWSER_CHANNEL must be 'chrome' or 'msedge' when it is set")
}

/** Reads an env var and fails fast when it is not configured. */
const getRequiredEnv = (name: string) => {
  const value = process.env[name]?.trim()

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }

  return value
}
