import fs from "node:fs/promises"
import path from "node:path"

import { detectDelimiter, formatDelimitedLine, getRowsToProcess, parseDelimitedLine, readInputRows } from "./csv.js"
import { buildConfig, parseCliOptions } from "./config.js"
import { initializeShopifySession, processRowsInShopify } from "./shopify.js"
import type { InputRow, ProcessResult } from "./types.js"

/** Runs the CLI workflow that reads rows, tags products, and writes a report. */
const main = async () => {
  const cliOptions = parseCliOptions()
  const config = buildConfig(cliOptions)

  if (config.authOnly) {
    await initializeShopifySession(config)
    console.log("Shopify session is ready and saved in the local browser profile.")
    return
  }

  if (!cliOptions.inputPath) {
    throw new Error("Missing required argument: --input path/to/file.tsv")
  }

  const inputPath = path.resolve(cliOptions.inputPath)
  const rows = await readInputRows(inputPath)
  const rowsToProcess = getRowsToProcess(rows)

  if (rowsToProcess.length === 0) {
    const processedFilePath = await writeProcessedProductsFile(config.processedProductsDir, inputPath, rows, [])
    console.log("No barcodes were found in the input file.")
    console.log(`Processed file written to ${processedFilePath}`)
    return
  }

  console.log(`Loaded ${rows.length} rows and found ${rowsToProcess.length} products to evaluate.`)

  const results = await processRowsInShopify(config, rowsToProcess)
  const [reportPath, processedFilePath] = await Promise.all([
    writeResultsReport(config.logsDir, results),
    writeProcessedProductsFile(config.processedProductsDir, inputPath, rows, results),
  ])

  console.log(`Finished processing ${results.length} barcodes.`)
  console.log(`Run log written to ${reportPath}`)
  console.log(`Processed file written to ${processedFilePath}`)
}

/** Writes a TSV report that can be reviewed after the run completes. */
const writeResultsReport = async (outputDir: string, results: ProcessResult[]) => {
  await fs.mkdir(outputDir, { recursive: true })

  const header = ["line", "barcode", "input_status", "result", "detail"].join("\t")
  const body = results
    .map((result) => {
      return [
        result.lineNumber,
        sanitizeCell(result.barcode),
        sanitizeCell(result.inputStatus),
        result.result,
        sanitizeCell(result.detail),
      ].join("\t")
    })
    .join("\n")

  const filePath = path.join(outputDir, `results-${Date.now()}.tsv`)
  await fs.writeFile(filePath, `${header}\n${body}\n`, "utf8")
  return filePath
}

/** Writes a filtered copy of the original input without removable rows. */
const writeProcessedProductsFile = async (
  outputDir: string,
  inputPath: string,
  rows: InputRow[],
  results: ProcessResult[],
) => {
  await fs.mkdir(outputDir, { recursive: true })

  const removedLineNumbers = new Set<number>(
    results.filter((result) => result.removeFromProcessedFile).map((result) => result.lineNumber),
  )
  const exportBarcodeByLineNumber = new Map<number, string>(
    results.map((result) => [result.lineNumber, result.exportBarcode]),
  )
  const remainingRows = rows.filter((row) => row.barcode.length > 0 && !removedLineNumbers.has(row.lineNumber))
  const filePath = path.join(outputDir, buildProcessedFileName(inputPath))
  const delimiter = detectDelimiter(rows.map((row) => row.rawLine))
  const fileContents = remainingRows
    .map((row) => {
      const exportBarcode = exportBarcodeByLineNumber.get(row.lineNumber)

      if (!exportBarcode || exportBarcode === row.barcode) {
        return row.rawLine
      }

      const fields = parseDelimitedLine(row.rawLine, delimiter)
      fields[0] = exportBarcode
      return formatDelimitedLine(fields, delimiter)
    })
    .join("\n")

  await fs.writeFile(filePath, fileContents.length > 0 ? `${fileContents}\n` : "", "utf8")
  return filePath
}

/** Builds a processed-file name that keeps the original extension when possible. */
const buildProcessedFileName = (inputPath: string) => {
  const parsedPath = path.parse(inputPath)
  const extension = parsedPath.ext === ".csv" || parsedPath.ext === ".tsv" ? parsedPath.ext : ".csv"
  return `${parsedPath.name}-processed-${Date.now()}${extension}`
}

/** Normalizes tab-delimited output cells so the report stays well-formed. */
const sanitizeCell = (value: string) => {
  return value.replace(/[\t\r\n]+/g, " ").trim()
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(message)
  process.exitCode = 1
})
