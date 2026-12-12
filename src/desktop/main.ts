import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from "electron";
import electronUpdater from "electron-updater";
import { HarnessRuntime } from "../runtime.js";
import { HarnessServer } from "../server/server.js";

const { autoUpdater } = electronUpdater;

const PORT = Number(process.env.SUBQ_DESKTOP_PORT ?? 3080);
const EXTERNAL_URL = process.env.SUBQ_DESKTOP_URL;

let mainWindow: BrowserWindow | undefined;
let runtime: HarnessRuntime | undefined;
let server: HarnessServer | undefined;

type UpdateStatus = "idle" | "checking" | "available" | "downloading" | "ready" | "none" | "error";

interface UpdateState {
  status: UpdateStatus;
  version?: string;
  percent?: number;
  message?: string;
}

let updateState: UpdateState = { status: "idle" };
let updateVersion: string | undefined;

function broadcastUpdate(state: UpdateState): void {
  updateState = state;
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send("subq:update-state", state);
  }
}

function setupUpdates(): void {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("checking-for-update", () => broadcastUpdate({ status: "checking" }));
  autoUpdater.on("update-available", (info) => {
    updateVersion = info.version;
    broadcastUpdate({ status: "available", version: info.version });
  });
  autoUpdater.on("update-not-available", () => broadcastUpdate({ status: "none" }));
  autoUpdater.on("download-progress", (progress) => {
    broadcastUpdate({ status: "downloading", version: updateVersion, percent: Math.round(progress.percent) });
  });
  autoUpdater.on("update-downloaded", (info) => broadcastUpdate({ status: "ready", version: info.version }));
  autoUpdater.on("error", (error) => {
    broadcastUpdate({ ...updateState, status: "error", message: error.message });
  });
  ipcMain.handle("subq:update-state", () => updateState);
  ipcMain.handle("subq:update-check", async () => {
    if (!app.isPackaged) return;
    await autoUpdater.checkForUpdates().catch(() => undefined);
  });
  ipcMain.handle("subq:update-download", async () => {
    if (!app.isPackaged) return;
    await autoUpdater.downloadUpdate().catch(() => undefined);
  });
  ipcMain.handle("subq:update-install", () => {
    if (!app.isPackaged) return;
    autoUpdater.quitAndInstall();
  });
  if (app.isPackaged) {
    setTimeout(() => void autoUpdater.checkForUpdates().catch(() => undefined), 4000);
  }
}

function isAppUrl(target: string, appUrl: string): boolean {
  try {
    return new URL(target).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

function createWindow(url: string): void {
  nativeTheme.themeSource = "light";
  const window = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: "subq",
    backgroundColor: "#ecedf0",
    autoHideMenuBar: true,
    ...(!app.isPackaged ? { icon: path.join(app.getAppPath(), "build", "icon.png") } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(app.getAppPath(), "desktop-preload.cjs"),
    },
  });
  mainWindow = window;
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = undefined;
  });
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isAppUrl(target, url)) return { action: "allow" };
    void shell.openExternal(target);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, target) => {
    if (isAppUrl(target, url)) return;
    event.preventDefault();
    void shell.openExternal(target);
  });
  void window.loadURL(url);
}

async function reachable(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/api/state`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function boot(): Promise<string> {
  if (EXTERNAL_URL) return EXTERNAL_URL;
  const base = `http://127.0.0.1:${PORT}`;
  if (await reachable(base)) return base;
  runtime = new HarnessRuntime({
    cwd: process.env.SUBQ_DESKTOP_CWD ?? (app.isPackaged ? app.getPath("home") : process.cwd()),
  });
  runtime.permissions.setApprovalAvailable(true);
  server = new HarnessServer(runtime, {
    port: PORT,
    open: false,
    webRoot: path.join(app.getAppPath(), "web", "dist"),
  });
  return server.start();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(async () => {
    if (app.isPackaged) Menu.setApplicationMenu(null);
    ipcMain.handle("subq:pick-folder", async () => {
      const options: Electron.OpenDialogOptions = { properties: ["openDirectory", "createDirectory"] };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      return result.canceled ? undefined : result.filePaths[0];
    });
    ipcMain.handle("subq:theme", (_event, theme: "dark" | "light") => {
      const dark = theme === "dark";
      nativeTheme.themeSource = dark ? "dark" : "light";
      mainWindow?.setBackgroundColor(dark ? "#15161a" : "#ecedf0");
    });
    setupUpdates();
    const url = await boot();
    createWindow(url);
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(url);
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("will-quit", () => {
    if (server) void server.stop();
    if (runtime) void runtime.dispose();
  });
}
