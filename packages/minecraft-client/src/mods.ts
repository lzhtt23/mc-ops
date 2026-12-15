import { copyFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ModEntry } from "@mcops/contracts";
import { sha1File } from "./util";

function safeModName(fileName: string): string {
  if (!/^[^\\/]+\.jar(?:\.disabled)?$/i.test(fileName) || fileName === "." || fileName === "..") {
    throw new Error("模组文件名不安全");
  }
  return fileName;
}

export async function listMods(gameDir: string): Promise<ModEntry[]> {
  const dir = join(gameDir, "mods");
  await mkdir(dir, { recursive: true });
  const result: ModEntry[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.jar(?:\.disabled)?$/i.test(entry.name)) continue;
    const path = join(dir, entry.name);
    const info = await stat(path);
    result.push({
      fileName: entry.name,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
      enabled: !entry.name.toLowerCase().endsWith(".disabled"),
      sha1: await sha1File(path),
    });
  }
  return result.sort((a, b) => a.fileName.localeCompare(b.fileName));
}

export async function setModEnabled(gameDir: string, fileName: string, enabled: boolean): Promise<ModEntry[]> {
  safeModName(fileName);
  const dir = join(gameDir, "mods");
  const from = join(dir, fileName);
  const targetName = enabled
    ? fileName.replace(/\.disabled$/i, "")
    : /\.disabled$/i.test(fileName) ? fileName : `${fileName}.disabled`;
  if (targetName !== fileName) {
    const target = join(dir, targetName);
    await rm(target, { force: true });
    await rename(from, target);
  }
  return listMods(gameDir);
}

export async function importMod(gameDir: string, sourcePath: string): Promise<ModEntry[]> {
  const fileName = basename(sourcePath);
  safeModName(/\.jar$/i.test(fileName) ? fileName : `${fileName}.jar`);
  const info = await stat(sourcePath);
  if (!info.isFile()) throw new Error("模组来源不是文件");
  const dir = join(gameDir, "mods");
  await mkdir(dir, { recursive: true });
  await copyFile(sourcePath, join(dir, /\.jar$/i.test(fileName) ? fileName : `${fileName}.jar`));
  return listMods(gameDir);
}

export async function removeMod(gameDir: string, fileName: string): Promise<ModEntry[]> {
  safeModName(fileName);
  const source = join(gameDir, "mods", fileName);
  const trash = join(gameDir, "trash", "mods", new Date().toISOString().replace(/[:.]/g, "-"));
  await mkdir(trash, { recursive: true });
  await rename(source, join(trash, fileName));
  return listMods(gameDir);
}
