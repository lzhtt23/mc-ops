import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type {
  ClientVersionInfo,
  GameAccount,
  GameDiagnostic,
  GameInstanceRecord,
  GameInstanceView,
  GameProgress,
  GameSession,
  ImportCandidate,
  InstallGameInput,
  LogLine,
  ModEntry,
  ContentKind,
} from "@mcops/contracts";
import {
  buildLaunchPlan,
  extractNatives,
  importMod,
  installClientVersion,
  listClientVersions,
  listLoaderVersions,
  listExtendedLoaderVersions,
  listMods,
  offlineUuid,
  pathExists,
  removeMod,
  searchModrinth,
  listModrinthVersions,
  installModrinthContent,
  installModrinthContentWithDependencies,
  listContentFiles,
  detectShaderSupport,
  searchCurseForge,
  installCurseForgeContent,
  searchMcmod,
  resolveVersionChain,
  scanMinecraftRoot,
  setModEnabled,
} from "@mcops/minecraft-client";
import { AppError, messageOf } from "./errors";
import { ensureDir, isFilesystemOrUserRoot, normalizedPath, readJsonFile, writeFileAtomic } from "./fsUtil";
import { JavaManager } from "./java";
import { LogStore, stripAnsi } from "./logs";
import type { DaemonMessage } from "@mcops/contracts";

interface GameState {
  version: 1;
  accounts: GameAccount[];
  instances: GameInstanceRecord[];
}

interface GameRuntime {
  process?: ChildProcess;
  session?: GameSession;
  installing?: AbortController;
  launchTimer?: NodeJS.Timeout;
  diagnostic?: GameDiagnostic;
  lastError?: string;
  intentionalStop?: boolean;
}

export interface GameServiceOptions {
  dataDir: string;
  broadcast: (message: DaemonMessage) => void;
  commandOverride?: (command: string, args: string[], cwd: string) => { command: string; args: string[] };
}

const SUSPICIOUS: Array<{ pattern: RegExp; category: string; title: string; suggestions: string[] }> = [
  { pattern: /Timed out trying to setup the Game Window|Failed to initialize graphics window|EARLYDISPLAY.*ERROR DISPLAY/i, category: "display", title: "游戏窗口初始化失败", suggestions: ["确认只启动一个游戏实例后重试", "关闭全屏或降低分辨率后重试", "在 PCL2 中能正常启动时，检查独显与远程桌面虚拟显示器"] },
  { pattern: /OutOfMemoryError|Java heap space/i, category: "memory", title: "游戏内存不足", suggestions: ["提高该实例的最大内存", "减少模组数量或降低渲染距离"] },
  { pattern: /UnsupportedClassVersionError|class file version/i, category: "java", title: "Java 版本与游戏不匹配", suggestions: ["在实例设置中更换正确的 Java 主版本", "让 MC-Ops 重新准备所需 Java"] },
  { pattern: /Missing or unsupported mandatory dependencies|Incompatible mod set|ModResolutionException/i, category: "mods", title: "模组依赖冲突", suggestions: ["在 Mods 页停用最近加入的模组", "检查模组前置与游戏版本"] },
  { pattern: /could not find org\.lwjgl|UnsatisfiedLinkError|lwjgl/i, category: "natives", title: "图形/本地库加载失败", suggestions: ["修复客户端文件", "检查显卡驱动和系统架构"] },
  { pattern: /Failed to download|FileNotFoundException|NoSuchFileException/i, category: "files", title: "客户端文件缺失", suggestions: ["运行修复", "检查游戏目录是否被移动"] },
];

export class GameService {
  private readonly stateFile: string;
  private readonly gamesRoot: string;
  readonly minecraftRoot: string;
  private state: GameState = { version: 1, accounts: [], instances: [] };
  private readonly runtimes = new Map<string, GameRuntime>();
  private readonly logs = new Map<string, LogStore>();
  private readonly javaManagers = new Map<number, JavaManager>();

  constructor(private readonly options: GameServiceOptions) {
    this.stateFile = join(options.dataDir, "games", "state.json");
    this.gamesRoot = join(options.dataDir, "games");
    this.minecraftRoot = join(options.dataDir, "minecraft");
  }

  async init(): Promise<void> {
    await ensureDir(this.gamesRoot);
    await ensureDir(this.minecraftRoot);
    const loaded = await readJsonFile<GameState>(this.stateFile, { version: 1, accounts: [], instances: [] }).catch(() => {
      throw new AppError("GAME_STATE_CORRUPT", "游戏库清单无法解析，原文件未修改");
    });
    if (!Array.isArray(loaded.instances) || !Array.isArray(loaded.accounts)) throw new AppError("GAME_STATE_VERSION", "游戏库清单版本不受支持");
    this.state = loaded;
    for (const instance of this.state.instances) {
      this.runtimes.set(instance.id, {});
      const store = new LogStore(join(this.options.dataDir, "logs", "games", instance.id, "game.log"));
      await store.init();
      this.logs.set(instance.id, store);
    }
  }

  private persist(): Promise<void> {
    return writeFileAtomic(this.stateFile, `${JSON.stringify(this.state, null, 2)}\n`);
  }

  private record(id: string): GameInstanceRecord {
    const found = this.state.instances.find((item) => item.id === id);
    if (!found) throw new AppError("GAME_NOT_FOUND", "找不到这个游戏实例");
    return found;
  }

  private runtime(id: string): GameRuntime {
    let found = this.runtimes.get(id);
    if (!found) {
      found = {};
      this.runtimes.set(id, found);
    }
    return found;
  }

  private log(id: string): LogStore {
    let store = this.logs.get(id);
    if (!store) {
      store = new LogStore(join(this.options.dataDir, "logs", "games", id, "game.log"));
      this.logs.set(id, store);
    }
    return store;
  }

  private view(record: GameInstanceRecord): GameInstanceView {
    const runtime = this.runtime(record.id);
    const running = runtime.session?.status === "launching" || runtime.session?.status === "running";
    const status: GameInstanceView["status"] = runtime.installing
      ? "installing"
      : running
        ? "running"
        : runtime.lastError
          ? "error"
          : record.install || record.source === "imported"
            ? "ready"
            : "not_installed";
    return {
      ...record,
      status,
      ...(runtime.installing ? { installing: true } : {}),
      ...(running && runtime.session?.pid ? { pid: runtime.session.pid } : {}),
      ...(runtime.lastError ? { lastError: runtime.lastError } : {}),
      ...(running && runtime.session?.startedAt ? { sessionStartedAt: runtime.session.startedAt } : {}),
      ...(runtime.diagnostic ? { diagnostic: runtime.diagnostic } : {}),
    };
  }

  private emitInstance(record: GameInstanceRecord): void {
    this.options.broadcast({ event: "game.instance", data: { instance: this.view(record) } });
  }

  private emitProgress(progress: GameProgress): void {
    this.options.broadcast({ event: "game.progress", data: progress });
  }

  private emitSession(session: GameSession): void {
    this.options.broadcast({ event: "game.session", data: { session } });
  }

  private appendLog(id: string, stream: LogLine["stream"], text: string): void {
    const line = this.log(id).append(stream, text);
    this.options.broadcast({ event: "game.log", data: { id, lines: [line] } });
  }

  private java(major: number): JavaManager {
    let manager = this.javaManagers.get(major);
    if (!manager) {
      manager = new JavaManager({ dataDir: this.options.dataDir, targetMajor: major });
      this.javaManagers.set(major, manager);
    }
    return manager;
  }

  async request(method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as Record<string, unknown>;
    switch (method) {
      case "games.catalog":
        return listClientVersions(p.includeSnapshots === true);
      case "games.loaders":
        return listExtendedLoaderVersions(String(p.mcVersion ?? ""), p.loader === "quilt" || p.loader === "forge" || p.loader === "neoforge" ? p.loader : "fabric");
      case "games.instances.list":
        return this.state.instances.map((item) => this.view(item));
      case "games.install":
        return this.install(params as InstallGameInput);
      case "games.cancelInstall": {
        const id = String(p.id ?? "");
        this.runtime(id).installing?.abort(new Error("安装已取消"));
        return { ok: true };
      }
      case "games.instances.update":
        return this.update(String(p.id ?? ""), (p.patch ?? {}) as Record<string, unknown>);
      case "games.instances.delete":
        return this.delete(String(p.id ?? ""), p.deleteFiles === true);
      case "games.repair":
        return this.repair(String(p.id ?? ""));
      case "games.javaPath": {
        const major = Number(p.major);
        if (![17, 21].includes(major)) throw new AppError("JAVA_MAJOR_INVALID", "只支持 Java 17 或 21");
        return await this.java(major).ensure();
      }
      case "games.importScan":
        return scanMinecraftRoot(resolve(String(p.root ?? "")));
      case "games.importCommit":
        return this.importVersion(String(p.root ?? ""), String(p.versionId ?? ""), typeof p.name === "string" ? p.name : undefined);
      case "games.accounts.list":
        return this.state.accounts;
      case "games.accounts.addOffline":
        return this.addAccount(String(p.name ?? ""));
      case "games.accounts.remove": {
        this.state.accounts = this.state.accounts.filter((a) => a.id !== String(p.id ?? ""));
        await this.persist();
        return { ok: true };
      }
      case "games.launch":
        return this.launch(String(p.id ?? ""), String(p.accountId ?? ""), p.server as { host: string; port: number } | undefined);
      case "games.launchOnline": {
        const session = p.session as { profile?: { id?: string; name?: string }; accessToken?: string } | undefined;
        if (!session?.profile?.id || !session.profile.name || !session.accessToken) throw new AppError("ONLINE_SESSION_INVALID", "微软正版会话无效");
        return this.launch(String(p.id ?? ""), "", p.server as { host: string; port: number } | undefined, { profile: { id: session.profile.id, name: session.profile.name }, accessToken: session.accessToken });
      }
      case "games.stop":
        return this.stop(String(p.id ?? ""));
      case "games.logs.history":
        return this.log(String(p.id ?? "")).history(typeof p.limit === "number" ? p.limit : 2000);
      case "games.mods.list":
        return listMods(this.record(String(p.id ?? "")).gameDir);
      case "games.mods.setEnabled":
        return setModEnabled(this.record(String(p.id ?? "")).gameDir, String(p.fileName ?? ""), p.enabled === true);
      case "games.mods.import":
        return importMod(this.record(String(p.id ?? "")).gameDir, String(p.sourcePath ?? ""));
      case "games.mods.remove":
        return removeMod(this.record(String(p.id ?? "")).gameDir, String(p.fileName ?? ""));
      case "games.content.search":
        if (p.source === "curseforge") return searchCurseForge({ query: String(p.query ?? ""), kind: this.contentKind(p.kind), mcVersion: String(p.mcVersion ?? ""), loader: typeof p.loader === "string" ? p.loader : undefined, limit: typeof p.limit === "number" ? p.limit : undefined, ...(typeof p.apiKey === "string" ? { apiKey: p.apiKey } : {}) });
        return searchModrinth({
          query: String(p.query ?? ""),
          kind: this.contentKind(p.kind),
          mcVersion: String(p.mcVersion ?? ""),
          loader: typeof p.loader === "string" ? p.loader : undefined,
          limit: typeof p.limit === "number" ? p.limit : undefined,
          offset: typeof p.offset === "number" ? p.offset : undefined,
        });
      case "games.content.versions":
        return listModrinthVersions(String(p.projectId ?? ""), {
          kind: this.contentKind(p.kind),
          mcVersion: String(p.mcVersion ?? ""),
          loader: typeof p.loader === "string" ? p.loader : undefined,
        });
      case "games.content.install":
        return this.installContent(String(p.id ?? ""), this.contentKind(p.kind), String(p.projectId ?? ""), typeof p.versionId === "string" ? p.versionId : undefined, p.source === "curseforge" ? "curseforge" : "modrinth", typeof p.apiKey === "string" ? p.apiKey : undefined);
      case "games.content.list":
        return listContentFiles(this.record(String(p.id ?? "")).gameDir, this.contentKind(p.kind));
      case "games.content.capabilities": {
        const record = this.record(String(p.id ?? ""));
        if (this.contentKind(p.kind) !== "shader") return { supported: true, reason: "当前内容类型不需要额外加载器" };
        return detectShaderSupport(record.gameDir, record.loader, record.versionId);
      }
      case "content.mcmod.search":
        return searchMcmod(String(p.query ?? ""), typeof p.limit === "number" ? p.limit : 12);
      default:
        throw new AppError("UNKNOWN_GAME_METHOD", `未知游戏操作：${method}`);
    }
  }

  private validateName(name: string): string {
    const value = name.trim();
    if (!value || value.length > 40) throw new AppError("GAME_NAME_INVALID", "实例名称需要 1–40 个字符");
    return value;
  }

  private contentKind(value: unknown): ContentKind {
    if (value === "mod" || value === "resourcepack" || value === "shader") return value;
    throw new AppError("CONTENT_KIND_INVALID", "不支持的内容类型");
  }

  private async installContent(id: string, kind: ContentKind, projectId: string, versionId: string | undefined, source: "modrinth" | "curseforge", apiKey?: string) {
    const record = this.record(id);
    const status = this.view(record).status;
    if (status === "running" || status === "installing") throw new AppError("GAME_BUSY", "请先结束游戏或等待安装完成，再修改实例内容");
    if (source === "curseforge") return installCurseForgeContent(record.gameDir, kind, projectId, versionId, record.mcVersion, record.loader, apiKey);
    return installModrinthContentWithDependencies(record.gameDir, kind, projectId, versionId, record.mcVersion, record.loader, (dependency) => {
      this.emitProgress({ instanceId: id, kind: "install", phase: "依赖", message: `正在安装前置模组 ${dependency}` });
    });
  }

  private async install(input: InstallGameInput): Promise<GameInstanceView> {
    const name = this.validateName(input.name);
    if (!/^\d+(\.\d+){1,3}$/.test(input.mcVersion)) throw new AppError("GAME_VERSION_INVALID", "Minecraft 版本号不合法");
    if (!["vanilla", "fabric", "quilt"].includes(input.loader)) throw new AppError("GAME_LOADER_INVALID", "当前只支持原版、Fabric 和 Quilt 安装");
    if (input.loader !== "vanilla" && !input.loaderVersion) throw new AppError("LOADER_VERSION_REQUIRED", "请选择加载器版本");
    const id = randomUUID();
    const gameDir = input.directory ? resolve(input.directory) : join(this.gamesRoot, id, "game");
    if (isFilesystemOrUserRoot(gameDir, process.env.USERPROFILE ?? "", this.options.dataDir)) throw new AppError("GAME_DIR_UNSAFE", "不能使用根目录或用户主目录作为游戏目录");
    await ensureDir(gameDir);
    const now = new Date().toISOString();
    const record: GameInstanceRecord = {
      id,
      name,
      source: "managed",
      rootDir: this.minecraftRoot,
      versionId: input.mcVersion,
      mcVersion: input.mcVersion,
      loader: input.loader,
      ...(input.loaderVersion ? { loaderVersion: input.loaderVersion } : {}),
      gameDir,
      javaMajor: 21,
      memoryMb: input.memoryMb ?? 4096,
      minMemoryMb: 512,
      width: 1280,
      height: 720,
      fullscreen: false,
      extraJvmArgs: "",
      install: null,
      createdAt: now,
      updatedAt: now,
    };
    this.state.instances.push(record);
    const runtime = this.runtime(id);
    runtime.installing = new AbortController();
    this.logs.set(id, new LogStore(join(this.options.dataDir, "logs", "games", id, "game.log")));
    await this.persist();
    this.emitInstance(record);
    try {
      let loaderJavaPath: string | undefined;
      if (input.loader === "forge" || input.loader === "neoforge") {
        const javaMajor = /^1\.(2[1-9]|[3-9]\d)\./.test(input.mcVersion) ? 21 : 17;
        loaderJavaPath = (await this.java(javaMajor).ensure()).path;
      }
      const result = await installClientVersion({
        mcVersion: input.mcVersion,
        loader: input.loader,
        ...(input.loaderVersion ? { loaderVersion: input.loaderVersion } : {}),
        rootDir: this.minecraftRoot,
        ...(loaderJavaPath ? { javaPath: loaderJavaPath } : {}),
        signal: runtime.installing.signal,
        onLog: (line) => this.emitProgress({ instanceId: id, kind: "install", phase: "官方安装器", message: line }),
        onProgress: (phase, percent, message) =>
          this.emitProgress({ instanceId: id, kind: "install", phase, ...(percent === undefined ? {} : { percent }), message }),
      });
      record.versionId = result.versionId;
      record.install = {
        versionId: result.versionId,
        versionJson: result.versionJson,
        ...(result.clientJar ? { clientJar: result.clientJar } : {}),
        assetIndex: result.assetIndexId,
        installedAt: new Date().toISOString(),
        javaMajor: result.javaMajor,
      };
      record.javaMajor = result.javaMajor;
      record.updatedAt = new Date().toISOString();
      await this.persist();
      this.emitProgress({ instanceId: id, kind: "install", phase: "完成", percent: 100, message: "客户端安装完成", done: true });
      this.emitInstance(record);
      return this.view(record);
    } catch (error) {
      runtime.lastError = runtime.installing.signal.aborted ? "安装已取消" : messageOf(error);
      this.emitProgress({ instanceId: id, kind: "install", phase: "失败", message: runtime.lastError, done: true, error: runtime.lastError });
      this.emitInstance(record);
      throw error instanceof AppError ? error : new AppError(runtime.installing.signal.aborted ? "GAME_INSTALL_CANCELLED" : "GAME_INSTALL_FAILED", runtime.lastError);
    } finally {
      runtime.installing = undefined;
    }
  }

  private async update(id: string, patch: Record<string, unknown>): Promise<GameInstanceView> {
    const record = this.record(id);
    if (this.runtime(id).session) throw new AppError("GAME_RUNNING", "游戏运行期间不能修改启动设置");
    if (patch.name !== undefined) record.name = this.validateName(String(patch.name));
    if (patch.memoryMb !== undefined) {
      const value = Number(patch.memoryMb);
      if (!Number.isInteger(value) || value < 1024 || value > 131072) throw new AppError("GAME_MEMORY_INVALID", "内存需要是 1024–131072 MB 的整数");
      record.memoryMb = value;
    }
    for (const key of ["width", "height"] as const) {
      if (patch[key] !== undefined) {
        const value = Number(patch[key]);
        if (!Number.isInteger(value) || value < 320 || value > 10000) throw new AppError("GAME_RESOLUTION_INVALID", "窗口尺寸需要是 320–10000 的整数");
        record[key] = value;
      }
    }
    if (patch.fullscreen !== undefined) record.fullscreen = patch.fullscreen === true;
    if (patch.extraJvmArgs !== undefined) record.extraJvmArgs = String(patch.extraJvmArgs).slice(0, 4000);
    if (patch.javaPath !== undefined) record.javaPath = String(patch.javaPath);
    record.updatedAt = new Date().toISOString();
    await this.persist();
    this.emitInstance(record);
    return this.view(record);
  }

  private async delete(id: string, deleteFiles: boolean): Promise<{ ok: true }> {
    const record = this.record(id);
    if (this.runtime(id).session) throw new AppError("GAME_RUNNING", "先结束游戏，再删除实例");
    this.state.instances = this.state.instances.filter((item) => item.id !== id);
    await this.persist();
    if (deleteFiles && record.source === "managed" && normalizedPath(record.gameDir).startsWith(normalizedPath(join(this.gamesRoot, id)))) {
      await rm(join(this.gamesRoot, id), { recursive: true, force: true });
    }
    this.runtimes.delete(id);
    this.logs.delete(id);
    return { ok: true };
  }

  private async repair(id: string): Promise<GameInstanceView> {
    const record = this.record(id);
    if (record.source !== "managed") throw new AppError("GAME_IMPORTED", "引用型实例使用原始 .minecraft；请修复原安装或重新导入");
    if (!["vanilla", "fabric", "quilt", "forge", "neoforge"].includes(record.loader)) throw new AppError("GAME_LOADER_INVALID", "该版本不支持自动修复");
    const runtime = this.runtime(id);
    if (runtime.installing) throw new AppError("GAME_BUSY", "已经有一个安装任务");
    runtime.installing = new AbortController();
    try {
      const javaRuntime = await this.java(record.javaMajor || 21).ensure();
      const result = await installClientVersion({
        mcVersion: record.mcVersion,
        loader: record.loader as "vanilla" | "fabric" | "quilt" | "forge" | "neoforge",
        ...(record.loaderVersion ? { loaderVersion: record.loaderVersion } : {}),
        rootDir: record.rootDir,
        javaPath: record.javaPath || javaRuntime.path,
        signal: runtime.installing.signal,
        onLog: (line) => this.emitProgress({ instanceId: id, kind: "repair", phase: "官方安装器", message: line }),
        onProgress: (phase, percent, message) => this.emitProgress({ instanceId: id, kind: "repair", phase, ...(percent === undefined ? {} : { percent }), message }),
      });
      record.install = {
        versionId: result.versionId,
        versionJson: result.versionJson,
        ...(result.clientJar ? { clientJar: result.clientJar } : {}),
        assetIndex: result.assetIndexId,
        installedAt: new Date().toISOString(),
        javaMajor: result.javaMajor,
      };
      runtime.lastError = undefined;
      await this.persist();
      this.emitProgress({ instanceId: id, kind: "repair", phase: "完成", percent: 100, message: "修复完成", done: true });
      this.emitInstance(record);
      return this.view(record);
    } catch (error) {
      this.emitProgress({ instanceId: id, kind: "repair", phase: "失败", message: messageOf(error), done: true, error: messageOf(error) });
      throw error;
    } finally {
      runtime.installing = undefined;
    }
  }

  private async importVersion(rootInput: string, versionId: string, name?: string): Promise<GameInstanceView> {
    const root = resolve(rootInput);
    const candidates = await scanMinecraftRoot(root);
    const candidate = candidates.find((item) => item.versionId === versionId);
    if (!candidate) throw new AppError("GAME_IMPORT_NOT_FOUND", "没有找到这个版本");
    if (!candidate.launchable) throw new AppError("GAME_IMPORT_INCOMPLETE", "该版本缺少客户端 jar 或库文件，补全原安装后再导入");
    const resolved = await resolveVersionChain(root, versionId);
    const now = new Date().toISOString();
    const record: GameInstanceRecord = {
      id: randomUUID(),
      name: this.validateName(name ?? versionId),
      source: "imported",
      rootDir: root,
      versionId,
      mcVersion: candidate.mcVersion,
      loader: candidate.loader,
      ...(candidate.loaderVersion ? { loaderVersion: candidate.loaderVersion } : {}),
      gameDir: root,
      javaMajor: resolved.javaMajor,
      memoryMb: 4096,
      minMemoryMb: 512,
      width: 1280,
      height: 720,
      fullscreen: false,
      extraJvmArgs: "",
      install: {
        versionId,
        versionJson: candidate.versionJson,
        assetIndex: resolved.assetIndexId,
        installedAt: now,
        javaMajor: resolved.javaMajor,
      },
      createdAt: now,
      updatedAt: now,
    };
    this.state.instances.push(record);
    this.runtimes.set(record.id, {});
    this.logs.set(record.id, new LogStore(join(this.options.dataDir, "logs", "games", record.id, "game.log")));
    await this.persist();
    this.emitInstance(record);
    return this.view(record);
  }

  private async addAccount(nameInput: string): Promise<GameAccount> {
    const name = nameInput.trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) throw new AppError("ACCOUNT_NAME_INVALID", "离线名称需要 3–16 位字母、数字或下划线");
    if (this.state.accounts.some((account) => account.name.toLowerCase() === name.toLowerCase())) {
      throw new AppError("ACCOUNT_EXISTS", "这个离线名称已经在使用");
    }
    const account: GameAccount = { id: randomUUID(), type: "offline", name, uuid: offlineUuid(name), createdAt: new Date().toISOString() };
    this.state.accounts.push(account);
    await this.persist();
    return account;
  }

  private async launch(id: string, accountId: string, server?: { host: string; port: number }, online?: { profile: { id: string; name: string }; accessToken: string }): Promise<GameSession> {
    const record = this.record(id);
    const runtime = this.runtime(id);
    if (runtime.session) throw new AppError("GAME_RUNNING", "这个实例已经在运行");
    const account = this.state.accounts.find((item) => item.id === accountId);
    if (!online && !account) throw new AppError("ACCOUNT_NOT_FOUND", "先选择一个离线账户");
    if (!record.install && record.source !== "imported") throw new AppError("GAME_NOT_INSTALLED", "客户端尚未安装完成");
    await ensureDir(record.gameDir);
    this.emitProgress({ instanceId: id, kind: "launch", phase: "检查", percent: 1, message: "正在检查客户端文件与 Java" });
    try {
      if (server && !["127.0.0.1", "localhost", "::1"].includes(server.host)) throw new AppError("GAME_SERVER_INVALID", "自动加入只支持本机服务器");
      await extractNatives(record.rootDir, record.versionId);
      const java = await this.java(record.javaMajor).ensure();
      const plan = await buildLaunchPlan(record.rootDir, record.versionId, {
        rootDir: record.rootDir,
        versionId: record.versionId,
        gameDir: record.gameDir,
        javaPath: record.javaPath || java.path,
        memoryMb: record.memoryMb,
        width: record.width,
        height: record.height,
        fullscreen: record.fullscreen,
        extraJvmArgs: record.extraJvmArgs,
        profile: online
          ? { name: online.profile.name, uuid: online.profile.id, accessToken: online.accessToken, userType: "msa" }
          : { name: account!.name, uuid: account!.uuid, accessToken: "0", userType: "legacy" },
        ...(server ? { server } : {}),
      });
      const spec = this.options.commandOverride?.(plan.command, plan.args, plan.cwd) ?? { command: plan.command, args: plan.args };
      if (process.platform === "win32" && /java\.exe$/i.test(spec.command)) {
        const javaw = join(dirname(spec.command), "javaw.exe");
        if (existsSync(javaw)) spec.command = javaw;
      }
      const child = spawn(spec.command, spec.args, {
        cwd: plan.cwd,
        windowsHide: false,
        detached: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
      });
      const startedAt = new Date().toISOString();
      const session: GameSession = { instanceId: id, accountId, ...(child.pid ? { pid: child.pid } : {}), status: "launching", startedAt };
      runtime.session = session;
      runtime.lastError = undefined;
      runtime.diagnostic = undefined;
      runtime.process = child;
      this.emitSession(session);
      this.emitInstance(record);
      child.stdout.on("data", (chunk: Buffer) => this.consumeLog(id, "stdout", chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => this.consumeLog(id, "stderr", chunk.toString("utf8")));
      child.once("error", (error) => {
        runtime.lastError = `无法启动 Java：${error.message}`;
        session.status = "crashed";
        session.lastError = runtime.lastError;
        this.emitSession(session);
        this.emitInstance(record);
      });
      child.once("exit", (code) => {
        const intentional = runtime.intentionalStop === true;
        runtime.intentionalStop = false;
        runtime.process = undefined;
        runtime.session = undefined;
        session.status = code === 0 || intentional ? "exited" : "crashed";
        session.exitCode = code;
        session.endedAt = new Date().toISOString();
        runtime.lastError = code === 0 || intentional ? undefined : `Game exited with code ${code}`;
        runtime.diagnostic = code === 0 || intentional ? undefined : this.diagnose(id);
        if (runtime.launchTimer) clearTimeout(runtime.launchTimer);
        this.emitSession(session);
        this.emitInstance(record);
        void this.log(id).flush();
      });
      runtime.launchTimer = setTimeout(() => {
        if (runtime.session && runtime.process) {
          runtime.session.status = "running";
          this.emitSession(runtime.session);
        }
      }, 4000);
      record.lastPlayedAt = startedAt;
      record.updatedAt = startedAt;
      await this.persist();
      this.emitProgress({ instanceId: id, kind: "launch", phase: "启动", percent: 100, message: "游戏进程已启动", done: true });
      return session;
    } catch (error) {
      runtime.lastError = messageOf(error);
      this.emitProgress({ instanceId: id, kind: "launch", phase: "失败", message: runtime.lastError, done: true, error: runtime.lastError });
      this.emitInstance(record);
      throw error instanceof AppError ? error : new AppError("GAME_LAUNCH_FAILED", runtime.lastError);
    }
  }

  private consumeLog(id: string, stream: "stdout" | "stderr", chunk: string): void {
    for (const line of stripAnsi(chunk).split(/\r?\n/)) if (line) this.appendLog(id, stream, line);
  }

  private diagnose(id: string): GameDiagnostic | undefined {
    const text = this.log(id).history(400).map((line) => line.text).join("\n");
    for (const item of SUSPICIOUS) {
      if (item.pattern.test(text)) {
        return { category: item.category, title: item.title, detail: "已从游戏最后日志中识别到可能原因。", suggestions: item.suggestions };
      }
    }
    return { category: "unknown", title: "游戏异常退出", detail: "没有匹配到已知错误模式，请查看日志末尾。", suggestions: ["检查日志和 hs_err 文件", "在设置中提高内存或暂时停用模组"] };
  }

  private async stop(id: string): Promise<{ ok: true }> {
    const runtime = this.runtime(id);
    if (!runtime.process?.pid) return { ok: true };
    runtime.intentionalStop = true;
    if (process.platform === "win32") {
      await new Promise<void>((resolveKill) => {
        const child = spawn("taskkill", ["/PID", String(runtime.process!.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        child.once("close", () => resolveKill());
        child.once("error", () => resolveKill());
      });
    } else runtime.process.kill("SIGKILL");
    return { ok: true };
  }

  async dispose(): Promise<void> {
    for (const runtime of this.runtimes.values()) {
      runtime.installing?.abort(new Error("MC-Ops 正在退出"));
      if (runtime.launchTimer) clearTimeout(runtime.launchTimer);
    }
    await Promise.all([...this.logs.values()].map((store) => store.flush()));
  }
}
