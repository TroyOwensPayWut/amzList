import path from "node:path"
import process from "node:process"

import type { AppConfig, LaunchOptions } from "./types.js"

const SHOPIFY_STORE_DOMAIN = "paywut.myshopify.com"
const SHOPIFY_NOT_LISTED_TAG_NAME = "amz not listed"
const SHOPIFY_DO_NOT_LIST_TAG_NAME = "amz do not list"
const SHOPIFY_LOGIN_TIMEOUT_MS = 180000
const AMAZON_LOGIN_TIMEOUT_MS = 180000
const AMAZON_SELLER_CENTRAL_URL = "https://sellercentral.amazon.com"

/** Builds the full application config from constants and the app's launch options. */
export const buildConfig = (options: LaunchOptions) => {
  const outputRootDir = options.outputRootDir ?? path.resolve(process.cwd(), "output")
  const logsDir = path.join(outputRootDir, "logs")
  const processedProductsDir = path.join(outputRootDir, "processedProducts")
  const inputsDir = options.inputsDir ?? path.resolve(process.cwd(), "inputs")
  const archivedInputsDir = path.join(inputsDir, "archive")
  const screenshotDir = path.join(logsDir, "screenshots")
  const productsUrl = `https://${SHOPIFY_STORE_DOMAIN}/admin/products`

  return {
    ...options,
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
    productsUrl,
  } satisfies AppConfig
}
