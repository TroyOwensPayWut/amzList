import fs from "node:fs/promises"
import path from "node:path"
import { detectDelimiter, formatDelimitedLine, getRowsToProcess, parseDelimitedLine, readInputRows } from "./csv.js"
import type { OpenSession } from "./session.js"
import { processRowFilesInShopify } from "./shopify.js"
import type { AppConfig, InputRow, ProcessResult, PromptTag, TaggingRunSummary } from "./types.js"

/** Reads input CSVs, tags products in Shopify, and writes reports (the Electron app injects prompt + session). */
export const runTagging = async (config: AppConfig, promptTag: PromptTag, openSession: OpenSession) => {
  await fs.mkdir(config.inputsDir, { recursive: true })

  const inputFilePaths = await listInputFilePaths(config.inputsDir)

  if (inputFilePaths.length === 0) {
    console.log(`No input CSV files were found in ${config.inputsDir}`)
    return null
  }

  console.log(`Found ${inputFilePaths.length} input CSV file(s) in ${config.inputsDir}.`)

  const successfulFiles: SuccessfulFileRun[] = []
  const failedFiles: FailedFileRun[] = []
  const pendingFileRuns: PendingFileRun[] = []

  for (const inputFilePath of inputFilePaths) {
    try {
      const rows = await readInputRows(inputFilePath)
      pendingFileRuns.push({
        inputFilePath,
        sourceFileName: path.basename(inputFilePath),
        rows,
        rowsToProcess: getRowsToProcess(rows),
      })
    } catch (error) {
      failedFiles.push({
        inputFilePath,
        sourceFileName: path.basename(inputFilePath),
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  for (const failedFile of failedFiles) {
    console.error(`Failed to read ${failedFile.sourceFileName}: ${failedFile.message}`)
  }

  if (pendingFileRuns.length > 0) {
    const rowGroups = pendingFileRuns.map((fileRun) => fileRun.rowsToProcess)
    const session = await openSession(config)
    let perFileOutcomes
    try {
      perFileOutcomes = await processRowFilesInShopify(session, config, rowGroups, promptTag)
    } finally {
      await session.close()
    }

    for (let index = 0; index < pendingFileRuns.length; index += 1) {
      const fileRun = pendingFileRuns[index]
      const outcome = perFileOutcomes[index]

      if (outcome?.error) {
        failedFiles.push({
          inputFilePath: fileRun.inputFilePath,
          sourceFileName: fileRun.sourceFileName,
          message: outcome.error,
        })
        console.error(`Failed to process ${fileRun.sourceFileName}: ${outcome.error}`)
        continue
      }

      const results = outcome?.results ?? []

      try {
        const remainingRows = getRemainingRowsForExport(fileRun.rows, results)
        successfulFiles.push({
          sourceFileName: fileRun.sourceFileName,
          rows: fileRun.rows,
          results,
          remainingRows,
        })

        console.log(
          `Completed ${fileRun.sourceFileName}: ${results.length} barcode(s) evaluated, ${remainingRows.length} row(s) kept for ProcessedProducts.csv`,
        )
      } catch (error) {
        failedFiles.push({
          inputFilePath: fileRun.inputFilePath,
          sourceFileName: fileRun.sourceFileName,
          message: error instanceof Error ? error.message : String(error),
        })
        console.error(`Failed to finalize ${fileRun.sourceFileName}: ${failedFiles[failedFiles.length - 1].message}`)
      }
    }
  }

  const allResults = successfulFiles.flatMap((fileRun) => fileRun.results)
  const remainingRows = successfulFiles.flatMap((fileRun) => fileRun.remainingRows)
  const [reportPath, processedFilePath] = await Promise.all([
    writeResultsReport(config.logsDir, allResults),
    successfulFiles.length > 0
      ? writeProcessedProductsFile(config.processedProductsDir, remainingRows)
      : Promise.resolve(null),
    writeFailureReport(config.logsDir, failedFiles),
  ])

  const totalEvaluatedRows = successfulFiles.reduce((count, fileRun) => count + fileRun.results.length, 0)
  console.log(`Finished processing ${successfulFiles.length} file(s); ${failedFiles.length} file(s) failed.`)
  console.log(`Evaluated ${totalEvaluatedRows} barcode row(s) across successful files.`)
  console.log(`Run log written to ${reportPath}`)
  if (processedFilePath) console.log(`Processed file staged at ${processedFilePath}`)

  if (failedFiles.length > 0) {
    process.exitCode = 1
  }

  return {
    successfulFileCount: successfulFiles.length,
    failedFiles: failedFiles.map(({ sourceFileName, message }) => ({ sourceFileName, message })),
    evaluatedRowCount: totalEvaluatedRows,
    reportPath,
    processedFilePath,
  } satisfies TaggingRunSummary
}

/** Writes a TSV report that can be reviewed after the run completes. */
const writeResultsReport = async (outputDir: string, results: ProcessResult[]) => {
  await fs.mkdir(outputDir, { recursive: true })

  const header = ["source_file", "line", "barcode", "input_status", "result", "detail"].join("\t")
  const body = results
    .map((result) => {
      return [
        sanitizeCell(result.sourceFileName),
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

/** Writes the combined filtered CSV for all successfully processed input files. */
const writeProcessedProductsFile = async (outputDir: string, rows: ExportRow[]) => {
  await fs.mkdir(outputDir, { recursive: true })

  const filePath = path.join(outputDir, "ProcessedProducts.csv")
  const fileContents = rows
    .map((row) => {
      return formatDelimitedLine(row.fields, ",")
    })
    .join("\n")

  await fs.writeFile(filePath, fileContents.length > 0 ? `${fileContents}\n` : "", "utf8")
  return filePath
}

/** Writes failed source filenames and errors for retained diagnostics. */
const writeFailureReport = async (outputDir: string, failedFiles: FailedFileRun[]) => {
  if (failedFiles.length === 0) return null

  await fs.mkdir(outputDir, { recursive: true })
  const header = ["source_file", "error"].join("\t")
  const body = failedFiles
    .map(({ sourceFileName, message }) => [sanitizeCell(sourceFileName), sanitizeCell(message)].join("\t"))
    .join("\n")
  const filePath = path.join(outputDir, "failures.tsv")
  await fs.writeFile(filePath, `${header}\n${body}\n`, "utf8")
  return filePath
}

/** Returns the list of batch input CSV files in deterministic order. */
const listInputFilePaths = async (inputsDir: string) => {
  const entries = await fs.readdir(inputsDir, { withFileTypes: true })

  const nestedPaths = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(inputsDir, entry.name)
      if (entry.isFile()) return entry.name.toLowerCase().endsWith(".csv") ? [entryPath] : []
      if (!entry.isDirectory()) return []

      const children = await fs.readdir(entryPath, { withFileTypes: true })
      return children
        .filter((child) => child.isFile() && child.name.toLowerCase().endsWith(".csv"))
        .map((child) => path.join(entryPath, child.name))
    }),
  )

  return nestedPaths.flat().sort((left, right) => left.localeCompare(right))
}

/** Builds the combined processed-export rows for a single source file. */
const getRemainingRowsForExport = (rows: InputRow[], results: ProcessResult[]) => {
  const removedLineNumbers = new Set<number>(
    results.filter((result) => result.removeFromProcessedFile).map((result) => result.lineNumber),
  )
  const exportBarcodeByLineNumber = new Map<number, string>(
    results.map((result) => [result.lineNumber, result.exportBarcode]),
  )
  const delimiter = detectDelimiter(rows.map((row) => row.rawLine))

  return rows
    .filter((row) => row.barcode.length > 0 && !removedLineNumbers.has(row.lineNumber))
    .map((row) => {
      const fields = parseDelimitedLine(row.rawLine, delimiter)
      const exportBarcode = exportBarcodeByLineNumber.get(row.lineNumber)

      if (exportBarcode) {
        fields[0] = exportBarcode
      }

      return {
        sourceFileName: row.sourceFileName,
        fields,
      } satisfies ExportRow
    })
}

/** Normalizes tab-delimited output cells so the report stays well-formed. */
const sanitizeCell = (value: string) => {
  return value.replace(/[\t\r\n]+/g, " ").trim()
}

type PendingFileRun = {
  inputFilePath: string
  sourceFileName: string
  rows: InputRow[]
  rowsToProcess: InputRow[]
}

type SuccessfulFileRun = {
  sourceFileName: string
  rows: InputRow[]
  results: ProcessResult[]
  remainingRows: ExportRow[]
}

type FailedFileRun = {
  inputFilePath: string
  sourceFileName: string
  message: string
}

type ExportRow = {
  sourceFileName: string
  fields: string[]
}
