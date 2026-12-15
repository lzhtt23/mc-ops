import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile, rename, rm, stat, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import * as tar from "tar";
import type { BackupInfo } from "@mcops/contracts";
import { AppError, messageOf } from "./errors";
import { ensureDir, readJsonFile, sha256File, writeFileAtomic } from "./fsUtil";
import { readPropertyValue } from "./properties";

const CONFIG_FILES = [
  "server.properties",
  "eula.txt",
  "ops.json",
  "whitelist.json",
  "banned-players.json",
  "banned-ips.json",
  "bukkit.yml",
  "spigot.yml",
  "commands.yml",
  "permissions.yml",
];

export interface BackupHooks {
  beforeSnapshot?: () => Promise<() => Promise<void> | void>;
  isStopped?: () => boolean;
  createPreRestore?: () => Promise<BackupInfo>;
  onProgress?: (phase: string, percent: number | undefined, message: string) => void;
}

async function directorySize(path: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += await directorySize(child);
    else if (entry.isFile()) total += (await stat(child)).size;
  }
  return total;
}

function validArchiveEntry(rawPath: string): boolean {
  const path = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!path || path.startsWith("/") || /^[a-zA-Z]:/.test(path)) return false;
  return !path.split("/").some((part) => part === ".." || part === "");
}

export class BackupManager {
  constructor(
    private readonly dataDir: string,
    private readonly options: { retention?: number; minFreeBytes?: number } = {},
  ) {}

  private dir(instanceId: string): string {
    return join(this.dataDir, "backups", instanceId);
  }

  private async readMeta(instanceId: string, backupId: string): Promise<BackupInfo> {
    if (!/^[a-zA-Z0-9-]+$/.test(backupId)) throw new AppError("BACKUP_NOT_FOUND", "备份编号无效");
    const metaPath = join(this.dir(instanceId), `${backupId}.json`);
    try {
      return await readJsonFile<BackupInfo>(metaPath, null as never);
    } catch {
      throw new AppError("BACKUP_NOT_FOUND", "找不到这份备份的元数据");
    }
  }

  async list(instanceId: string): Promise<BackupInfo[]> {
    let names: string[] = [];
    try {
      names = await readdir(this.dir(instanceId));
    } catch {
      return [];
    }
    const result: BackupInfo[] = [];
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      try {
        result.push(JSON.parse(await readFile(join(this.dir(instanceId), name), "utf8")) as BackupInfo);
      } catch {
        // 损坏的孤立元数据不展示为可恢复备份
      }
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async create(
    instance: { id: string; directory: string },
    options: { label?: string; pinned?: boolean; kind?: BackupInfo["kind"] } = {},
    hooks: BackupHooks = {},
  ): Promise<BackupInfo> {
    const kind = options.kind ?? "manual";
    const progress = (percent: number | undefined, message: string) => hooks.onProgress?.(kind === "pre-restore" ? "恢复前备份" : "备份", percent, message);
    const directory = instance.directory;
    let properties = "";
    try {
      properties = await readFile(join(directory, "server.properties"), "utf8");
    } catch {
      // 后面会因为找不到世界而拒绝
    }
    const levelName = readPropertyValue(properties, "level-name")?.trim() || "world";
    if (!/^[^/\\]+$/.test(levelName) || levelName === "." || levelName === "..") {
      throw new AppError("BACKUP_WORLD_INVALID", "server.properties 中的世界名称不合法");
    }
    const worldCandidates = [levelName, `${levelName}_nether`, `${levelName}_the_end`];
    const worldNames: string[] = [];
    for (const name of worldCandidates) {
      try {
        if ((await stat(join(directory, name))).isDirectory()) worldNames.push(name);
      } catch {
        // 世界尚未生成或维度不存在
      }
    }
    if (worldNames.length === 0) throw new AppError("BACKUP_NO_WORLD", "实例中尚无世界存档，先启动一次服务器再备份");
    const configs: string[] = [];
    for (const file of CONFIG_FILES) {
      try {
        if ((await stat(join(directory, file))).isFile()) configs.push(file);
      } catch {
        // optional config
      }
    }
    if (await stat(join(directory, "config")).then((s) => s.isDirectory()).catch(() => false)) configs.push("config");
    const entries = [...worldNames, ...configs];
    let bytes = 0;
    for (const name of entries) {
      const p = join(directory, name);
      const s = await stat(p);
      bytes += s.isDirectory() ? await directorySize(p) : s.size;
    }
    await ensureDir(this.dir(instance.id));
    const fsStat = await statfs(this.dir(instance.id));
    const free = Number(fsStat.bavail) * Number(fsStat.bsize);
    const required = Math.ceil(bytes * 1.1) + (this.options.minFreeBytes ?? 16 * 1024 * 1024);
    if (free < required) {
      throw new AppError(
        "DISK_FULL",
        `备份空间不足：源数据约 ${(bytes / 1048576).toFixed(1)} MB，至少还需 ${(required / 1048576).toFixed(1)} MB 可用空间`,
      );
    }
    const id = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`;
    const fileName = `${id}.tar.gz`;
    const archive = join(this.dir(instance.id), fileName);
    const tmp = `${archive}.part`;
    let release: (() => Promise<void> | void) | undefined;
    try {
      progress(1, "准备一致的存档快照");
      release = await hooks.beforeSnapshot?.();
      progress(5, "正在打包世界与配置");
      await tar.create(
        {
          gzip: true,
          cwd: directory,
          file: tmp,
          portable: true,
          follow: false,
          noDirRecurse: false,
          // Windows 上运行中的服务端会独占 session.lock；它不是世界数据，恢复时由服务端重建。
          filter: (entryPath) => !/(^|[\\/])session\.lock$/i.test(entryPath),
        },
        entries,
      );
      progress(92, "计算校验值");
      const sha256 = await sha256File(tmp);
      const info = await stat(tmp);
      const meta: BackupInfo = {
        id,
        instanceId: instance.id,
        label: (options.label ?? "").trim().slice(0, 80) || (kind === "scheduled" ? "定时备份" : kind === "pre-restore" ? "恢复前自动备份" : "手动备份"),
        fileName,
        size: info.size,
        sha256,
        createdAt: new Date().toISOString(),
        pinned: options.pinned ?? false,
        kind,
        worldNames,
      };
      await rename(tmp, archive);
      await writeFileAtomic(join(this.dir(instance.id), `${id}.json`), `${JSON.stringify(meta, null, 2)}\n`);
      progress(96, "整理保留策略");
      await this.prune(instance.id);
      progress(100, "备份完成");
      return meta;
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      await rm(archive, { force: true }).catch(() => undefined);
      if (error instanceof AppError) throw error;
      throw new AppError("BACKUP_FAILED", `备份失败：${messageOf(error)}`);
    } finally {
      if (release) await Promise.resolve(release()).catch(() => undefined);
      await this.cleanupOrphanPractice(instance.id).catch(() => undefined);
    }
  }

  private async cleanupOrphanPractice(instanceId: string): Promise<void> {
    // 仅清理没有对应元数据的临时文件；已完成备份不受影响。
    const dir = this.dir(instanceId);
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    for (const name of names.filter((n) => n.endsWith(".part"))) {
      await rm(join(dir, name), { force: true }).catch(() => undefined);
    }
  }

  private async prune(instanceId: string, retention = this.options.retention ?? 10): Promise<void> {
    const all = await this.list(instanceId);
    const candidates = all.filter((b) => !b.pinned && b.kind !== "pre-restore").slice(retention);
    for (const item of candidates) await this.delete(instanceId, item.id);
  }

  async delete(instanceId: string, backupId: string): Promise<void> {
    const meta = await this.readMeta(instanceId, backupId);
    await rm(join(this.dir(instanceId), meta.fileName), { force: true });
    await rm(join(this.dir(instanceId), `${backupId}.json`), { force: true });
  }

  async deleteAllForInstance(instanceId: string): Promise<void> {
    await rm(this.dir(instanceId), { recursive: true, force: true });
  }

  async pin(instanceId: string, backupId: string, pinned: boolean): Promise<BackupInfo> {
    const meta = await this.readMeta(instanceId, backupId);
    const updated = { ...meta, pinned };
    await writeFileAtomic(join(this.dir(instanceId), `${backupId}.json`), `${JSON.stringify(updated, null, 2)}\n`);
    return updated;
  }

  async verifyArchive(instanceId: string, backupId: string): Promise<BackupInfo> {
    const meta = await this.readMeta(instanceId, backupId);
    const archive = join(this.dir(instanceId), meta.fileName);
    let actual: string;
    try {
      actual = await sha256File(archive);
    } catch {
      throw new AppError("BACKUP_ARCHIVE_MISSING", "备份归档已丢失，保留的元数据不能用于恢复");
    }
    if (actual !== meta.sha256) throw new AppError("BACKUP_CORRUPT", "备份归档校验失败，文件可能已损坏或被改动");
    return meta;
  }

  async restore(
    instance: { id: string; directory: string },
    backupId: string,
    hooks: BackupHooks = {},
  ): Promise<void> {
    const progress = (percent: number | undefined, message: string) => hooks.onProgress?.("恢复", percent, message);
    if (hooks.isStopped && !hooks.isStopped()) throw new AppError("SERVER_RUNNING", "恢复备份前需先停止服务器");
    const meta = await this.verifyArchive(instance.id, backupId);
    const archive = join(this.dir(instance.id), meta.fileName);
    const token = randomUUID().slice(0, 8);
    const staging = `${instance.directory}.mcops-restore-${token}`;
    const rollback = `${instance.directory}.mcops-rollback-${token}`;
    let moved: string[] = [];
    let installed: string[] = [];
    try {
      progress(4, "检查归档目录结构");
      let unsafe = false;
      let hasLevelData = false;
      await tar.list({
        file: archive,
        strict: true,
        onReadEntry: (entry) => {
          const p = String(entry.path);
          if (!validArchiveEntry(p)) unsafe = true;
          const type = String(entry.type);
          if (type !== "File" && type !== "Directory") unsafe = true;
          if (p.replace(/\\/g, "/").endsWith("/level.dat")) hasLevelData = true;
        },
      });
      if (unsafe) throw new AppError("BACKUP_UNSAFE", "归档包含不安全的路径或链接，已拒绝恢复");
      if (!hasLevelData) throw new AppError("BACKUP_NO_WORLD_DATA", "归档中找不到世界数据");
      await mkdirSafe(staging);
      progress(12, "解压到暂存目录");
      await tar.x({ file: archive, cwd: staging, strict: true, preservePaths: false, unlink: true });
      await this.cleanupStagingMarkers(staging);
      if (hooks.createPreRestore) {
        progress(38, "创建恢复前备份");
        await hooks.createPreRestore();
      }
      progress(72, "替换世界与配置");
      await ensureDir(rollback);
      const entries = await readdir(staging);
      for (const name of entries) {
        const target = join(instance.directory, name);
        const backup = join(rollback, name);
        try {
          await rename(target, backup);
          moved.push(name);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await rename(join(staging, name), target);
        installed.push(name);
      }
      progress(95, "清理旧文件");
      await rm(rollback, { recursive: true, force: true });
      await rm(staging, { recursive: true, force: true });
      progress(100, "恢复完成");
    } catch (error) {
      // 回滚：删除已经放入的新内容，再把原内容移回。
      for (const name of installed.reverse()) {
        await rm(join(instance.directory, name), { recursive: true, force: true }).catch(() => undefined);
      }
      for (const name of moved.reverse()) {
        await rename(join(rollback, name), join(instance.directory, name)).catch(() => undefined);
      }
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      await rm(rollback, { recursive: true, force: true }).catch(() => undefined);
      if (error instanceof AppError) throw error;
      throw new AppError("RESTORE_FAILED", `恢复失败，已尝试还原原文件：${messageOf(error)}`);
    }
  }

  private async cleanupStagingMarkers(staging: string): Promise<void> {
    // 只处理暂存根内的 tar 元数据条目，不跟随链接。
    for (const name of await readdir(staging)) {
      if (name === "pax_global_header") await rm(join(staging, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function mkdirSafe(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
  await ensureDir(path);
}
