import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { app, BrowserWindow, WebContentsView, dialog, ipcMain, shell } from "electron"
import { chromium } from "playwright"

import { ensureSellerCentralLoggedIn } from "../dist/amazon.js"
import { buildConfig } from "../dist/config.js"
import { runTagging } from "../dist/run.js"
import { ensureLoggedIn } from "../dist/shopify.js"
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

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// The automation drives the app's OWN Chromium over CDP, so the Shopify/Amazon pages
// live as tabs inside this window instead of an external Chrome.
// ponytail: fixed localhost port; make it configurable if it ever collides.
const CDP_PORT = 9224
app.commandLine.appendSwitch("remote-debugging-port", String(CDP_PORT))

// Shopify/Amazon treat unusual user agents with suspicion — drop the Electron/app tokens.
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/[\d.]+/, "")
  .replace(/\samzList\/[\d.]+/, "")

// Must match the #header height in index.html.
const HEADER_PX = 150

// Keep working files separate from Chromium's own directories within userData.
// Login sessions persist in Electron's userData session automatically.
const storage = initializeStorage(path.join(app.getPath("userData"), "app-data"))

let win = null
const send = (channel, payload) => win?.webContents.send(channel, payload)

// The run loop reports via console.log/error — mirror both into the UI log pane.
for (const level of ["log", "error"]) {
  const original = console[level].bind(console)
  console[level] = (...args) => {
    original(...args)
    send("log", { level, line: args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ") })
  }
}

// --- Embedded tabs ---------------------------------------------------------

const tabs = new Map() // id -> WebContentsView
let tabSeq = 0

const viewBounds = () => {
  const [width, height] = win.getContentSize()
  return { x: 0, y: HEADER_PX, width, height: Math.max(0, height - HEADER_PX) }
}

const createTab = (label, url = "about:blank") => {
  const id = ++tabSeq
  const view = new WebContentsView()
  // Amazon's "Sell this product" opens a popup — embed it as another tab instead of an OS window.
  view.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
    createTab("Amazon popup", popupUrl || "about:blank")
    return { action: "deny" }
  })
  // When the automation closes a page (e.g. the popup after moving to the next product),
  // its webContents is destroyed — drop the matching tab so the tabbar stays in sync.
  view.webContents.on("destroyed", () => removeTab(id))
  win.contentView.addChildView(view)
  view.setBounds(viewBounds())
  tabs.set(id, view)
  send("tab-created", { id, label })
  view.webContents.loadURL(url)
  activateTab(id)
  return view
}

// id null = show the log pane (hide every web view).
const activateTab = (id) => {
  for (const [tabId, view] of tabs) view.setVisible(tabId === id)
  send("tab-active", id)
}

const removeTab = (id) => {
  const view = tabs.get(id)
  if (!view) return
  tabs.delete(id)
  win.contentView.removeChildView(view)
  send("tab-removed", id)
  activateTab(null) // fall back to the log pane
}

const closeAllTabs = () => {
  for (const view of tabs.values()) {
    win.contentView.removeChildView(view)
    view.webContents.close()
  }
  tabs.clear()
  send("tabs-cleared", null)
  activateTab(null)
}

ipcMain.on("activate-tab", (_event, id) => activateTab(id))

// --- Browser session over CDP ----------------------------------------------

const makeConfig = (extra = {}) =>
  buildConfig({
    slowMoMs: 250,
    inputsDir: storage.pendingDir,
    outputRootDir: path.join(storage.dataRoot, "session"),
    ...extra,
  })

let session = null

const getSession = async (config) => {
  if (session) return session

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`, { slowMo: config.slowMoMs })
  const context = browser.contexts()[0] // Electron's default session (persistent)
  context.setDefaultTimeout(30_000)
  context.setDefaultNavigationTimeout(30_000)
  await context.addInitScript("window.__name = function(fn) { return fn; };")

  // Tabs are created by Electron, then matched to the new Playwright page by
  // diffing context.pages() — serialized so two tabs can't race the diff.
  let queue = Promise.resolve()
  const newPage = (label) => {
    const result = queue.then(async () => {
      const before = new Set(context.pages())
      createTab(label ?? "Tab")
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const page = context.pages().find((p) => !before.has(p))
        if (page) return page
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw new Error("Timed out waiting for the new embedded tab to appear over CDP")
    })
    queue = result.catch(() => {})
    return result
  }

  session = {
    context,
    shopifyPage: null,
    amazonPage: null,
    newPage,
    close: async () => {
      session = null
      await browser.close().catch(() => {}) // detaches CDP without killing Electron
      closeAllTabs()
    },
  }
  return session
}

// Session with logged-in Shopify + Amazon tabs — injected into runTagging, reused across runs.
const openElectronSession = async (config) => {
  const s = await getSession(config)
  if (!s.shopifyPage || s.shopifyPage.isClosed()) {
    s.shopifyPage = await s.newPage("Shopify")
    await ensureLoggedIn(s.shopifyPage, config) // waits for manual login/2FA if needed
  }
  if (!s.amazonPage || s.amazonPage.isClosed()) {
    s.amazonPage = await s.newPage("Amazon")
    await ensureSellerCentralLoggedIn(s.amazonPage, config)
  }
  return s
}

// --- UI actions -------------------------------------------------------------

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

/** Sends whether retained failure diagnostics can currently be revealed. */
const sendDiagnosticsAvailability = () => {
  send("diagnostics-available", hasDiagnostics(storage.diagnosticsDir))
}

/**
 * Prompts until the staged export is saved or its discard is explicitly confirmed.
 * @param {string} stagedFilePath
 * @param {string} finalizationPath
 */
const saveProcessedExport = async (stagedFilePath, finalizationPath) => {
  while (true) {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: "Save processed products",
      defaultPath: "ProcessedProducts.csv",
      buttonLabel: "Save Export",
      filters: [{ name: "CSV", extensions: ["csv"] }],
    })

    if (!canceled && filePath) {
      try {
        fs.copyFileSync(stagedFilePath, filePath)
        fs.writeFileSync(finalizationPath, "saved\n", "utf8")
        console.log(`Processed products exported to ${filePath}`)
        return
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.error(`Could not save the export: ${message}`)
        await dialog.showMessageBox(win, {
          type: "error",
          title: "Export could not be saved",
          message: "The processed products export could not be saved.",
          detail: message,
          buttons: ["Choose Another Location"],
        })
        continue
      }
    }

    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      title: "Discard processed products export?",
      message: "Discard this processed products export?",
      detail: "This cannot be undone. The completed export will not be recoverable from amzList.",
      buttons: ["Return to Save", "Discard Export"],
      defaultId: 0,
      cancelId: 0,
    })

    if (response === 1) {
      fs.writeFileSync(finalizationPath, "discarded\n", "utf8")
      console.log("Processed products export discarded.")
      return
    }
  }
}

/** Recovers exports and diagnostics from runs interrupted by an app exit. */
const recoverInterruptedRuns = async () => {
  for (const workspace of listInterruptedRuns(storage)) {
    if (fs.existsSync(workspace.finalizationPath)) {
      removeRunWorkspace(workspace.runRoot)
      continue
    }

    if (fs.existsSync(workspace.processedFilePath)) {
      console.log("A processed products export from an interrupted run is ready to save.")
      await saveProcessedExport(workspace.processedFilePath, workspace.finalizationPath)
    } else if (fs.existsSync(workspace.logsDir)) {
      clearDiagnostics(storage.diagnosticsDir)
      retainDiagnostics(
        storage.diagnosticsDir,
        workspace.logsDir,
        "The run was interrupted before a processed products export was created.",
      )
    } else if (!hasDiagnostics(storage.diagnosticsDir)) {
      retainDiagnostics(
        storage.diagnosticsDir,
        workspace.logsDir,
        "The run was interrupted before a processed products export was created.",
      )
    }

    removeRunWorkspace(workspace.runRoot)
  }

  sendDiagnosticsAvailability()
}

/** Runs the pending import batch and finalizes its private workspace. */
const executeRun = async () => {
  const workspace = beginRun(storage)
  if (!workspace) {
    console.log("No input CSV files are waiting to be processed.")
    return
  }

  clearDiagnostics(storage.diagnosticsDir)
  sendDiagnosticsAvailability()

  let processingFinished = false
  let workspaceFinalized = false

  try {
    const summary = await runTagging(
      makeConfig({ inputsDir: workspace.inputsDir, outputRootDir: workspace.outputRootDir }),
      promptTag,
      openElectronSession,
    )
    processingFinished = true

    if (!summary) {
      workspaceFinalized = true
      return
    }

    if (summary.failedFiles.length > 0) {
      retainDiagnostics(storage.diagnosticsDir, workspace.logsDir)
    }

    sendDiagnosticsAvailability()

    if (summary.processedFilePath) {
      await saveProcessedExport(summary.processedFilePath, workspace.finalizationPath)
    }

    workspaceFinalized = true
  } catch (error) {
    if (processingFinished) throw error

    const message = error instanceof Error ? error.message : String(error)
    retainDiagnostics(storage.diagnosticsDir, workspace.logsDir, message)
    sendDiagnosticsAvailability()
    workspaceFinalized = true
    throw error
  } finally {
    if (workspaceFinalized) removeRunWorkspace(workspace.runRoot)
  }
}

ipcMain.on("start-run", () => runTask(executeRun))
ipcMain.on("start-auth", () =>
  runTask(async () => {
    await openElectronSession(makeConfig())
    console.log("Sessions saved. You can start a run.")
  }),
)

/**
 * Copies selected or dropped CSVs into private pending storage.
 * @param {string[]} paths
 */
const importCsvs = (paths) => {
  const importedCount = importCsvFiles(storage.pendingDir, paths)
  console.log(`Added ${importedCount} CSV file(s) to amzList.`)
  return importedCount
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
ipcMain.handle("has-diagnostics", () => hasDiagnostics(storage.diagnosticsDir))
ipcMain.handle("reveal-diagnostics", () => {
  if (!hasDiagnostics(storage.diagnosticsDir)) return false
  shell.showItemInFolder(storage.diagnosticsDir)
  return true
})

const appIcon = path.join(__dirname, "icon.png")

app.whenReady().then(() => {
  // Dock icon in dev (packaged builds get their icon from the app bundle).
  if (process.platform === "darwin" && app.dock) app.dock.setIcon(appIcon)
  win = new BrowserWindow({
    width: 1440,
    height: 960,
    title: "amzList",
    icon: appIcon, // used on Windows/Linux; ignored on macOS
    webPreferences: { preload: path.join(__dirname, "preload.cjs") },
  })
  win.on("resize", () => {
    for (const view of tabs.values()) view.setBounds(viewBounds())
  })
  win.webContents.on("did-finish-load", handleRendererReady)
  win.loadFile(path.join(__dirname, "index.html"))
})

/** Recovers interrupted work after the renderer is ready to display status. */
function handleRendererReady() {
  runTask(recoverInterruptedRuns)
}

// Quitting stops active automation; private work is reconciled on the next launch.
app.on("window-all-closed", () => app.quit())
