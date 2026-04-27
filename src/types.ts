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
}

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
