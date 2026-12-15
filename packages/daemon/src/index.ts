import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, rm, chmod } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import tls from "node:tls";
import { Daemon } from "./daemon";
import { messageOf } from "./errors";
import { writeFileAtomic } from "./fsUtil";
import { DaemonServer } from "./transport";

// Electron 自带的 Node 使用内置 CA 列表；把操作系统信任的根证书也并入，
// 这样经过公司代理/系统证书管理的 GitHub 下载能正常完成 TLS 校验，而不必关闭校验。
try {
  const tlsApi = tls as typeof tls & { getCACertificates?: (type: string) => string[]; setDefaultCACertificates?: (certs: string[]) => void };
  if (tlsApi.getCACertificates && tlsApi.setDefaultCACertificates) {
    const system = tlsApi.getCACertificates("system");
    tlsApi.setDefaultCACertificates([...tlsApi.getCACertificates("default"), ...system]);
  }
} catch {
  // 旧版 Node 没有该 API 时继续使用默认根证书
}

export function defaultDataDir(): string {
  if (process.env.MCOPS_DATA_DIR) return resolve(process.env.MCOPS_DATA_DIR);
  if (platform() === "win32") {
    return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "MC-Ops");
  }
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "mc-ops");
}

export async function runDaemon(): Promise<void> {
  const dataDir = defaultDataDir();
  await mkdir(dataDir, { recursive: true });
  const logFile = join(dataDir, "daemon.log");
  const log = (message: string) => {
    void appendFile(logFile, `${new Date().toISOString()} ${message}\n`, "utf8").catch(() => undefined);
  };
  const daemon = new Daemon({ dataDir });
  await daemon.init();
  const token = randomBytes(32).toString("hex");
  const key = createHash("sha256").update(resolve(dataDir).toLowerCase()).digest("hex").slice(0, 20);
  const endpointFile = join(dataDir, "daemon.endpoint.json");
  const isWindows = process.platform === "win32";
  const pipePath = isWindows ? `\\\\.\\pipe\\mcops-${key}` : join(dataDir, "daemon.sock");
  if (!isWindows) await rm(pipePath, { force: true });
  let server: DaemonServer;
  let stopping = false;
  const shutdown = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    log("shutting down");
    await daemon.dispose().catch((error) => log(`dispose error: ${messageOf(error)}`));
    await server.close().catch(() => undefined);
    if (!isWindows) await rm(pipePath, { force: true }).catch(() => undefined);
    const current = JSON.parse(await readFile(endpointFile, "utf8").catch(() => "{}")) as { token?: string };
    if (current.token === token) await rm(endpointFile, { force: true }).catch(() => undefined);
    process.exit(code);
  };
  server = new DaemonServer({
    path: pipePath,
    token,
    log,
    handler: {
      request: async (method, params) => {
        const result = await daemon.request(method, params);
        if (method === "system.shutdown") setTimeout(() => void shutdown(0), 50);
        return result;
      },
      connected: () => {
        // 新连接会主动取快照；事件从连接成功之后开始推送。
        log("client connected");
      },
    },
  });
  daemon.setBroadcaster((message) => server.broadcast(message));
  await server.listen();
  if (!isWindows) await chmod(pipePath, 0o600).catch(() => undefined);
  await writeFileAtomic(endpointFile, `${JSON.stringify({ path: pipePath, token, pid: process.pid, version: "0.3.0" }, null, 2)}\n`, false);
  if (!isWindows) await chmod(endpointFile, 0o600).catch(() => undefined);
  log(`listening pid=${process.pid} dataDir=${dataDir}`);
  process.once("SIGINT", () => void shutdown(0));
  process.once("SIGTERM", () => void shutdown(0));
}

runDaemon().catch((error) => {
  process.stderr.write(`MC-Ops daemon failed: ${messageOf(error)}\n`);
  process.exitCode = 1;
});
