import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClientVersionInfo } from "@mcops/contracts";
import { fetchJson, type DownloadOptions } from "@mcops/providers";
import type { Library, ResolvedVersion, VersionJson } from "./types";

const MANIFEST = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
export const BMCL_MIRROR = "https://bmclapi2.bangbang93.com";

interface Manifest {
  versions: Array<{ id: string; type: ClientVersionInfo["type"]; url: string; releaseTime: string }>;
}

let cachedManifest: Manifest | undefined;

export function mirrorUrl(url: string): string {
  try {
    return `${BMCL_MIRROR}${new URL(url).pathname}`;
  } catch {
    return url;
  }
}

export async function getManifest(options: DownloadOptions = {}, force = false): Promise<Manifest> {
  if (cachedManifest && !force) return cachedManifest;
  try {
    cachedManifest = await fetchJson<Manifest>(MANIFEST, options);
  } catch (officialError) {
    let last = officialError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        cachedManifest = await fetchJson<Manifest>(`${BMCL_MIRROR}/mc/game/version_manifest_v2.json`, options);
        break;
      } catch (error) {
        last = error;
      }
    }
    if (!cachedManifest) throw last;
  }
  return cachedManifest;
}

export async function listClientVersions(includeSnapshots = false, options: DownloadOptions = {}): Promise<ClientVersionInfo[]> {
  const manifest = await getManifest(options);
  return manifest.versions
    .filter((v) => v.type === "release" || includeSnapshots)
    .map((v) => ({ id: v.id, type: v.type, releaseTime: v.releaseTime }));
}

export async function fetchVersionJson(url: string, options: DownloadOptions = {}): Promise<VersionJson> {
  try {
    return await fetchJson<VersionJson>(url, options);
  } catch (officialError) {
    let last = officialError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await fetchJson<VersionJson>(mirrorUrl(url), options);
      } catch (error) {
        last = error;
      }
    }
    throw last;
  }
}

export async function fetchMojangVersion(version: string, options: DownloadOptions = {}): Promise<VersionJson> {
  const manifest = await getManifest(options);
  const entry = manifest.versions.find((item) => item.id === version);
  if (!entry) throw new Error(`Mojang 目录中没有版本 ${version}`);
  return fetchVersionJson(entry.url, options);
}

export async function readInstalledVersionJson(rootDir: string, versionId: string): Promise<VersionJson> {
  const invalidChars = /[<>:"/\\|?*\u0000-\u001f]/;
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
  if (
    typeof versionId !== "string" ||
    versionId.length < 1 ||
    versionId.length > 120 ||
    !versionId.trim() ||
    versionId === "." ||
    versionId === ".." ||
    invalidChars.test(versionId) ||
    /[ .]$/.test(versionId) ||
    reserved.test(versionId)
  ) throw new Error("版本目录名不安全");
  const path = join(rootDir, "versions", versionId, `${versionId}.json`);
  try {
    return JSON.parse(await readFile(path, "utf8")) as VersionJson;
  } catch {
    throw new Error(`找不到或无法解析版本 JSON：${path}`);
  }
}

function libraryKey(library: Library): string {
  // Keep the version in the key. Legacy manifests (1.12.2) carry both a
  // Windows/Linux LWJGL 2.9.4 artifact and an OSX-only 2.9.2 artifact; keying
  // only by group:artifact let the later OSX-only entry hide the real library.
  return `${library.name}|${library.natives ? "natives" : "artifact"}`;
}

export async function resolveVersionChain(rootDir: string, versionId: string): Promise<ResolvedVersion> {
  const chain: VersionJson[] = [];
  const seen = new Set<string>();
  let current = versionId;
  for (let depth = 0; depth < 16; depth++) {
    if (seen.has(current)) throw new Error("版本继承链存在循环");
    seen.add(current);
    const json = await readInstalledVersionJson(rootDir, current);
    chain.unshift(json);
    if (!json.inheritsFrom) break;
    current = json.inheritsFrom;
  }
  if (!chain.length) throw new Error("版本继承链为空");
  const mergedLibraries = new Map<string, Library>();
  for (const json of chain) {
    for (const library of json.libraries ?? []) mergedLibraries.set(libraryKey(library), library);
  }
  const child = chain[chain.length - 1]!;
  let assetIndex = child.assetIndex;
  let assetIndexId = child.assets ?? "";
  let javaMajor = child.javaVersion?.majorVersion;
  let mainClass = child.mainClass;
  let clientJarVersionId = versionId;
  for (const json of chain) {
    if (json.assetIndex) {
      assetIndex = json.assetIndex;
      assetIndexId = json.assetIndex.id;
    } else if (json.assets) assetIndexId = json.assets;
    if (json.javaVersion?.majorVersion) javaMajor = json.javaVersion.majorVersion;
    if (json.mainClass) mainClass = json.mainClass;
  }
  for (const json of [...chain].reverse()) {
    if (json.downloads?.client) {
      clientJarVersionId = json.id;
      break;
    }
    if (json.jar) {
      clientJarVersionId = json.jar;
      break;
    }
  }
  if (!mainClass) throw new Error("版本 JSON 缺少 mainClass");
  if (!assetIndexId) throw new Error("版本 JSON 缺少资源索引");
  return {
    id: versionId,
    json: child,
    chain,
    libraries: [...mergedLibraries.values()],
    assetIndexId,
    ...(assetIndex ? { assetIndex } : {}),
    mainClass,
    clientJarVersionId,
    javaMajor: javaMajor ?? 8,
  };
}

export function guessLoader(versionId: string, json: VersionJson): { loader: string; loaderVersion?: string; mcVersion: string } {
  const inherited = json.inheritsFrom ?? "";
  const text = `${versionId} ${inherited} ${json.mainClass ?? ""}`.toLowerCase();
  let loader = "vanilla";
  let loaderVersion: string | undefined;
  if (text.includes("fabric")) {
    loader = "fabric";
    const match = versionId.match(/fabric-loader-([0-9.]+)-(.+)$/i);
    if (match) loaderVersion = match[1];
  } else if (text.includes("quilt")) {
    loader = "quilt";
    const match = versionId.match(/quilt-loader-([0-9.]+)-(.+)$/i);
    if (match) loaderVersion = match[1];
  } else if (text.includes("neoforge")) {
    loader = "neoforge";
    loaderVersion = versionId.split("-").pop();
  } else if (text.includes("forge")) {
    loader = "forge";
    loaderVersion = versionId.split("-").pop();
  }
  const mcVersion = inherited || (versionId.match(/1\.\d+(?:\.\d+)?/) ?? [versionId])[0];
  return { loader, ...(loaderVersion ? { loaderVersion } : {}), mcVersion };
}
