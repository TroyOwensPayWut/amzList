import fs from "node:fs/promises"
import path from "node:path"

import { getRowsToProcess, readInputRows } from "./csv.js"
import { buildConfig, parseCliOptions } from "./config.js"
import { initializeShopifySession, processRowsInShopify } from "./shopify.js"
import type { ProcessResult } from "./types.js"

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

  const rows = await readInputRows(path.resolve(cliOptions.inputPath))
  const rowsToProcess = getRowsToProcess(rows)

  if (rowsToProcess.length === 0) {
    console.log("No barcodes were found in the input file.")
    return
  }

  console.log(`Loaded ${rows.length} rows and found ${rowsToProcess.length} products to evaluate.`)

  const results = await processRowsInShopify(config, rowsToProcess)
  const reportPath = await writeResultsReport(config.outputDir, results)

  console.log(`Finished processing ${results.length} barcodes.`)
  console.log(`Report written to ${reportPath}`)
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

/** Normalizes tab-delimited output cells so the report stays well-formed. */
const sanitizeCell = (value: string) => {
  return value.replace(/[\t\r\n]+/g, " ").trim()
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(message)
  process.exitCode = 1
})
