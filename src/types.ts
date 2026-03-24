export type InputRow = {
  lineNumber: number
  barcode: string
  status: string
  rawLine: string
}

export type CliOptions = {
  inputPath?: string
  dryRun: boolean
  headless: boolean
  authOnly: boolean
  slowMoMs: number
}

export type AppConfig = {
  shopDomain: string
  notListedTagName: string
  doNotListTagName: string
  loginTimeoutMs: number
  outputRootDir: string
  logsDir: string
  processedProductsDir: string
  screenshotDir: string
  profileDir: string
  productsUrl: string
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
  lineNumber: number
  barcode: string
  exportBarcode: string
  inputStatus: string
  result: ResultStatus
  detail: string
  removeFromProcessedFile: boolean
}

export type SearchMatch = {
  href: string
  label: string
}
