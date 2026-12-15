import { randomUUID } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import type {
  BackupInfo,
  DaemonInfo,
  DaemonMessage,
  InstanceRecord,
  InstanceView,
  LogLine,
  OperationProgress,
  PlayerAction,
  PlayersView,
  PropertyEntry,
  ProviderId,
  VersionInfo,
} from "@mcops/contracts";
import { createInstanceSchema, DEFAULT_MIN_MEMORY_MB } from "@mcops/contracts";
import {
  createProvider,
  downloadServerArtifact,
  downloadVerified,
  readPaperclipDownloadContext,
  type ServerProvider,
} from "@mcops/providers";
import { BackupManager, type BackupHooks } from "./backups";
import { AppError, messageOf } from "./errors";
import {
  ensureDir,
  isFilesystemOrUserRoot,
  normalizedPath,
  pathExists,
  readJsonFile,
  sha256Text,
  writeFileAtomic,
} from "./fsUtil";
import { JavaManager } from "./java";
import { GameService } from "./games";
import { LogStore, stripAnsi } from "./logs";
import { KeyedMutex } from "./mutex";
import {
  defaultServerProperties,
  parseProperties,
  readPropertyValue,
  updateProperties,
  withListener,
} from "./properties";
import type { RpcHandler } from "./transport";

const VERSION = "0.3.0";
const ANSI_LINE = /\u001b\[[0-?]*[ -/]*[@-~]/g;

interface Waiter {
  regex: RegExp;
  resolve: (match: RegExpMatchArray) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface RuntimeState {
  status: InstanceView["status"];
  process?: ChildProcessWithoutNullStreams;
  pid?: number;
  startedAt?: string;
  exitCode?: number | null;
  exitReason?: string;
  lastError?: string;
  intentionalStop: boolean;
  generation: number;
  stdoutBuffer: string;
  stderrBuffer: string;
  online: Set<string>;
  playersMax?: number;
  waiters: Waiter[];
  exitWaiters: Array<() => void>;
  restartTimer?: NodeJS.Timeout;
  restartAttempts: number[];
  installing?: AbortController;
  stoppingPromise?: Promise<InstanceView>;
}

interface StateFile {
  version: 1;
  instances: InstanceRecord[];
}

export interface DaemonOptions {
  dataDir: string;
  stopTimeoutMs?: number;
  backupSaveTimeoutMs?: number;
  providerImplementations?: Partial<Record<ProviderId, ServerProvider>>;
  fetchImpl?: typeof fetch;
  javaManager?: JavaManager;
  commandOverride?: (
    javaPath: string,
    args: string[],
    instance: InstanceRecord,
  ) => { command: string; args: string[] };
  backupRetention?: number;
  skipPaperPrefetch?: boolean;
  gameCommandOverride?: (command: string, args: string[], cwd: string) => { command: string; args: string[] };
}

const READY = /Done \([^)]+\)! For help, type "help"/;
const PLAYER_LIST = /There are (\d+) of a max of (\d+) players online:? ?(.*)/;
const JOINED = /\b([A-Za-z0-9_]{1,16}) joined the game\b/;
const LEFT = /\b([A-Za-z0-9_]{1,16}) left the game\b/;
const STOPPING = /Stopping the server/;
const SAVED = /Saved the (?:world|game)|All dimensions are saved/i;

function nowIso(): string {
  return new Date().toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function assertId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9-]{4,80}$/.test(value)) throw new AppError("INVALID_REQUEST", "实例编号无效");
  return value;
}

function assertPlayerName(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_]{1,16}$/.test(value)) {
    throw new AppError("INVALID_PLAYER", "玩家名只能是 1–16 位字母、数字或下划线");
  }
  return value;
}

export class Daemon implements RpcHandler {
  readonly dataDir: string;
  private readonly stateFile: string;
  private state: StateFile = { version: 1, instances: [] };
  private readonly runtimes = new Map<string, RuntimeState>();
  private readonly logStores = new Map<string, LogStore>();
  private readonly mutex = new KeyedMutex();
  private readonly backups: BackupManager;
  private readonly java: JavaManager;
  private readonly games: GameService;
  private readonly providers: Record<ProviderId, ServerProvider>;
  private broadcast: (message: DaemonMessage) => void = () => undefined;
  private persistChain: Promise<void> = Promise.resolve();
  private logQueues = new Map<string, LogLine[]>();
  private logFlushTimer?: NodeJS.Timeout;
  private backupScheduleTimer?: NodeJS.Timeout;
  private shuttingDown = false;
  private versionCache = new Map<ProviderId, VersionInfo[]>();

  constructor(private readonly options: DaemonOptions) {
    this.dataDir = resolve(options.dataDir);
    this.stateFile = join(this.dataDir, "state.json");
    this.backups = new BackupManager(this.dataDir, { retention: options.backupRetention });
    this.java = options.javaManager ?? new JavaManager({ dataDir: this.dataDir });
    this.games = new GameService({
      dataDir: this.dataDir,
      broadcast: (message) => this.broadcast(message),
      ...(options.gameCommandOverride ? { commandOverride: options.gameCommandOverride } : {}),
    });
    this.providers = {
      vanilla: options.providerImplementations?.vanilla ?? createProvider("vanilla"),
      paper: options.providerImplementations?.paper ?? createProvider("paper"),
    };
  }

  setBroadcaster(broadcast: (message: DaemonMessage) => void): void {
    this.broadcast = broadcast;
  }

  async init(): Promise<void> {
    await ensureDir(this.dataDir);
    await this.games.init();
    let loaded: StateFile | undefined;
    try {
      loaded = await readJsonFile<StateFile>(this.stateFile, { version: 1, instances: [] });
    } catch {
      throw new AppError("STATE_CORRUPT", "实例清单无法解析；已保留原文件和上一版备份，请检查 state.json");
    }
    if (!Array.isArray(loaded.instances) || loaded.version !== 1) {
      throw new AppError("STATE_VERSION", "实例清单版本不受支持，未修改原文件");
    }
    this.state = loaded;
    for (const instance of this.state.instances) {
      this.runtimes.set(instance.id, this.newRuntime());
      const logs = new LogStore(join(this.dataDir, "logs", instance.id, "server.log"));
      await logs.init();
      this.logStores.set(instance.id, logs);
      await this.cleanupOrphan(instance);
    }
    this.backupScheduleTimer = setInterval(() => void this.runBackupSchedule(), 10 * 60_000);
    this.backupScheduleTimer.unref?.();
  }

  info(): DaemonInfo {
    return { version: VERSION, pid: process.pid, dataDir: this.dataDir };
  }

  private newRuntime(): RuntimeState {
    return {
      status: "stopped",
      intentionalStop: false,
      generation: 0,
      stdoutBuffer: "",
      stderrBuffer: "",
      online: new Set(),
      waiters: [],
      exitWaiters: [],
      restartAttempts: [],
    };
  }

  private record(id: string): InstanceRecord {
    const found = this.state.instances.find((i) => i.id === id);
    if (!found) throw new AppError("INSTANCE_NOT_FOUND", "找不到这个实例，它可能已被删除");
    return found;
  }

  private runtime(id: string): RuntimeState {
    const found = this.runtimes.get(id);
    if (!found) throw new AppError("INSTANCE_NOT_FOUND", "找不到这个实例的运行时");
    return found;
  }

  private logs(id: string): LogStore {
    const found = this.logStores.get(id);
    if (!found) throw new AppError("INSTANCE_NOT_FOUND", "找不到这个实例的日志");
    return found;
  }

  private view(record: InstanceRecord): InstanceView {
    const rt = this.runtime(record.id);
    return {
      ...record,
      status: rt.status,
      ...(rt.installing ? { installing: true } : {}),
      ...(rt.pid === undefined ? {} : { pid: rt.pid }),
      ...(rt.startedAt === undefined ? {} : { startedAt: rt.startedAt }),
      ...(rt.exitCode === undefined ? {} : { exitCode: rt.exitCode }),
      ...(rt.exitReason === undefined ? {} : { exitReason: rt.exitReason }),
      ...(rt.lastError === undefined ? {} : { lastError: rt.lastError }),
      ...(rt.status === "running" || rt.status === "starting" ? { playersOnline: rt.online.size } : {}),
      ...(rt.playersMax === undefined ? {} : { playersMax: rt.playersMax }),
    };
  }

  private emitInstance(record: InstanceRecord): void {
    this.broadcast({ event: "instance", data: { instance: this.view(record) } });
  }

  private emitProgress(progress: OperationProgress): void {
    this.broadcast({ event: "progress", data: progress });
  }

  private async persist(): Promise<void> {
    const snapshot = `${JSON.stringify(this.state, null, 2)}\n`;
    this.persistChain = this.persistChain.then(() => writeFileAtomic(this.stateFile, snapshot));
    await this.persistChain;
  }

  private appendLog(id: string, stream: LogLine["stream"], text: string): void {
    const line = this.logs(id).append(stream, text);
    const queue = this.logQueues.get(id) ?? [];
    queue.push(line);
    this.logQueues.set(id, queue);
    if (!this.logFlushTimer) {
      this.logFlushTimer = setTimeout(() => this.flushLogs(), 50);
    }
  }

  private flushLogs(): void {
    this.logFlushTimer = undefined;
    const queues = this.logQueues;
    this.logQueues = new Map();
    for (const [id, lines] of queues) {
      if (lines.length) this.broadcast({ event: "log", data: { id, lines } });
    }
  }

  async request(method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as Record<string, unknown>;
    switch (method) {
      case "system.hello":
        return this.info();
      case "system.shutdown":
        if (p.force !== true) throw new AppError("INVALID_REQUEST", "退出后台服务需要显式确认");
        setImmediate(() => void this.shutdown());
        return { ok: true };
      case "instances.list":
        return this.state.instances.map((i) => this.view(i));
      case "instances.create":
        return this.createInstance(createInstanceSchema.parse(params));
      case "instances.delete":
        return this.deleteInstance(assertId(p.id), p.deleteFiles === true, p.deleteBackups === true);
      case "instances.update":
        return this.updateInstance(assertId(p.id), (p.patch ?? {}) as Record<string, unknown>);
      case "instances.acceptEula":
        return this.acceptEula(assertId(p.id));
      case "instances.install":
        return this.install(assertId(p.id));
      case "instances.cancelInstall": {
        const id = assertId(p.id);
        this.runtime(id).installing?.abort(new Error("已取消安装"));
        return { ok: true };
      }
      case "catalog.versions":
        return this.listVersions(p.provider === "paper" ? "paper" : "vanilla");
      case "server.start":
        return this.start(assertId(p.id));
      case "server.stop":
        return this.stop(assertId(p.id));
      case "server.restart":
        return this.restart(assertId(p.id));
      case "server.command":
        return this.sendCommand(assertId(p.id), p.command);
      case "logs.history":
        return this.logs(assertId(p.id)).history(typeof p.limit === "number" ? p.limit : 1000);
      case "logs.clear": {
        this.logs(assertId(p.id)).clear();
        return { ok: true };
      }
      case "players.get":
        return this.getPlayers(assertId(p.id), p.refresh === true);
      case "players.action":
        return this.playerAction(assertId(p.id), p.action as PlayerAction, p.player);
      case "properties.get":
        return this.getProperties(assertId(p.id));
      case "properties.save":
        return this.saveProperties(assertId(p.id), String(p.revision ?? ""), (p.values ?? {}) as Record<string, string>);
      case "backups.list":
        return this.backups.list(assertId(p.id));
      case "backups.create": {
        const id = assertId(p.id);
        return this.withLock(id, () => this.createBackup(this.record(id), {
          label: typeof p.label === "string" ? p.label : undefined,
          pinned: p.pinned === true,
          kind: p.kind === "manual" ? "manual" : p.kind === "scheduled" ? "scheduled" : undefined,
        }));
      }
      case "backups.restore":
        return this.restoreBackup(assertId(p.id), String(p.backupId ?? ""));
      case "backups.delete":
        await this.backups.delete(assertId(p.id), String(p.backupId ?? ""));
        return { ok: true };
      case "backups.pin":
        return this.backups.pin(assertId(p.id), String(p.backupId ?? ""), p.pinned === true);
      default:
        if (method.startsWith("games.") || method === "content.mcmod.search") return this.games.request(method, params);
        throw new AppError("UNKNOWN_METHOD", `未知操作：${method}`);
    }
  }

  private async withLock<T>(id: string, task: () => Promise<T>): Promise<T> {
    return this.mutex.run(id, task);
  }

  private async listVersions(provider: ProviderId): Promise<VersionInfo[]> {
    const cached = this.versionCache.get(provider);
    if (cached) return cached;
    try {
      const versions = await this.providers[provider].listVersions({ fetchImpl: this.options.fetchImpl });
      this.versionCache.set(provider, versions);
      return versions;
    } catch (error) {
      throw new AppError("CATALOG_UNAVAILABLE", `获取 ${provider === "paper" ? "Paper" : "原版"} 版本列表失败：${messageOf(error)}`);
    }
  }

  private async createInstance(input: ReturnType<typeof createInstanceSchema.parse>): Promise<InstanceView> {
    if (!input.directory || !/^(?:[a-zA-Z]:[\\/]|[\\/])/.test(input.directory)) {
      throw new AppError("INVALID_DIRECTORY", "实例目录需要使用绝对路径");
    }
    const directory = resolve(input.directory);
    if (isFilesystemOrUserRoot(directory, homedir(), this.dataDir)) {
      throw new AppError("UNSAFE_DIRECTORY", "实例不能直接使用磁盘根目录、用户主目录或数据根目录");
    }
    if (this.state.instances.some((i) => normalizedPath(i.directory) === normalizedPath(directory))) {
      throw new AppError("DIRECTORY_IN_USE", "这个目录已被另一个实例使用");
    }
    const minMemory = input.minMemoryMb ?? Math.min(DEFAULT_MIN_MEMORY_MB, input.memoryMb);
    if (minMemory > input.memoryMb) throw new AppError("INVALID_MEMORY", "初始内存不能大于最大内存");
    if (await pathExists(directory)) {
      const entries = await readdir(directory);
      if (entries.length > 0) throw new AppError("DIRECTORY_NOT_EMPTY", "实例目录必须为空，避免覆盖已有文件");
    } else {
      await ensureDir(directory);
    }
    const time = nowIso();
    const record: InstanceRecord = {
      id: randomUUID(),
      name: input.name,
      provider: input.provider,
      mcVersion: input.mcVersion,
      directory,
      port: input.port,
      memoryMb: input.memoryMb,
      minMemoryMb: minMemory,
      allowLan: input.allowLan ?? false,
      autoRestart: false,
      backupIntervalHours: 0,
      eulaAccepted: false,
      install: null,
      java: null,
      createdAt: time,
      updatedAt: time,
    };
    this.state.instances.push(record);
    this.runtimes.set(record.id, this.newRuntime());
    const store = new LogStore(join(this.dataDir, "logs", record.id, "server.log"));
    await store.init();
    this.logStores.set(record.id, store);
    try {
      await this.persist();
    } catch (error) {
      this.state.instances = this.state.instances.filter((i) => i.id !== record.id);
      this.runtimes.delete(record.id);
      this.logStores.delete(record.id);
      throw error;
    }
    this.emitInstance(record);
    return this.view(record);
  }

  private async deleteInstance(id: string, deleteFiles: boolean, deleteBackups: boolean): Promise<{ ok: true }> {
    const record = this.record(id);
    const rt = this.runtime(id);
    if (["starting", "running", "stopping"].includes(rt.status) || rt.process) {
      throw new AppError("SERVER_RUNNING", "请先停止服务器，再删除实例");
    }
    await this.withLock(id, async () => {
      if (deleteFiles) {
        const dir = resolve(record.directory);
        if (isFilesystemOrUserRoot(dir, homedir(), this.dataDir)) throw new AppError("UNSAFE_DIRECTORY", "拒绝删除根目录或数据根目录");
        await rm(dir, { recursive: true, force: true });
      }
      if (rt.restartTimer) clearTimeout(rt.restartTimer);
      this.state.instances = this.state.instances.filter((i) => i.id !== id);
      await this.persist().catch((error) => {
        this.state.instances.push(record);
        throw error;
      });
      this.runtimes.delete(id);
      this.logStores.delete(id);
    });
    if (deleteBackups) await this.backups.deleteAllForInstance(id);
    await rm(join(this.dataDir, "logs", id), { recursive: true, force: true }).catch(() => undefined);
    return { ok: true };
  }

  private async updateInstance(id: string, patch: Record<string, unknown>): Promise<InstanceView> {
    return this.withLock(id, async () => {
      const record = this.record(id);
      const rt = this.runtime(id);
      const active = ["starting", "running", "stopping"].includes(rt.status);
      const next: InstanceRecord = { ...record };
      if (patch.name !== undefined) {
        if (typeof patch.name !== "string" || !patch.name.trim() || patch.name.trim().length > 40) {
          throw new AppError("INVALID_NAME", "实例名称需要 1–40 个字符");
        }
        next.name = patch.name.trim();
      }
      if (patch.autoRestart !== undefined) {
        if (typeof patch.autoRestart !== "boolean") throw new AppError("INVALID_REQUEST", "自动重启必须是布尔值");
        next.autoRestart = patch.autoRestart;
        if (!next.autoRestart && rt.restartTimer) {
          clearTimeout(rt.restartTimer);
          rt.restartTimer = undefined;
        }
      }
      if (patch.backupIntervalHours !== undefined) {
        if (typeof patch.backupIntervalHours !== "number" || ![0, 6, 12, 24, 48, 168].includes(patch.backupIntervalHours)) {
          throw new AppError("INVALID_SCHEDULE", "自动备份间隔不在允许的取值中");
        }
        next.backupIntervalHours = patch.backupIntervalHours;
      }
      const touchesRuntime = patch.port !== undefined || patch.memoryMb !== undefined || patch.allowLan !== undefined;
      if (touchesRuntime && active) throw new AppError("SERVER_RUNNING", "请先停止服务器，再修改端口、内存或监听范围");
      let propertiesChange = false;
      if (patch.port !== undefined) {
        if (typeof patch.port !== "number" || !Number.isInteger(patch.port) || patch.port < 1 || patch.port > 65535) {
          throw new AppError("INVALID_PORT", "端口必须是 1–65535 的整数");
        }
        next.port = patch.port;
        propertiesChange = true;
      }
      if (patch.memoryMb !== undefined) {
        if (typeof patch.memoryMb !== "number" || !Number.isInteger(patch.memoryMb) || patch.memoryMb < next.minMemoryMb || patch.memoryMb > 131072) {
          throw new AppError("INVALID_MEMORY", `最大内存必须是 ${next.minMemoryMb}–131072 MB 的整数`);
        }
        next.memoryMb = patch.memoryMb;
      }
      if (patch.allowLan !== undefined) {
        if (typeof patch.allowLan !== "boolean") throw new AppError("INVALID_REQUEST", "监听范围必须是布尔值");
        next.allowLan = patch.allowLan;
        propertiesChange = true;
      }
      let previousProps: string | undefined;
      const propsPath = join(record.directory, "server.properties");
      if (propertiesChange && record.install && (await pathExists(propsPath))) {
        previousProps = await readFile(propsPath, "utf8");
        await writeFileAtomic(propsPath, withListener(previousProps, next.port, next.allowLan));
      }
      next.updatedAt = nowIso();
      const index = this.state.instances.findIndex((i) => i.id === id);
      this.state.instances[index] = next;
      try {
        await this.persist();
      } catch (error) {
        this.state.instances[index] = record;
        if (previousProps !== undefined) await writeFileAtomic(propsPath, previousProps).catch(() => undefined);
        throw error;
      }
      this.emitInstance(next);
      return this.view(next);
    });
  }

  private async acceptEula(id: string): Promise<InstanceView> {
    return this.withLock(id, async () => {
      const record = this.record(id);
      const rt = this.runtime(id);
      if (["starting", "running", "stopping"].includes(rt.status)) throw new AppError("SERVER_RUNNING", "服务器运行期间不修改 EULA 确认状态");
      const path = join(record.directory, "eula.txt");
      let raw = "# By changing the setting below to TRUE you are indicating your agreement to the Minecraft EULA.\n# https://aka.ms/MinecraftEULA\neula=false\n";
      try {
        raw = await readFile(path, "utf8");
      } catch {
        // 使用标准模板
      }
      const lines = raw.split(/\r?\n/);
      let found = false;
      const next = lines.map((line) => {
        if (/^\s*eula\s*=/.test(line)) {
          found = true;
          return "eula=true";
        }
        return line;
      });
      if (!found) next.unshift("eula=true");
      await ensureDir(record.directory);
      await writeFileAtomic(path, next.join("\n"));
      const updated = { ...record, eulaAccepted: true, updatedAt: nowIso() };
      this.replaceRecord(updated);
      await this.persist();
      this.emitInstance(updated);
      return this.view(updated);
    });
  }

  private replaceRecord(record: InstanceRecord): void {
    const index = this.state.instances.findIndex((i) => i.id === record.id);
    if (index >= 0) this.state.instances[index] = record;
  }

  private async install(id: string): Promise<InstanceView> {
    return this.withLock(id, async () => {
      const record = this.record(id);
      const rt = this.runtime(id);
      if (record.install) throw new AppError("ALREADY_INSTALLED", "这个实例已经安装完成；如需更换版本请新建实例");
      if (rt.installing) throw new AppError("INSTALL_BUSY", "这个实例正在安装");
      const controller = new AbortController();
      rt.installing = controller;
      rt.lastError = undefined;
      const emit = (kind: OperationProgress["kind"], phase: string, percent: number | undefined, message: string, done = false, error?: string) =>
        this.emitProgress({ instanceId: id, kind, phase, ...(percent === undefined ? {} : { percent }), message, ...(done ? { done } : {}), ...(error ? { error } : {}) });
      try {
        emit("install", "解析版本", 1, "正在读取官方版本信息");
        const provider = this.providers[record.provider];
        const artifact = await provider.resolve(record.mcVersion, { fetchImpl: this.options.fetchImpl, signal: controller.signal });
        if (artifact.javaMajor !== 21) throw new AppError("JAVA_UNSUPPORTED", `该版本需要 Java ${artifact.javaMajor}，当前基线只准备 Java 21`);
        emit("java", "准备 Java", 3, "正在检查 Java 21 运行时");
        const java = await this.java.ensure(controller.signal, (received, total) => {
          const pct = total ? Math.round((received / total) * 100) : undefined;
          emit("java", "下载 Java", pct, `正在下载 Java 21 运行时${pct === undefined ? "" : ` ${pct}%`}`);
        });
        record.java = java;
        emit("install", "下载服务端", 12, `正在下载 ${record.provider === "paper" ? "Paper" : "原版"} ${record.mcVersion}`);
        await ensureDir(record.directory);
        const destination = join(record.directory, artifact.fileName);
        const downloaded = await downloadServerArtifact(artifact, destination, {
          fetchImpl: this.options.fetchImpl,
          signal: controller.signal,
          onProgress: (received, total) => {
            const pct = total ? 12 + Math.round((received / total) * 78) : undefined;
            emit("install", "下载服务端", pct, total ? `已下载 ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB` : "正在下载服务端");
          },
        });
        if (controller.signal.aborted) throw new Error("已取消安装");
        if (record.provider === "paper" && !this.options.skipPaperPrefetch) {
          // Paperclip 首次启动会去 Mojang 下载原版 jar。先在安装阶段复用同一份校验过的
          // 原版文件放入 cache，既避免启动时再依赖一次外部网络，也让受限网络能开服。
          const context = await readPaperclipDownloadContext(destination);
          if (context) {
            try {
              emit("install", "准备启动缓存", 91, "正在预取 Paper 首次启动所需的原版服务端");
              const vanilla = await this.providers.vanilla.resolve(record.mcVersion, { fetchImpl: this.options.fetchImpl, signal: controller.signal });
              const cacheFile = join(record.directory, "cache", context.fileName);
              await downloadVerified(
                vanilla.url,
                cacheFile,
                { algorithm: "sha256", value: context.sha256 },
                {
                  fetchImpl: this.options.fetchImpl,
                  signal: controller.signal,
                  mirrors: vanilla.mirrors,
                  preferMirrors: true,
                  attempts: 4,
                  minBytesPerSecond: 80_000,
                  onProgress: (received, total) => {
                    const pct = total ? 91 + Math.round((received / total) * 6) : undefined;
                    emit("install", "准备启动缓存", pct, "正在写入 Paper 原版服务端缓存");
                  },
                },
              );
            } catch (error) {
              if (controller.signal.aborted) throw error;
              emit("install", "缓存待首次启动", 96, `原版缓存预取失败，首次启动将由服务端自行尝试下载：${messageOf(error)}`);
            }
          }
        }
        const propsPath = join(record.directory, "server.properties");
        if (!(await pathExists(propsPath))) {
          await writeFileAtomic(propsPath, defaultServerProperties(record.port, record.allowLan), false);
        }
        const eulaPath = join(record.directory, "eula.txt");
        if (!(await pathExists(eulaPath))) {
          await writeFileAtomic(eulaPath, "# By changing the setting below to TRUE you are indicating your agreement to the Minecraft EULA.\n# https://aka.ms/MinecraftEULA\neula=false\n", false);
        }
        record.install = {
          provider: record.provider,
          mcVersion: record.mcVersion,
          jarName: artifact.fileName,
          jarSha256: downloaded.sha256,
          javaMajor: artifact.javaMajor,
          installedAt: nowIso(),
        };
        record.updatedAt = nowIso();
        await writeFileAtomic(join(record.directory, "mcops-install.json"), `${JSON.stringify({ ...record.install, upstreamChecksum: artifact.checksum, bytes: downloaded.bytes }, null, 2)}\n`);
        this.replaceRecord({ ...record });
        await this.persist();
        emit("install", "完成", 100, "安装完成，可以确认 EULA 后启动", true);
        this.emitInstance(record);
        return this.view(record);
      } catch (error) {
        const message = controller.signal.aborted ? "安装已取消" : messageOf(error);
        rt.lastError = message;
        emit("install", "失败", undefined, message, true, message);
        this.emitInstance(record);
        if (error instanceof AppError) throw error;
        throw new AppError(controller.signal.aborted ? "INSTALL_CANCELLED" : "INSTALL_FAILED", message);
      } finally {
        rt.installing = undefined;
      }
    });
  }

  private async checkPort(port: number): Promise<void> {
    await new Promise<void>((resolvePort, rejectPort) => {
      const probe = createServer();
      probe.once("error", (error: NodeJS.ErrnoException) => {
        rejectPort(
          error.code === "EADDRINUSE"
            ? new AppError("PORT_IN_USE", `端口 ${port} 已被占用，请在实例设置中更换端口`)
            : new AppError("PORT_CHECK_FAILED", `无法检查端口 ${port}：${error.message}`),
        );
      });
      probe.listen({ port, host: "0.0.0.0", exclusive: true }, () => {
        probe.close(() => resolvePort());
      });
    });
  }

  private async start(id: string): Promise<InstanceView> {
    return this.withLock(id, () => this.startUnlocked(id, false));
  }

  private async startUnlocked(id: string, auto: boolean): Promise<InstanceView> {
    const record = this.record(id);
    const rt = this.runtime(id);
    if (this.shuttingDown) throw new AppError("DAEMON_STOPPING", "后台服务正在退出");
    if (rt.status === "running" || rt.status === "starting") throw new AppError("ALREADY_RUNNING", "服务器已经在运行或正在启动");
    if (rt.status === "stopping") throw new AppError("SERVER_STOPPING", "服务器正在停止，请稍候");
    if (!record.install || !(await pathExists(join(record.directory, record.install.jarName)))) {
      throw new AppError("NOT_INSTALLED", "实例尚未安装完成，请先完成安装");
    }
    if (!record.eulaAccepted) throw new AppError("EULA_REQUIRED", "需要先阅读并同意 Minecraft EULA");
    if (!record.java || !(await pathExists(record.java.path)) && record.java.source === "managed") {
      throw new AppError("JAVA_MISSING", "实例使用的 Java 运行时已不存在，请重新安装实例或选择可用运行时");
    }
    const eula = await readFile(join(record.directory, "eula.txt"), "utf8").catch(() => "");
    if (record.eulaAccepted && !/^\s*eula\s*=\s*true\s*$/im.test(eula)) {
      await writeFileAtomic(join(record.directory, "eula.txt"), "eula=true\n");
    }
    await this.checkPort(record.port);
    if (rt.restartTimer) {
      clearTimeout(rt.restartTimer);
      rt.restartTimer = undefined;
    }
    if (!auto) rt.restartAttempts = [];
    rt.intentionalStop = false;
    rt.exitCode = undefined;
    rt.exitReason = undefined;
    rt.lastError = undefined;
    rt.online.clear();
    rt.playersMax = undefined;
    rt.stdoutBuffer = "";
    rt.stderrBuffer = "";
    rt.generation += 1;
    const args = [
      "-Dfile.encoding=UTF-8",
      "-Dstdout.encoding=UTF-8",
      "-Dstderr.encoding=UTF-8",
      `-Dmcops.instance=${record.id}`,
      `-Xms${record.minMemoryMb}m`,
      `-Xmx${record.memoryMb}m`,
      "-jar",
      record.install.jarName,
      "nogui",
    ];
    const spec = this.options.commandOverride
      ? this.options.commandOverride(record.java!.path, args, record)
      : { command: record.java!.path, args };
    let child: ChildProcessWithoutNullStreams;
    try {
      const childEnv = { ...process.env };
      delete childEnv.JAVA_TOOL_OPTIONS;
      child = spawn(spec.command, spec.args, {
        cwd: record.directory,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
      });
    } catch (error) {
      rt.status = "crashed";
      rt.lastError = `无法启动 Java：${messageOf(error)}`;
      this.emitInstance(record);
      throw new AppError("START_FAILED", rt.lastError);
    }
    rt.status = "starting";
    rt.process = child;
    rt.pid = child.pid;
    rt.startedAt = nowIso();
    await writeFileAtomic(
      join(this.dataDir, "run", `${id}.json`),
      `${JSON.stringify({ pid: child.pid, instanceId: id, startedAt: rt.startedAt }, null, 2)}\n`,
      false,
    ).catch(() => undefined);
    child.stdin.on("error", () => undefined);
    this.appendLog(id, "system", `正在启动 ${record.name} · ${record.provider} ${record.mcVersion} · 最大内存 ${record.memoryMb} MB`);
    this.emitInstance(record);
    let spawnError: Error | undefined;
    child.once("error", (error) => {
      spawnError = error;
      if (rt.process !== child) return;
      rt.lastError = `无法启动 Java：${error.message}`;
      this.appendLog(id, "system", rt.lastError);
      this.emitInstance(record);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (rt.process !== child) return;
      rt.stdoutBuffer += chunk.toString("utf8");
      this.consumeBuffer(record, rt, "stdout");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (rt.process !== child) return;
      rt.stderrBuffer += chunk.toString("utf8");
      this.consumeBuffer(record, rt, "stderr");
    });
    child.once("exit", (code, signal) => {
      if (rt.process !== child) return;
      this.consumeRemaining(record, rt);
      rt.process = undefined;
      rt.pid = undefined;
      rt.exitCode = code;
      void rm(join(this.dataDir, "run", `${id}.json`), { force: true });
      const wasIntentional = rt.intentionalStop || rt.status === "stopping";
      rt.status = wasIntentional ? "stopped" : "crashed";
      rt.exitReason = wasIntentional
        ? "已正常停止"
        : spawnError
          ? `Java 启动失败：${spawnError.message}`
          : `服务端意外退出（${code !== null ? `退出码 ${code}` : signal ? `信号 ${signal}` : "无退出码"}）`;
      if (!wasIntentional) rt.lastError = rt.exitReason;
      rt.intentionalStop = false;
      rt.online.clear();
      this.rejectWaiters(rt, new Error("服务器进程已退出"));
      for (const wake of rt.exitWaiters.splice(0)) wake();
      this.appendLog(id, "system", wasIntentional ? "服务器已停止" : rt.exitReason);
      this.emitInstance(record);
      if (!wasIntentional && record.autoRestart && !this.shuttingDown) this.scheduleRestart(record, rt);
      void this.logs(id).flush();
    });
    return this.view(record);
  }

  private consumeBuffer(record: InstanceRecord, rt: RuntimeState, stream: "stdout" | "stderr"): void {
    const key = stream === "stdout" ? "stdoutBuffer" : "stderrBuffer";
    let buffer = rt[key];
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      this.handleLine(record, rt, stream, line);
    }
    if (buffer.length > 64_000) {
      this.handleLine(record, rt, stream, buffer);
      buffer = "";
    }
    rt[key] = buffer;
  }

  private consumeRemaining(record: InstanceRecord, rt: RuntimeState): void {
    for (const stream of ["stdout", "stderr"] as const) {
      const key = stream === "stdout" ? "stdoutBuffer" : "stderrBuffer";
      if (rt[key].trim()) this.handleLine(record, rt, stream, rt[key]);
      rt[key] = "";
    }
  }

  private handleLine(record: InstanceRecord, rt: RuntimeState, stream: "stdout" | "stderr", rawLine: string): void {
    this.appendLog(record.id, stream, rawLine);
    const line = stripAnsi(rawLine);
    if (rt.status === "starting" && READY.test(line)) {
      rt.status = "running";
      rt.startedAt = nowIso();
      this.emitProgress({ instanceId: record.id, kind: "start", phase: "就绪", percent: 100, message: "服务器已就绪", done: true });
      this.emitInstance(record);
    }
    if (line.includes(" joined the game")) {
      const match = line.match(JOINED);
      if (match?.[1]) rt.online.add(match[1]);
    }
    if (line.includes(" left the game")) {
      const match = line.match(LEFT);
      if (match?.[1]) rt.online.delete(match[1]);
    }
    const list = line.match(PLAYER_LIST);
    if (list) {
      rt.playersMax = Number(list[2]);
      rt.online = new Set((list[3] ?? "").split(",").map((n) => n.trim()).filter((n) => /^[A-Za-z0-9_]{1,16}$/.test(n)));
      this.emitInstance(record);
    }
    if (rt.status !== "stopping" && STOPPING.test(line) && rt.process) {
      rt.intentionalStop = true;
      rt.status = "stopping";
      this.emitInstance(record);
    }
    for (const waiter of [...rt.waiters]) {
      const match = line.match(waiter.regex);
      if (!match) continue;
      clearTimeout(waiter.timer);
      rt.waiters = rt.waiters.filter((w) => w !== waiter);
      waiter.resolve(match);
    }
  }

  private waitForLog(id: string, regex: RegExp, timeoutMs: number): Promise<RegExpMatchArray> {
    const rt = this.runtime(id);
    return new Promise((resolveWait, rejectWait) => {
      const waiter: Waiter = {
        regex,
        resolve: resolveWait,
        reject: rejectWait,
        timer: setTimeout(() => {
          rt.waiters = rt.waiters.filter((w) => w !== waiter);
          rejectWait(new Error("等待服务端响应超时"));
        }, timeoutMs),
      };
      rt.waiters.push(waiter);
    });
  }

  private rejectWaiters(rt: RuntimeState, error: Error): void {
    for (const waiter of rt.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private waitForExit(rt: RuntimeState, timeoutMs: number): Promise<boolean> {
    if (!rt.process) return Promise.resolve(true);
    return new Promise((resolveWait) => {
      let done = false;
      const wake = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolveWait(true);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        rt.exitWaiters = rt.exitWaiters.filter((w) => w !== wake);
        resolveWait(false);
      }, timeoutMs);
      rt.exitWaiters.push(wake);
    });
  }

  private scheduleRestart(record: InstanceRecord, rt: RuntimeState): void {
    const now = Date.now();
    rt.restartAttempts = rt.restartAttempts.filter((t) => now - t < 5 * 60_000);
    if (rt.restartAttempts.length >= 2) {
      rt.lastError = "5 分钟内连续崩溃 3 次，已暂停自动重启";
      this.appendLog(record.id, "system", rt.lastError);
      this.emitInstance(record);
      return;
    }
    rt.restartAttempts.push(now);
    const delay = [2000, 5000][rt.restartAttempts.length - 1] ?? 5000;
    this.appendLog(record.id, "system", `${Math.round(delay / 1000)} 秒后自动重启（${rt.restartAttempts.length}/3）`);
    rt.restartTimer = setTimeout(() => {
      rt.restartTimer = undefined;
      if (this.shuttingDown || !record.autoRestart || rt.status !== "crashed") return;
      void this.withLock(record.id, () => this.startUnlocked(record.id, true)).catch((error) => {
        rt.status = "crashed";
        rt.lastError = `自动重启失败：${messageOf(error)}`;
        this.appendLog(record.id, "system", rt.lastError);
        this.emitInstance(record);
        if (record.autoRestart) this.scheduleRestart(record, rt);
      });
    }, delay);
  }

  private async stop(id: string): Promise<InstanceView> {
    return this.withLock(id, () => this.stopUnlocked(id));
  }

  private async stopUnlocked(id: string): Promise<InstanceView> {
    const record = this.record(id);
    const rt = this.runtime(id);
    if (rt.restartTimer) {
      clearTimeout(rt.restartTimer);
      rt.restartTimer = undefined;
    }
    if (!rt.process) {
      if (rt.status === "crashed") {
        rt.status = "stopped";
        rt.exitReason = "已停止（上次异常退出）";
        this.emitInstance(record);
      }
      return this.view(record);
    }
    if (rt.status === "stopping") return this.view(record);
    rt.intentionalStop = true;
    rt.status = "stopping";
    this.appendLog(id, "system", "正在发送 stop 命令…");
    this.emitInstance(record);
    try {
      rt.process.stdin.write("stop\n");
    } catch {
      // 管道已关闭时交给超时强杀
    }
    const exited = await this.waitForExit(rt, this.options.stopTimeoutMs ?? 30_000);
    if (!exited && rt.process) {
      this.appendLog(id, "system", "正常停止超时，正在结束进程树");
      await this.killTree(rt);
      const forced = await this.waitForExit(rt, 4000);
      if (!forced) {
        rt.lastError = "无法确认 Java 进程已退出，请检查任务管理器";
        this.emitInstance(record);
        throw new AppError("STOP_TIMEOUT", rt.lastError);
      }
    }
    return this.view(record);
  }

  private async killTree(rt: RuntimeState): Promise<void> {
    const child = rt.process;
    if (!child?.pid) return;
    if (process.platform === "win32") {
      await new Promise<void>((resolveKill) => {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        killer.once("error", () => resolveKill());
        killer.once("close", () => resolveKill());
      });
    } else {
      child.kill("SIGKILL");
    }
  }

  private async processCommandLine(pid: number): Promise<string> {
    try {
      if (process.platform === "win32") {
        return await new Promise<string>((resolveLine) => {
          const child = spawn(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`],
            { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
          );
          let output = "";
          const timer = setTimeout(() => {
            child.kill();
            resolveLine(output);
          }, 5000);
          child.stdout?.on("data", (chunk: Buffer) => {
            if (output.length < 16_000) output += chunk.toString("utf8");
          });
          child.once("error", () => {
            clearTimeout(timer);
            resolveLine("");
          });
          child.once("close", () => {
            clearTimeout(timer);
            resolveLine(output.trim());
          });
        });
      }
      return await readFile(`/proc/${pid}/cmdline`, "utf8");
    } catch {
      return "";
    }
  }

  private async cleanupOrphan(record: InstanceRecord): Promise<void> {
    const marker = join(this.dataDir, "run", `${record.id}.json`);
    const saved = await readJsonFile<{ pid?: number }>(marker, { pid: undefined }).catch(() => ({ pid: undefined }));
    if (!saved.pid || !Number.isInteger(saved.pid)) return;
    try {
      process.kill(saved.pid, 0);
    } catch {
      await rm(marker, { force: true }).catch(() => undefined);
      return;
    }
    const commandLine = await this.processCommandLine(saved.pid);
    // PID 可能被系统复用；只有命令行明确带有本实例标记时才结束进程树。
    if (commandLine.includes(`-Dmcops.instance=${record.id}`)) {
      const rt = this.newRuntime();
      rt.process = { pid: saved.pid, kill: () => true } as unknown as ChildProcessWithoutNullStreams;
      await this.killTree(rt).catch(() => undefined);
      this.appendLog(record.id, "system", `已清理上次后台服务异常退出时遗留的服务端进程（PID ${saved.pid}）`);
    }
    await rm(marker, { force: true }).catch(() => undefined);
  }

  private async restart(id: string): Promise<InstanceView> {
    return this.withLock(id, async () => {
      const record = this.record(id);
      const rt = this.runtime(id);
      if (rt.process) {
        await this.stopUnlocked(id);
        if (rt.status !== "stopped") throw new AppError("RESTART_FAILED", "服务器未能正常停止，已取消重启");
      }
      return this.startUnlocked(record.id, false);
    });
  }

  private sendCommand(id: string, rawCommand: unknown): { ok: true } {
    if (typeof rawCommand !== "string") throw new AppError("INVALID_COMMAND", "命令必须是文本");
    const command = rawCommand.trim();
    if (!command || command.length > 1000 || /[\r\n\u0000-\u001f\u007f]/.test(command)) {
      throw new AppError("INVALID_COMMAND", "命令需为单行文本，长度 1–1000");
    }
    this.writeStdin(id, command, true);
    return { ok: true };
  }

  private writeStdin(id: string, command: string, visible: boolean): void {
    const record = this.record(id);
    const rt = this.runtime(id);
    if (!rt.process || !["running", "starting"].includes(rt.status)) {
      throw new AppError("SERVER_NOT_RUNNING", "服务器未运行，无法发送命令");
    }
    if (visible) this.appendLog(id, "system", `> ${command}`);
    try {
      rt.process.stdin.write(`${command}\n`);
    } catch (error) {
      throw new AppError("COMMAND_FAILED", `命令发送失败：${messageOf(error)}`);
    }
    void record;
  }

  private async createBackup(
    record: InstanceRecord,
    options: { label?: string; pinned?: boolean; kind?: BackupInfo["kind"] },
  ): Promise<BackupInfo> {
    const id = record.id;
    const rt = this.runtime(id);
    if (["starting", "stopping"].includes(rt.status)) throw new AppError("SERVER_BUSY", "服务器正在启动或停止，请稍后再备份");
    const hooks: BackupHooks = {
      beforeSnapshot: async () => {
        if (rt.status !== "running") return () => undefined;
        const id = record.id;
        this.appendLog(id, "system", "备份：暂停自动保存并刷新世界");
        this.writeStdin(id, "save-off", true);
        const saved = this.waitForLog(id, SAVED, this.options.backupSaveTimeoutMs ?? 45_000);
        this.writeStdin(id, "save-all flush", true);
        try {
          await saved;
        } catch (error) {
          throw new AppError("BACKUP_SAVE_TIMEOUT", `未能确认世界已完整写入磁盘（${messageOf(error)}），本次备份已放弃`);
        }
        return async () => {
          if (rt.process && rt.status === "running") {
            try {
              this.writeStdin(id, "save-on", true);
            } catch {
              // 进程在备份末尾退出
            }
          }
        };
      },
      onProgress: (phase, percent, message) =>
        this.emitProgress({ instanceId: id, kind: options.kind === "pre-restore" ? "backup" : "backup", phase, percent, message }),
    };
    try {
      const info = await this.backups.create(record, options, hooks);
      this.emitProgress({ instanceId: id, kind: "backup", phase: "完成", percent: 100, message: `备份已完成：${info.label}`, done: true });
      return info;
    } catch (error) {
      this.emitProgress({ instanceId: id, kind: "backup", phase: "失败", message: messageOf(error), done: true, error: messageOf(error) });
      throw error;
    }
  }

  private async runBackupSchedule(): Promise<void> {
    if (this.shuttingDown) return;
    for (const record of [...this.state.instances]) {
      const interval = record.backupIntervalHours ?? 0;
      if (!interval || !record.install) continue;
      const rt = this.runtime(record.id);
      if (rt.status !== "running" || rt.installing) continue;
      const last = Date.parse(record.lastScheduledBackupAt ?? record.createdAt);
      if (Number.isFinite(last) && Date.now() - last < interval * 3_600_000) continue;
      try {
        await this.withLock(record.id, async () => {
          const current = this.record(record.id);
          const currentRuntime = this.runtime(record.id);
          if (currentRuntime.status !== "running") return;
          const info = await this.createBackup(current, {
            kind: "scheduled",
            label: `自动备份 · ${new Date().toLocaleString("zh-CN", { hour12: false })}`,
          });
          current.lastScheduledBackupAt = new Date().toISOString();
          current.updatedAt = current.lastScheduledBackupAt;
          await this.persist();
          this.appendLog(record.id, "system", `自动备份完成：${info.label}`);
          this.emitInstance(current);
        });
      } catch (error) {
        if (!this.shuttingDown) {
          this.appendLog(record.id, "system", `自动备份失败：${messageOf(error)}`);
          this.emitProgress({ instanceId: record.id, kind: "backup", phase: "自动备份失败", message: messageOf(error), done: true, error: messageOf(error) });
        }
      }
    }
  }

  private async restoreBackup(id: string, backupId: string): Promise<{ ok: true }> {
    return this.withLock(id, async () => {
      const record = this.record(id);
      const rt = this.runtime(id);
      if (rt.process || ["starting", "running", "stopping"].includes(rt.status)) {
        throw new AppError("SERVER_RUNNING", "恢复备份前需先停止服务器");
      }
      if (rt.restartTimer) {
        clearTimeout(rt.restartTimer);
        rt.restartTimer = undefined;
      }
      this.emitProgress({ instanceId: id, kind: "restore", phase: "准备", percent: 0, message: "准备恢复备份" });
      try {
        await this.backups.restore(record, backupId, {
          isStopped: () => !rt.process && !["starting", "running", "stopping"].includes(rt.status),
          createPreRestore: async () => {
            // 直接调用管理器，避免再次进入同一把实例锁。
            return this.backups.create(record, { kind: "pre-restore" }, {
              onProgress: (phase, percent, message) =>
                this.emitProgress({ instanceId: id, kind: "backup", phase, percent, message }),
            });
          },
          onProgress: (phase, percent, message) =>
            this.emitProgress({ instanceId: id, kind: "restore", phase, percent, message }),
        });
        this.emitProgress({ instanceId: id, kind: "restore", phase: "完成", percent: 100, message: "恢复完成，可以重新启动", done: true });
        this.emitInstance(record);
        return { ok: true };
      } catch (error) {
        this.emitProgress({ instanceId: id, kind: "restore", phase: "失败", message: messageOf(error), done: true, error: messageOf(error) });
        throw error;
      }
    });
  }

  private async getPlayers(id: string, refresh: boolean): Promise<PlayersView> {
    const record = this.record(id);
    const rt = this.runtime(id);
    let warning: string | undefined;
    if (refresh) {
      if (rt.status === "running" && rt.process) {
        try {
          const listed = this.waitForLog(id, PLAYER_LIST, 5000);
          this.writeStdin(id, "list", false);
          await listed;
        } catch (error) {
          warning = `刷新在线名单失败：${messageOf(error)}`;
        }
      } else {
        warning = "服务器未运行，仅显示磁盘上已保存的名单";
      }
    }
    const [ops, whitelist, banned] = await Promise.all([
      this.readPlayerFile(join(record.directory, "ops.json")),
      this.readPlayerFile(join(record.directory, "whitelist.json")),
      this.readPlayerFile(join(record.directory, "banned-players.json")),
    ]);
    return {
      online: [...rt.online],
      ...(rt.playersMax === undefined ? {} : { max: rt.playersMax }),
      ops: ops.map((p) => ({ name: String(p.name ?? ""), ...(p.uuid ? { uuid: String(p.uuid) } : {}), ...(p.level !== undefined ? { level: Number(p.level) } : {}) })).filter((p) => p.name),
      whitelist: whitelist.map((p) => ({ name: String(p.name ?? ""), ...(p.uuid ? { uuid: String(p.uuid) } : {}) })).filter((p) => p.name),
      banned: banned.map((p) => ({ name: String(p.name ?? ""), ...(p.uuid ? { uuid: String(p.uuid) } : {}) })).filter((p) => p.name),
      confirmedAt: nowIso(),
      ...(warning ? { warning } : {}),
    };
  }

  private async readPlayerFile(path: string): Promise<Array<Record<string, unknown>>> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
        if (Array.isArray(parsed)) return parsed.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null);
        return [];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        if (attempt < 2) await sleep(120);
      }
    }
    return [];
  }

  private async playerAction(id: string, action: PlayerAction, playerInput: unknown): Promise<PlayersView> {
    const record = this.record(id);
    const rt = this.runtime(id);
    if (rt.status !== "running" || !rt.process) throw new AppError("SERVER_NOT_RUNNING", "服务器运行后才能管理玩家");
    const allowed: PlayerAction[] = ["list", "op", "deop", "whitelistAdd", "whitelistRemove", "kick", "ban", "pardon"];
    if (!allowed.includes(action)) throw new AppError("INVALID_ACTION", "不支持的玩家操作");
    if (action === "list") return this.getPlayers(id, true);
    const player = assertPlayerName(playerInput);
    const command =
      action === "op" ? `op ${player}` :
      action === "deop" ? `deop ${player}` :
      action === "whitelistAdd" ? `whitelist add ${player}` :
      action === "whitelistRemove" ? `whitelist remove ${player}` :
      action === "kick" ? `kick ${player}` :
      action === "ban" ? `ban ${player}` : `pardon ${player}`;
    this.writeStdin(id, command, true);
    let confirmed = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      await sleep(180);
      const now = await this.getPlayers(id, false);
      const hasOp = now.ops.some((p) => p.name.toLowerCase() === player.toLowerCase());
      const hasWhite = now.whitelist.some((p) => p.name.toLowerCase() === player.toLowerCase());
      const hasBan = now.banned.some((p) => p.name.toLowerCase() === player.toLowerCase());
      const online = now.online.some((p) => p.toLowerCase() === player.toLowerCase());
      if (
        (action === "op" && hasOp) ||
        (action === "deop" && !hasOp) ||
        (action === "whitelistAdd" && hasWhite) ||
        (action === "whitelistRemove" && !hasWhite) ||
        (action === "ban" && hasBan) ||
        (action === "pardon" && !hasBan) ||
        (action === "kick" && !online)
      ) {
        confirmed = true;
        break;
      }
    }
    const result = await this.getPlayers(id, false);
    if (!confirmed) {
      result.warning = `已发送 ${command}，但未能在名单文件中确认结果；请稍后刷新，并查看控制台是否报告错误`;
    }
    void record;
    return result;
  }

  private async getProperties(id: string) {
    const record = this.record(id);
    let raw: string;
    try {
      raw = await readFile(join(record.directory, "server.properties"), "utf8");
    } catch {
      throw new AppError("PROPERTIES_MISSING", "尚未找到 server.properties，请先完成安装");
    }
    return parseProperties(raw);
  }

  private async saveProperties(id: string, revision: string, values: Record<string, string>) {
    return this.withLock(id, async () => {
      const record = this.record(id);
      const path = join(record.directory, "server.properties");
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch {
        throw new AppError("PROPERTIES_MISSING", "尚未找到 server.properties");
      }
      if (sha256Text(raw) !== revision) {
        throw new AppError("PROPERTIES_CONFLICT", "配置文件已被其他程序修改；请重新载入后再编辑，当前更改尚未写入");
      }
      const cleanValues: Record<string, string> = {};
      for (const [key, value] of Object.entries(values)) {
        if (typeof value === "string") cleanValues[key] = value;
      }
      const next = updateProperties(raw, cleanValues);
      if (next !== raw) await writeFileAtomic(path, next);
      const newPort = readPropertyValue(next, "server-port");
      const newIp = readPropertyValue(next, "server-ip");
      if (newPort && /^\d+$/.test(newPort)) record.port = Number(newPort);
      if (newIp !== undefined) record.allowLan = newIp.trim() === "";
      record.updatedAt = nowIso();
      await this.persist();
      this.emitInstance(record);
      return parseProperties(next);
    });
  }

  private async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    for (const rt of this.runtimes.values()) {
      if (rt.restartTimer) clearTimeout(rt.restartTimer);
      rt.installing?.abort(new Error("后台服务退出"));
    }
    const active = this.state.instances.filter((i) => {
      const rt = this.runtime(i.id);
      return rt.process && !["stopped", "crashed"].includes(rt.status);
    });
    await Promise.all(
      active.map((i) =>
        this.stop(i.id).catch((error) => {
          this.appendLog(i.id, "system", `退出时停止失败：${messageOf(error)}`);
        }),
      ),
    );
    if (this.logFlushTimer) clearTimeout(this.logFlushTimer);
    if (this.backupScheduleTimer) clearInterval(this.backupScheduleTimer);
    this.flushLogs();
    await Promise.all([...this.logStores.values()].map((store) => store.flush()));
    await this.games.dispose();
    await this.persistChain.catch(() => undefined);
  }

  async dispose(): Promise<void> {
    await this.shutdown();
  }
}
