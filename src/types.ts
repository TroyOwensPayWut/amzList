export type InputRow = {
  sourceFileName: string
  sourceFilePath: string
  lineNumber: number
  barcode: string
  status: string
  rawLine: string
}

export type CliOptions = {
  dryRun: boolean
  headless: boolean
  authOnly: boolean
  slowMoMs: number
  // Optional path overrides so the Electron app can redirect data out of process.cwd().
  profileDir?: string
  inputsDir?: string
  outputRootDir?: string
}

/** One operator menu choice: a human label and the Shopify tag it applies ("" = skip). */
export type TagOption = { label: string; tag: string }

/** Asks the operator which tag to apply to a product; returns the tag ("" = skip, keep in CSV). */
export type PromptTag = (
  row: { sourceFileName: string; lineNumber: number; barcode: string },
  options: TagOption[],
) => Promise<string>

export type AppConfig = {
  shopDomain: string
  notListedTagName: string
  doNotListTagName: string
  loginTimeoutMs: number
  outputRootDir: string
  logsDir: string
  processedProductsDir: string
  inputsDir: string
  archivedInputsDir: string
  screenshotDir: string
  profileDir: string
  productsUrl: string
  amazonSellerCentralUrl: string
  amazonLoginTimeoutMs: number
  browserChannel?: "chrome" | "msedge"
} & CliOptions

export type ResultStatus =
  | "tagged"
  | "already_tagged"
  | "skipped"
  | "not_found"
  | "multiple_matches"
  | "error"

export type ProcessResult = {
  sourceFileName: string
  lineNumber: number
  barcode: string
  exportBarcode: string
  inputStatus: string
  result: ResultStatus
  detail: string
  removeFromProcessedFile: boolean
  productPageOpened: boolean
}

export type SearchMatch = {
  href: string
  label: string
}
