import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { app, BrowserWindow, dialog, ipcMain, shell } from "electron"

import { buildConfig } from "../dist/config.js"
import { runTagging } from "../dist/run.js"
import { runAuthOnly } from "../dist/shopify.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// cwd is "/" in a packaged app, so pin every path explicitly.
// Profile lives in the app's own data folder; CSVs in ~/Documents/amzList so the user can find
// them in Finder; results go to ~/Downloads/amzList where downloads normally land.
const profileDir = path.join(app.getPath("userData"), "profile")
const inputsDir = path.join(app.getPath("documents"), "amzList", "inputs")
const outputRootDir = path.join(app.getPath("downloads"), "amzList")

for (const dir of [profileDir, inputsDir, outputRootDir]) {
  fs.mkdirSync(dir, { recursive: true })
}

let win = null
const send = (channel, payload) => win?.webContents.send(channel, payload)

// The whole CLI reports via console.log/error — mirror both into the UI log pane.
for (const level of ["log", "error"]) {
  const original = console[level].bind(console)
  console[level] = (...args) => {
    original(...args)
    send("log", { level, line: args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ") })
  }
}

const makeConfig = (extra = {}) =>
  buildConfig({
    dryRun: false,
    headless: false,
    authOnly: false,
    slowMoMs: 250,
    profileDir,
    inputsDir,
    outputRootDir,
    ...extra,
  })

// The run loop asks which tag to apply per product; forward to the renderer and wait for the click.
const promptTag = (row, options) =>
  new Promise((resolve) => {
    send("prompt", { row, options })
    ipcMain.once("prompt-response", (_event, tag) => resolve(tag))
  })

let busy = false
const runTask = async (task) => {
  if (busy) return
  busy = true
  send("busy", true)
  try {
    await task()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
  } finally {
    busy = false
    send("busy", false)
  }
}

ipcMain.on("start-run", (_event, { dryRun } = {}) => runTask(() => runTagging(makeConfig({ dryRun: !!dryRun }), promptTag)))
ipcMain.on("start-auth", () =>
  runTask(async () => {
    await runAuthOnly(makeConfig())
    console.log("Sessions saved. You can start a run.")
  }),
)

// Copy CSVs (picked or drag-dropped) into the inputs folder the run reads from.
const importCsvs = (paths) => {
  const csvs = paths.filter((p) => p.toLowerCase().endsWith(".csv"))
  for (const src of csvs) {
    fs.copyFileSync(src, path.join(inputsDir, path.basename(src)))
  }
  console.log(`Added ${csvs.length} CSV file(s) to ${inputsDir}`)
  return csvs.length
}

ipcMain.handle("add-files", (_event, paths) => importCsvs(paths))
ipcMain.handle("add-csv", async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: "Add CSV files",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "CSV", extensions: ["csv"] }],
  })
  if (canceled) return 0
  return importCsvs(filePaths)
})
ipcMain.handle("open-output", () => shell.openPath(outputRootDir))

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 780,
    height: 700,
    title: "amzList",
    webPreferences: { preload: path.join(__dirname, "preload.cjs") },
  })
  win.loadFile(path.join(__dirname, "index.html"))
})

// ponytail: quitting mid-run just kills the process; Chrome closes with it, staged-only changes are dropped.
app.on("window-all-closed", () => app.quit())
