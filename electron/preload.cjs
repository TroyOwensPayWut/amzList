const { contextBridge, ipcRenderer, webUtils } = require("electron")

contextBridge.exposeInMainWorld("amzList", {
  startRun: () => ipcRenderer.send("start-run"),
  startAuth: () => ipcRenderer.send("start-auth"),
  respond: (tag) => ipcRenderer.send("prompt-response", tag),
  addCsvDialog: () => ipcRenderer.invoke("add-csv"),
  addFiles: (paths) => ipcRenderer.invoke("add-files", paths),
  /** Reports whether failure diagnostics can be revealed. */
  hasDiagnostics: () => ipcRenderer.invoke("has-diagnostics"),
  /** Reveals retained failure diagnostics in the platform file browser. */
  revealDiagnostics: () => ipcRenderer.invoke("reveal-diagnostics"),
  // File.path was removed from renderer File objects; this is the supported way to resolve a drop.
  pathForFile: (file) => webUtils.getPathForFile(file),
  activateTab: (id) => ipcRenderer.send("activate-tab", id),
  onLog: (cb) => ipcRenderer.on("log", (_e, entry) => cb(entry)),
  onPrompt: (cb) => ipcRenderer.on("prompt", (_e, payload) => cb(payload)),
  onBusy: (cb) => ipcRenderer.on("busy", (_e, busy) => cb(busy)),
  onTabCreated: (cb) => ipcRenderer.on("tab-created", (_e, tab) => cb(tab)),
  onTabActive: (cb) => ipcRenderer.on("tab-active", (_e, id) => cb(id)),
  onTabRemoved: (cb) => ipcRenderer.on("tab-removed", (_e, id) => cb(id)),
  onTabsCleared: (cb) => ipcRenderer.on("tabs-cleared", () => cb()),
  /** @param {(available: boolean) => void} cb Registers a listener for diagnostics availability changes. */
  onDiagnosticsAvailable: (cb) => ipcRenderer.on("diagnostics-available", (_e, available) => cb(available)),
})
