import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, parse, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

/** 写同目录临时文件，fsync 后替换；Windows 上目标已存在时保留一个 .bak。 */
export async function writeFileAtomic(path: string, data: string | Buffer, keepBackup = true): Promise<void> {
  await ensureDir(dirname(path));
  const tmp = `${path}.${process.pid}.${randomBytes(5).toString("hex")}.tmp`;
  const handle = await open(tmp, "w");
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    if (keepBackup) {
      let exists = false;
      try {
        exists = (await stat(path)).isFile();
      } catch {
        exists = false;
      }
      if (exists) {
        const backup = `${path}.bak`;
        await rm(backup, { force: true });
        await copyFile(path, backup);
      }
    }
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readJsonFile<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return fallback;
    throw error;
  }
}

export function sha256Text(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** target 必须等于 base 或位于 base 内；用路径段判断，不用字符串前缀。 */
export function isInside(base: string, target: string): boolean {
  const rel = relative(resolve(base), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function assertInside(base: string, target: string, label = "路径"): void {
  if (!isInside(base, target)) throw new Error(`${label}超出允许目录`);
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export function safeFileStem(input: string, fallback = "backup"): string {
  const cleaned = input
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

export function normalizedPath(path: string): string {
  return resolve(path).replace(/[\\/]+$/, "").toLowerCase();
}

export function isFilesystemOrUserRoot(path: string, homeDir: string, dataDir: string): boolean {
  const p = normalizedPath(path);
  const parsed = resolve(path);
  return (
    p === normalizedPath(homeDir) ||
    p === normalizedPath(dataDir) ||
    p === parse(parsed).root.toLowerCase() ||
    p === resolve(path, sep).toLowerCase() ||
    /^[a-z]:\\?$/.test(p) ||
    p === sep
  );
}
