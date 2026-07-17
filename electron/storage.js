import fs from "node:fs"
import path from "node:path"
import { randomUUID } from "node:crypto"

/** @typedef {{ dataRoot: string, pendingDir: string, runsDir: string, diagnosticsDir: string }} StoragePaths */
/** @typedef {{ runRoot: string, inputsDir: string, outputRootDir: string, logsDir: string, processedFilePath: string, finalizationPath: string }} RunWorkspace */

/**
 * Creates the app's private storage directories.
 * @param {string} dataRoot
 * @returns {StoragePaths}
 */
export const initializeStorage = (dataRoot) => {
  const pendingDir = path.join(dataRoot, "pending")
  const runsDir = path.join(dataRoot, "runs")
  const diagnosticsDir = path.join(dataRoot, "diagnostics")

  fs.mkdirSync(pendingDir, { recursive: true })
  fs.mkdirSync(runsDir, { recursive: true })

  return { dataRoot, pendingDir, runsDir, diagnosticsDir }
}

/**
 * Copies CSVs into uniquely identified pending-import directories.
 * @param {string} pendingDir
 * @param {string[]} sourcePaths
 * @returns {number}
 */
export const importCsvFiles = (pendingDir, sourcePaths) => {
  const csvPaths = sourcePaths.filter((sourcePath) => sourcePath.toLowerCase().endsWith(".csv"))

  for (const sourcePath of csvPaths) {
    const importDir = path.join(pendingDir, randomUUID())
    fs.mkdirSync(importDir, { recursive: true })
    fs.copyFileSync(sourcePath, path.join(importDir, path.basename(sourcePath)))
  }

  return csvPaths.length
}

/**
 * Moves all currently pending imports into an isolated run workspace.
 * @param {StoragePaths} storage
 * @returns {RunWorkspace | null}
 */
export const beginRun = (storage) => {
  if (!hasPendingImports(storage.pendingDir)) return null

  const runRoot = path.join(storage.runsDir, `${Date.now()}-${randomUUID()}`)
  const inputsDir = path.join(runRoot, "inputs")
  const outputRootDir = path.join(runRoot, "output")

  fs.mkdirSync(runRoot, { recursive: true })
  fs.renameSync(storage.pendingDir, inputsDir)
  fs.mkdirSync(storage.pendingDir, { recursive: true })

  return {
    runRoot,
    inputsDir,
    outputRootDir,
    logsDir: path.join(outputRootDir, "logs"),
    processedFilePath: path.join(outputRootDir, "processedProducts", "ProcessedProducts.csv"),
    finalizationPath: path.join(runRoot, "finalized"),
  }
}

/**
 * Lists private workspaces left by interrupted runs, oldest first.
 * @param {StoragePaths} storage
 * @returns {RunWorkspace[]}
 */
export const listInterruptedRuns = (storage) => {
  return fs
    .readdirSync(storage.runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const runRoot = path.join(storage.runsDir, entry.name)
      const outputRootDir = path.join(runRoot, "output")
      return {
        runRoot,
        inputsDir: path.join(runRoot, "inputs"),
        outputRootDir,
        logsDir: path.join(outputRootDir, "logs"),
        processedFilePath: path.join(outputRootDir, "processedProducts", "ProcessedProducts.csv"),
        finalizationPath: path.join(runRoot, "finalized"),
      }
    })
    .sort((left, right) => left.runRoot.localeCompare(right.runRoot))
}

/**
 * Reports whether at least one imported CSV is waiting for a run.
 * @param {string} pendingDir
 * @returns {boolean}
 */
const hasPendingImports = (pendingDir) => {
  return fs.readdirSync(pendingDir, { withFileTypes: true }).some((entry) => {
    if (!entry.isDirectory()) return entry.isFile() && entry.name.toLowerCase().endsWith(".csv")

    return fs
      .readdirSync(path.join(pendingDir, entry.name), { withFileTypes: true })
      .some((child) => child.isFile() && child.name.toLowerCase().endsWith(".csv"))
  })
}

/**
 * Replaces retained diagnostics with the supplied run's logs and optional fatal error.
 * @param {string} diagnosticsDir
 * @param {string} logsDir
 * @param {string} [fatalError]
 * @returns {void}
 */
export const retainDiagnostics = (diagnosticsDir, logsDir, fatalError) => {
  fs.rmSync(diagnosticsDir, { recursive: true, force: true })

  if (fs.existsSync(logsDir)) {
    fs.renameSync(logsDir, diagnosticsDir)
  } else {
    fs.mkdirSync(diagnosticsDir, { recursive: true })
  }

  if (fatalError) {
    fs.writeFileSync(path.join(diagnosticsDir, "failure.txt"), `${fatalError}\n`, "utf8")
  }
}

/**
 * Deletes any previously retained failed-run diagnostics.
 * @param {string} diagnosticsDir
 * @returns {void}
 */
export const clearDiagnostics = (diagnosticsDir) => {
  fs.rmSync(diagnosticsDir, { recursive: true, force: true })
}

/**
 * Reports whether retained diagnostics are available to reveal.
 * @param {string} diagnosticsDir
 * @returns {boolean}
 */
export const hasDiagnostics = (diagnosticsDir) => {
  return fs.existsSync(diagnosticsDir) && fs.readdirSync(diagnosticsDir).length > 0
}

/**
 * Deletes a finalized or failed private run workspace.
 * @param {string} runRoot
 * @returns {void}
 */
export const removeRunWorkspace = (runRoot) => {
  fs.rmSync(runRoot, { recursive: true, force: true })
}
