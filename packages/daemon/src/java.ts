import { spawn } from "node:child_process";
import { arch as processArch, homedir, platform as processPlatform } from "node:os";
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import extractZip from "extract-zip";
import type { JavaInstall } from "@mcops/contracts";
import { fetchJson, downloadVerified, type DownloadOptions, type ProgressFn } from "@mcops/providers";
import { AppError, messageOf } from "./errors";
import { ensureDir, pathExists, writeFileAtomic, readJsonFile } from "./fsUtil";

export interface JavaProbe {
  major: number;
  version: string;
  vendor?: string;
}

export function parseJavaVersionOutput(output: string): JavaProbe | null {
  const match = output.match(/version\s+"([^"]+)"/i) ?? output.match(/openjdk\s+([0-9][^\s]*)/i);
  if (!match) return null;
  const version = match[1]!;
  const parts = version.split(/[._+-]/);
  const first = Number(parts[0]);
  if (!Number.isFinite(first)) return null;
  const major = first === 1 ? Number(parts[1]) : first;
  if (!Number.isFinite(major)) return null;
  const vendorLine = output.split(/\r?\n/).find((line) => /runtime environment|64-bit server vm/i.test(line));
  return { major, version, ...(vendorLine ? { vendor: vendorLine.trim() } : {}) };
}

export function javaExecutableName(): string {
  return process.platform === "win32" ? "java.exe" : "java";
}

export function probeJava(command: string, timeoutMs = 5000): Promise<JavaProbe | null> {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const finish = (value: JavaProbe | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child;
    try {
      child = spawn(command, ["-version"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      finish(null);
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, timeoutMs);
    const collect = (chunk: Buffer) => {
      if (output.length < 8192) output += chunk.toString("utf8");
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", () => finish(null));
    child.once("close", (code) => finish(code === 0 ? parseJavaVersionOutput(output) : null));
  });
}

interface AdoptiumAsset {
  version: { semver?: string };
  binary: { package: { link: string; checksum: string; size: number; name: string } };
}

export interface JavaManagerOptions {
  dataDir: string;
  targetMajor?: number;
  fetchImpl?: typeof fetch;
  probe?: (command: string) => Promise<JavaProbe | null>;
  onProgress?: (received: number, total?: number) => void;
}

export class JavaManager {
  private readonly targetMajor: number;
  private readonly probe: (command: string) => Promise<JavaProbe | null>;

  constructor(private readonly options: JavaManagerOptions) {
    this.targetMajor = options.targetMajor ?? 21;
    this.probe = options.probe ?? probeJava;
  }

  private executable(root: string): string {
    return join(root, "bin", javaExecutableName());
  }

  private runtimeDir(): string {
    return join(this.options.dataDir, "runtimes", `temurin-${this.targetMajor}-${processPlatform()}-${processArch()}`);
  }

  async findExisting(): Promise<JavaInstall | null> {
    const candidates: string[] = [];
    if (process.env.JAVA_HOME) candidates.push(this.executable(process.env.JAVA_HOME));
    candidates.push(join(homedir(), ".jdks", String(this.targetMajor))); // usually not executable; harmless probe
    const managed = this.executable(this.runtimeDir());
    candidates.unshift(managed);
    candidates.push(javaExecutableName());
    for (const candidate of candidates) {
      if (candidate.endsWith(String(this.targetMajor)) && !candidate.endsWith(javaExecutableName())) continue;
      const probe = await this.probe(candidate);
      if (probe?.major === this.targetMajor) {
        return {
          path: candidate === javaExecutableName() ? candidate : candidate,
          major: probe.major,
          source: candidate === managed ? "managed" : "system",
          ...(probe.vendor ? { vendor: probe.vendor } : {}),
        };
      }
    }
    return null;
  }

  async ensure(signal?: AbortSignal, onProgress?: ProgressFn): Promise<JavaInstall> {
    const existing = await this.findExisting();
    if (existing) return existing;
    const dir = this.runtimeDir();
    const managedJava = this.executable(dir);
    if (await pathExists(managedJava)) {
      await chmod(managedJava, 0o755).catch(() => undefined);
      const probe = await this.probe(managedJava);
      if (probe?.major === this.targetMajor) return { path: managedJava, major: probe.major, source: "managed", vendor: probe.vendor };
    }
    const apiArch = processArch() === "arm64" ? "aarch64" : processArch() === "x64" ? "x64" : processArch();
    const apiOs = processPlatform() === "win32" ? "windows" : processPlatform() === "darwin" ? "mac" : "linux";
    const api = `https://api.adoptium.net/v3/assets/latest/${this.targetMajor}/hotspot?architecture=${apiArch}&image_type=jre&os=${apiOs}&vendor=eclipse`;
    let assets: AdoptiumAsset[];
    try {
      assets = await fetchJson<AdoptiumAsset[]>(api, {
        fetchImpl: this.options.fetchImpl,
        signal,
      });
    } catch (error) {
      throw new AppError("JAVA_DOWNLOAD_FAILED", `查询 Java ${this.targetMajor} 运行时失败：${messageOf(error)}`);
    }
    const pkg = assets[0]?.binary.package;
    if (!pkg) throw new AppError("JAVA_DOWNLOAD_FAILED", `Adoptium 没有返回适用于本机的 Java ${this.targetMajor} JRE`);
    const tmpDir = join(this.options.dataDir, "tmp", `java-${Date.now()}`);
    const archive = join(tmpDir, pkg.name || "java.zip");
    await ensureDir(tmpDir);
    try {
      const packageName = pkg.name || decodeURIComponent(new URL(pkg.link).pathname.split("/").pop() || "java.zip");
      const mirror = `https://mirrors.tuna.tsinghua.edu.cn/Adoptium/${this.targetMajor}/jre/${apiArch}/${apiOs}/${packageName}`;
      await downloadVerified(
        pkg.link,
        archive,
        { algorithm: "sha256", value: pkg.checksum },
        {
          fetchImpl: this.options.fetchImpl,
          signal,
          onProgress: onProgress ?? this.options.onProgress,
          mirrors: [mirror],
          preferMirrors: true,
        },
      );
      const extractDir = join(tmpDir, "extract");
      await mkdir(extractDir, { recursive: true });
      await extractZip(archive, { dir: extractDir });
      const root = await findRuntimeRoot(extractDir);
      const executable = this.executable(root);
      if (!(await pathExists(executable))) throw new Error("运行时压缩包中没有 bin/java 可执行文件");
      const probe = await this.probe(executable);
      if (probe?.major !== this.targetMajor) throw new Error(`运行时版本不符：需要 Java ${this.targetMajor}`);
      await rm(dir, { recursive: true, force: true });
      await ensureDir(dirname(dir));
      try {
        await rename(root, dir);
      } catch {
        // 跨盘或残留目标时退回复制到暂存目录；这里仍通过重命名保证激活是最后一步。
        const copyRoot = `${dir}.staging-${Date.now()}`;
        await mkdir(copyRoot, { recursive: true });
        await extractZip(archive, { dir: copyRoot });
        const copiedRoot = await findRuntimeRoot(copyRoot);
        await rm(dir, { recursive: true, force: true });
        await rename(copiedRoot, dir);
        await rm(copyRoot, { recursive: true, force: true }).catch(() => undefined);
      }
      const finalJava = this.executable(dir);
      await chmod(finalJava, 0o755).catch(() => undefined);
      const verified = await this.probe(finalJava);
      if (verified?.major !== this.targetMajor) throw new Error("激活后的 Java 无法运行");
      return { path: finalJava, major: verified.major, source: "managed", vendor: verified.vendor };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("JAVA_DOWNLOAD_FAILED", `准备 Java ${this.targetMajor} 失败：${messageOf(error)}`);
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function findRuntimeRoot(dir: string): Promise<string> {
  if (await pathExists(join(dir, "bin", javaExecutableName()))) return dir;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = join(dir, entry.name);
    if (await pathExists(join(child, "bin", javaExecutableName()))) return child;
  }
  // Mac JRE 布局：Contents/Home/bin/java
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const nested = await findRuntimeRoot(join(dir, entry.name)).catch(() => "");
    if (nested) return nested;
  }
  return dir;
}

export function detectJavaMajorFromExecutableName(path: string): number | null {
  const match = basename(path).match(/(?:jre|jdk)[-_]?(\d+)/i);
  return match ? Number(match[1]) : null;
}
