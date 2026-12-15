import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ImportCandidate } from "@mcops/contracts";
import { guessLoader, readInstalledVersionJson, resolveVersionChain } from "./mojang";
import { libraryArtifactPath, selectedLibraries } from "./launch";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function scanMinecraftRoot(rootDir: string): Promise<ImportCandidate[]> {
  const versionsDir = join(rootDir, "versions");
  const result: ImportCandidate[] = [];
  let entries;
  try {
    entries = await readdir(versionsDir, { withFileTypes: true });
  } catch {
    throw new Error(`目录中没有 versions 文件夹：${rootDir}`);
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const versionJson = join(versionsDir, entry.name, `${entry.name}.json`);
    if (!(await exists(versionJson))) continue;
    try {
      const json = await readInstalledVersionJson(rootDir, entry.name);
      const guess = guessLoader(entry.name, json);
      let missingLibraries = 0;
      let hasClientJar = false;
      let missingAssets = false;
      let launchable = false;
      try {
        const resolved = await resolveVersionChain(rootDir, entry.name);
        for (const library of selectedLibraries(resolved)) {
          if (library.natives) continue;
          const path = libraryArtifactPath(library);
          if (path && !(await exists(join(rootDir, "libraries", path)))) missingLibraries++;
        }
        hasClientJar = await exists(join(rootDir, "versions", resolved.clientJarVersionId, `${resolved.clientJarVersionId}.jar`));
        missingAssets = !(await exists(join(rootDir, "assets", "indexes", `${resolved.assetIndexId}.json`)));
        launchable = hasClientJar && missingLibraries === 0;
      } catch {
        hasClientJar = await exists(join(versionsDir, entry.name, `${entry.name}.jar`));
      }
      result.push({
        versionId: entry.name,
        mcVersion: guess.mcVersion,
        loader: guess.loader,
        ...(guess.loaderVersion ? { loaderVersion: guess.loaderVersion } : {}),
        versionJson,
        hasClientJar,
        missingLibraries,
        missingAssets,
        launchable,
      });
    } catch {
      // 损坏的版本 JSON 不作为可导入候选项
    }
  }
  return result.sort((a, b) => b.mcVersion.localeCompare(a.mcVersion, undefined, { numeric: true }));
}
