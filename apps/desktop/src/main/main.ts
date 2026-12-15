import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import tls from "node:tls";

try {
  tls.setDefaultCACertificates([...new Set([...tls.getCACertificates("default"), ...tls.getCACertificates("system")])]);
} catch { /* older runtimes keep their bundled CA store */ }
import { DaemonClient, RpcRemoteError } from "@mcops/daemon/client";
import { AuthService } from "./auth-service";
import { AiService } from "./ai-service";
import { ContentSettingsService } from "./content-settings";

interface Endpoint {
  path: string;
  token: string;
  pid: number;
  version: string;
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let client: DaemonClient | null = null;
let daemonChild: ChildProcess | null = null;
let quitting = false;
let authService: AuthService | null = null;
let aiService: AiService | null = null;
let contentSettings: ContentSettingsService | null = null;

function dataDir(): string {
  if (process.env.MCOPS_DATA_DIR) return resolve(process.env.MCOPS_DATA_DIR);
  return join(process.env.LOCALAPPDATA ?? join(app.getPath("home"), "AppData", "Local"), "MC-Ops");
}

function daemonEntry(): string {
  if (app.isPackaged) return join(process.resourcesPath, "daemon.cjs");
  return resolve(__dirname, "..", "..", "..", "packages", "daemon", "dist", "daemon.cjs");
}

function endpointFile(): string {
  return join(dataDir(), "daemon.endpoint.json");
}

function launchDaemon(): void {
  const entry = daemonEntry();
  if (!existsSync(entry)) throw new Error(`找不到后台服务文件：${entry}`);
  daemonChild = spawn(process.execPath, [entry], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", MCOPS_DATA_DIR: dataDir() },
  });
  daemonChild.unref();
}

async function connectOnce(): Promise<DaemonClient> {
  let endpoint: Endpoint;
  try {
    endpoint = JSON.parse(readFileSync(endpointFile(), "utf8")) as Endpoint;
  } catch {
    throw new Error("后台服务尚未写入连接信息");
  }
  const existing = await DaemonClient.connect({ path: endpoint.path, token: endpoint.token, retries: 1, timeoutMs: 60 * 60_000 });
  return existing;
}

async function ensureDaemon(): Promise<DaemonClient> {
  try {
    return await connectOnce();
  } catch {
    // 清掉失联实例留下的端点文件，再启动一个新的后台服务。
    try {
      const stale = JSON.parse(readFileSync(endpointFile(), "utf8")) as Endpoint;
      try {
        process.kill(stale.pid, 0);
      } catch {
        unlinkSync(endpointFile());
      }
    } catch {
      // 文件本来就不存在或损坏
    }
    launchDaemon();
    let lastError: unknown;
    for (let attempt = 0; attempt < 80; attempt++) {
      await new Promise((r) => setTimeout(r, attempt < 10 ? 150 : 300));
      try {
        return await connectOnce();
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`后台服务启动失败：${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }
}

function sendEvent(message: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("mcops:event", message);
}

function createWindow(): void {
  const preload = join(__dirname, "preload.cjs");
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 1040,
    minHeight: 700,
    backgroundColor: "#0e1512",
    title: "MC-Ops",
    icon: join(__dirname, "assets", "icon.png"),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const dev = process.env.VITE_DEV_SERVER_URL;
    if (!dev || !url.startsWith(dev)) event.preventDefault();
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void mainWindow.loadURL(devUrl);
  else void mainWindow.loadFile(join(__dirname, "renderer", "index.html"));
}

async function stopAllAndQuit(): Promise<void> {
  if (!client) {
    quitting = true;
    app.quit();
    return;
  }
  try {
    const list = (await client.request("instances.list", {})) as Array<{ id: string; name: string; status: string }>;
    const active = list.filter((i) => ["starting", "running", "stopping"].includes(i.status));
    if (active.length) {
      const options: Electron.MessageBoxOptions = {
        type: "warning",
        title: "仍有服务器在运行",
        message: `还有 ${active.length} 个实例正在运行：${active.map((i) => i.name).join("、")}`,
        detail: "退出会先请求它们正常停止。若服务端长时间没有响应，会在超时后结束对应进程。",
        buttons: ["返回面板", "停止全部并退出"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      };
      const answer = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
      if (answer.response !== 1) return;
      await Promise.all(active.map((i) => client!.request("server.stop", { id: i.id }).catch(() => undefined)));
    }
    await client.request("system.shutdown", { force: true }).catch(() => undefined);
  } finally {
    client?.close();
    client = null;
    quitting = true;
    app.quit();
  }
}

function createTray(): void {
  const iconPath = join(__dirname, "assets", "tray.png");
  let image = existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  if (!image.isEmpty()) image = image.resize({ width: 20, height: 20 });
  tray = new Tray(image);
  tray.setToolTip("MC-Ops · 本地开服与管服");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "打开 MC-Ops", click: () => { mainWindow?.show(); mainWindow?.focus(); } },
      { type: "separator" },
      { label: "停止运行中的实例并退出", click: () => void stopAllAndQuit() },
    ]),
  );
  tray.on("double-click", () => { mainWindow?.show(); mainWindow?.focus(); });
}

function registerIpc(): void {
  authService = new AuthService(dataDir());
  aiService = new AiService(dataDir(), async (method, params) => {
    if (!client) throw new Error("后台服务尚未连接");
    return await client.request(method, params);
  });
  contentSettings = new ContentSettingsService(dataDir());
  ipcMain.handle("mcops:invoke", async (_event, method: string, params: unknown) => {
    try {
      if (method === "auth.beginBrowser") {
        if (!authService) throw new Error("认证服务尚未就绪");
        return { ok: true, result: await browserMicrosoftLogin(authService) };
      }
      if (method === "games.launchMicrosoft") {
        if (!client) return { ok: false, error: { code: "DAEMON_OFFLINE", message: "后台服务尚未连接" } };
        const input = (params ?? {}) as { id?: string; server?: { host: string; port: number } };
        const session = await authService!.getOnlineSession();
        return { ok: true, result: await client.request("games.launchOnline", { id: input.id, session, ...(input.server ? { server: input.server } : {}) }) };
      }
      if (method.startsWith("auth.")) {
        return { ok: true, result: await authService!.handle(method, params) };
      }
      if (method.startsWith("ai.")) {
        return { ok: true, result: await aiService!.handle(method, params) };
      }
      if (method.startsWith("content.settings.")) {
        return { ok: true, result: await contentSettings!.handle(method, params) };
      }
      if ((method === "games.content.search" || method === "games.content.install") && (params as { source?: string } | undefined)?.source === "curseforge") {
        const apiKey = await contentSettings!.getCurseForgeKey();
        if (apiKey) params = { ...(params as Record<string, unknown>), apiKey };
      }
      if (!client) return { ok: false, error: { code: "DAEMON_OFFLINE", message: "后台服务尚未连接" } };
      return { ok: true, result: await client.request(method, params) };
    } catch (error) {
      if (error instanceof RpcRemoteError) return { ok: false, error: { code: error.code, message: error.message } };
      return { ok: false, error: { code: "IPC_FAILED", message: error instanceof Error ? error.message : String(error) } };
    }
  });
  ipcMain.handle("mcops:selectDirectory", async () => {
    const options: Electron.OpenDialogOptions = {
      title: "选择实例目录（需要空目录）",
      properties: ["openDirectory", "createDirectory"],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("mcops:selectJar", async () => {
    const options: Electron.OpenDialogOptions = {
      title: "选择模组 jar",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Minecraft Mod", extensions: ["jar"] }],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("mcops:openEula", async () => {
    await shell.openExternal("https://aka.ms/MinecraftEULA");
  });
  ipcMain.handle("mcops:openExternal", async (_event, url: string) => {
    if (!/^https:\/\//i.test(url)) throw new Error("只允许打开 HTTPS 链接");
    await shell.openExternal(url);
  });
  ipcMain.handle("mcops:quit", async () => {
    await stopAllAndQuit();
  });
}

async function browserMicrosoftLogin(service: AuthService): Promise<{ profile: { id: string; name: string }; expiresAt: number }> {
  const flow = await service.prepareBrowserLogin();
  return await new Promise((resolve, reject) => {
    let settled = false;
    const win = new BrowserWindow({
      width: 520,
      height: 720,
      ...(mainWindow ? { parent: mainWindow, modal: true } : {}),
      show: false,
      title: "微软账户登录 · MC-Ops",
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    const finish = (callbackUrl: string) => {
      if (settled) return;
      settled = true;
      void service.completeBrowserLogin(callbackUrl).then(resolve, reject).finally(() => { if (!win.isDestroyed()) win.destroy(); });
    };
    const inspect = (event: Electron.Event, url: string) => {
      if (!url.startsWith(flow.redirectUri)) return;
      event.preventDefault();
      finish(url);
    };
    win.webContents.on("will-redirect", inspect);
    win.webContents.on("will-navigate", inspect);
    win.webContents.on("did-navigate", (_event, url) => { if (url.startsWith(flow.redirectUri)) finish(url); });
    win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: "deny" }; });
    win.once("ready-to-show", () => win.show());
    win.on("closed", () => { if (!settled) { settled = true; reject(new Error("微软登录已取消")); } });
    void win.loadURL(flow.url).catch((error) => { if (!settled) { settled = true; reject(error); } });
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on("second-instance", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    registerIpc();
    try {
      client = await ensureDaemon();
      client.onEvent((message) => sendEvent(message));
    } catch (error) {
      const startupError = error instanceof Error ? error.message : String(error);
      createWindow();
      createTray();
      mainWindow?.webContents.once("did-finish-load", () => {
        if (mainWindow) void dialog.showMessageBox(mainWindow, { type: "error", title: "MC-Ops 后台服务未能启动", message: startupError, buttons: ["知道了"] });
      });
      return;
    }
    createWindow();
    createTray();
  });
  app.on("window-all-closed", () => {
    // 托盘常驻；真正退出走托盘菜单或面板里的退出操作。
  });
  app.on("before-quit", () => {
    if (quitting) client?.close();
  });
}
