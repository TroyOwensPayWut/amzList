import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import {
  beginRun,
  clearDiagnostics,
  hasDiagnostics,
  importCsvFiles,
  initializeStorage,
  listInterruptedRuns,
  removeRunWorkspace,
  retainDiagnostics,
} from "./storage.js"

/**
 * Creates an isolated temporary directory and registers its cleanup.
 * @param {import("node:test").TestContext} context
 */
const makeTempDir = (context) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "amzlist-storage-"))
  context.after(() => fs.rmSync(tempDir, { recursive: true, force: true }))
  return tempDir
}

/** Verifies duplicate filenames remain distinct and active-run cleanup spares later imports. */
test("isolates duplicate imports in a run workspace", (context) => {
  const tempDir = makeTempDir(context)
  const sourceOneDir = path.join(tempDir, "source-one")
  const sourceTwoDir = path.join(tempDir, "source-two")
  fs.mkdirSync(sourceOneDir)
  fs.mkdirSync(sourceTwoDir)
  fs.writeFileSync(path.join(sourceOneDir, "products.csv"), "one\n")
  fs.writeFileSync(path.join(sourceTwoDir, "products.csv"), "two\n")

  const storage = initializeStorage(path.join(tempDir, "app-data"))
  assert.equal(
    importCsvFiles(storage.pendingDir, [
      path.join(sourceOneDir, "products.csv"),
      path.join(sourceTwoDir, "products.csv"),
    ]),
    2,
  )

  const workspace = beginRun(storage)
  assert.ok(workspace)
  const importDirs = fs.readdirSync(workspace.inputsDir)
  assert.equal(importDirs.length, 2)
  assert.deepEqual(
    importDirs.map((directory) => fs.readdirSync(path.join(workspace.inputsDir, directory))),
    [["products.csv"], ["products.csv"]],
  )

  importCsvFiles(storage.pendingDir, [path.join(sourceOneDir, "products.csv")])
  removeRunWorkspace(workspace.runRoot)
  assert.equal(fs.readdirSync(storage.pendingDir).length, 1)
})

/** Verifies app restart preserves a workspace until its export can be finalized. */
test("preserves interrupted run workspaces across initialization", (context) => {
  const tempDir = makeTempDir(context)
  const sourcePath = path.join(tempDir, "products.csv")
  fs.writeFileSync(sourcePath, "one\n")

  const dataRoot = path.join(tempDir, "app-data")
  const storage = initializeStorage(dataRoot)
  importCsvFiles(storage.pendingDir, [sourcePath])
  const workspace = beginRun(storage)
  assert.ok(workspace)
  fs.mkdirSync(path.dirname(workspace.processedFilePath), { recursive: true })
  fs.writeFileSync(workspace.processedFilePath, "processed\n")

  const restartedStorage = initializeStorage(dataRoot)
  const interruptedRuns = listInterruptedRuns(restartedStorage)
  assert.equal(interruptedRuns.length, 1)
  assert.equal(fs.readFileSync(interruptedRuns[0].processedFilePath, "utf8"), "processed\n")
})

/** Verifies retained diagnostics are bounded to the latest failed run. */
test("replaces and clears retained diagnostics", (context) => {
  const tempDir = makeTempDir(context)
  const storage = initializeStorage(path.join(tempDir, "app-data"))
  const firstLogs = path.join(tempDir, "first-logs")
  const secondLogs = path.join(tempDir, "second-logs")
  fs.mkdirSync(firstLogs)
  fs.mkdirSync(secondLogs)
  fs.writeFileSync(path.join(firstLogs, "first.tsv"), "first\n")
  fs.writeFileSync(path.join(secondLogs, "second.tsv"), "second\n")

  retainDiagnostics(storage.diagnosticsDir, firstLogs)
  assert.equal(hasDiagnostics(storage.diagnosticsDir), true)
  assert.deepEqual(fs.readdirSync(storage.diagnosticsDir), ["first.tsv"])

  retainDiagnostics(storage.diagnosticsDir, secondLogs, "failed")
  assert.deepEqual(fs.readdirSync(storage.diagnosticsDir).sort(), ["failure.txt", "second.tsv"])

  clearDiagnostics(storage.diagnosticsDir)
  assert.equal(hasDiagnostics(storage.diagnosticsDir), false)
})
