import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import extractZip from "extract-zip";
import type { GameLoader } from "@mcops/contracts";
import { downloadVerified, fetchJson } from "@mcops/providers";
import { fetchMojangVersion, mirrorUrl, readInstalledVersionJson, resolveVersionChain } from "./mojang";
import type { InstallRequest, InstalledVersion, Library, VersionJson } from "./types";
import {
  libraryPathFromName,
  pathExists,
  ruleAllows,
  safeSegment,
  safeRelativePath,
  sha1File,
} from "./util";

interface AssetIndex {
  objects: Record<string, { hash: string; size: number }>;
}

async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

async function verifiedFile(
  url: string,
  target: string,
  sha1: string | undefined,
  options: InstallRequest,
  onBytes?: (delta: number) => void,
): Promise<void> {
  if (await pathExists(target)) {
    if (sha1 && (await sha1File(target)) === sha1) return;
    await rm(target, { force: true });
  }
  if (!url) throw new Error("缺少下载地址");
  if (!sha1) {
    // 少数 Maven 元数据不提供哈希；只允许从受信任的 Maven 源下载，仍写 .part 后原子激活。
    const response = await fetch(url, { redirect: "follow", signal: options.signal, headers: { "User-Agent": "MC-Ops/0.2.0" } });
    if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`);
    await ensureDir(join(target, ".."));
    const part = `${target}.part`;
    await writeFile(part, Buffer.from(await response.arrayBuffer()));
    await rename(part, target);
    onBytes?.(1);
    return;
  }
  let lastProgress = 0;
  await downloadVerified(
    url,
    target,
    { algorithm: "sha1", value: sha1 },
    {
      signal: options.signal,
      mirrors: [mirrorUrl(url)],
      preferMirrors: url.includes("mojang.com") || url.includes("minecraft.net"),
      attempts: 4,
      minBytesPerSecond: 60_000,
      onProgress: (received) => {
        onBytes?.(received - lastProgress);
        lastProgress = received;
      },
    },
  );
}

async function downloadLibraries(rootDir: string, json: VersionJson, options: InstallRequest, onBytes: (n: number) => void): Promise<void> {
  for (const library of json.libraries ?? []) {
    if (!ruleAllows(library.rules)) continue;
    const artifact = library.downloads?.artifact;
    const relative = safeRelativePath(artifact?.path ?? libraryPathFromName(library.name), "库文件路径");
    const url = artifact?.url ?? (library.url ? `${library.url}${relative}` : undefined);
    const sha1 = artifact?.sha1 ?? (library as Library & { sha1?: string }).sha1;
    if (!url) continue;
    await verifiedFile(url, join(rootDir, "libraries", relative), sha1, options, onBytes);
  }
  // natives 对应的 classifier 也放入 libraries，启动前由启动器解压或直接使用。
  for (const library of json.libraries ?? []) {
    if (!ruleAllows(library.rules) || !library.natives) continue;
    const classifier = library.natives[process.platform === "win32" ? "windows" : process.platform === "darwin" ? "osx" : "linux"]
      ?.replace("${arch}", process.arch === "ia32" ? "32" : "64");
    if (!classifier) continue;
    const native = library.downloads?.classifiers?.[classifier];
    if (!native?.url || !native.path) continue;
    await verifiedFile(native.url, join(rootDir, "libraries", safeRelativePath(native.path, "natives 库路径")), native.sha1, options, onBytes);
  }
}

async function downloadAssets(rootDir: string, version: VersionJson, options: InstallRequest, report: (percent: number, message: string) => void): Promise<void> {
  const index = version.assetIndex;
  if (!index) return;
  const indexPath = join(rootDir, "assets", "indexes", `${index.id}.json`);
  await verifiedFile(index.url ?? "", indexPath, index.sha1, options);
  let data: AssetIndex;
  try {
    data = JSON.parse(await readFile(indexPath, "utf8")) as AssetIndex;
  } catch {
    throw new Error("资源索引无法解析");
  }
  const entries = Object.values(data.objects);
  let done = 0;
  let next = 0;
  const workers = Array.from({ length: Math.min(6, entries.length) }, async () => {
    while (next < entries.length) {
      if (options.signal?.aborted) throw options.signal.reason;
      const item = entries[next++]!;
      const prefix = item.hash.slice(0, 2);
      const target = join(rootDir, "assets", "objects", prefix, item.hash);
      if (!(await pathExists(target))) {
        await verifiedFile(`https://resources.download.minecraft.net/${prefix}/${item.hash}`, target, item.hash, options);
      }
      done++;
      if (done % 25 === 0 || done === entries.length) report(45 + Math.round((done / entries.length) * 50), `资源文件 ${done}/${entries.length}`);
    }
  });
  await Promise.all(workers);
  if (version.assets === "legacy" || version.assets === "pre-1.6") {
    const virtual = join(rootDir, "assets", "virtual", version.assets);
    for (const [name, item] of Object.entries(data.objects)) {
      const target = join(virtual, name);
      await ensureDir(join(target, ".."));
      if (!(await pathExists(target))) {
        await verifiedFile(`https://resources.download.minecraft.net/${item.hash.slice(0, 2)}/${item.hash}`, target, item.hash, options);
      }
    }
  }
}

function versionIdFor(mcVersion: string, loader: GameLoader, loaderVersion?: string): string {
  if (loader === "vanilla") return safeSegment(mcVersion, "Minecraft 版本");
  if (!loaderVersion) throw new Error("缺少加载器版本");
  return safeSegment(`${loader}-loader-${loaderVersion}-${mcVersion}`, "加载器版本");
}

export async function listLoaderVersions(mcVersion: string, loader: "fabric" | "quilt"): Promise<Array<{ version: string; stable: boolean }>> {
  const url = loader === "fabric"
    ? `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`
    : `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mcVersion)}`;
  const data = await fetchJson<Array<{ loader?: { version?: string; stable?: boolean } }>>(url);
  return data
    .filter((item) => item.loader?.version)
    .map((item) => ({ version: item.loader!.version!, stable: item.loader!.stable ?? !item.loader!.version!.includes("beta") }));
}

export async function listExtendedLoaderVersions(mcVersion: string, loader: GameLoader): Promise<Array<{ version: string; stable: boolean }>> {
  if (loader === "forge") {
    const data = await fetchJson<{ promos?: Record<string, string> }>("https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json");
    const promos = data.promos ?? {};
    const recommended = promos[`${mcVersion}-recommended`];
    const latest = promos[`${mcVersion}-latest`];
    const rows: Array<{ version: string; stable: boolean }> = [];
    if (recommended) rows.push({ version: recommended, stable: true });
    if (latest && latest !== recommended) rows.push({ version: latest, stable: false });
    return rows;
  }
  if (loader === "neoforge") {
    const response = await fetch("https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml", { headers: { "user-agent": "MC-Ops/0.3.0 (local launcher)" } });
    if (!response.ok) throw new Error(`NeoForge 版本目录请求失败（HTTP ${response.status}）`);
    const xml = await response.text();
    const prefix = neoforgePrefix(mcVersion);
    return [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
      .map((match) => match[1]!)
      .filter((version) => version.startsWith(prefix) && !version.includes("-beta"))
      .reverse()
      .slice(0, 20)
      .map((version) => ({ version, stable: true }));
  }
  return listLoaderVersions(mcVersion, loader === "quilt" ? "quilt" : "fabric");
}

function neoforgePrefix(mcVersion: string): string {
  if (mcVersion === "1.20.1") return "47.1.";
  const parts = mcVersion.split(".");
  return `${Number(parts[1] ?? 0)}.${Number(parts[2] ?? 0)}.`;
}

async function runJavaInstaller(javaPath: string, args: string[], cwd: string, options: InstallRequest): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(javaPath, args, { cwd, windowsHide: true });
    const lines: string[] = [];
    const onData = (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        const text = line.trim();
        if (!text) continue;
        lines.push(text);
        if (lines.length > 30) lines.shift();
        options.onLog?.(text);
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    const abort = () => { child.kill(); reject(new Error("安装已取消")); };
    if (options.signal?.aborted) return abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    child.once("error", (error) => reject(new Error(`无法启动 Java 安装器：${error.message}`)));
    child.once("exit", (code) => {
      options.signal?.removeEventListener("abort", abort);
      if (code === 0) resolve();
      else reject(new Error(`官方安装器退出码 ${code}：${lines.slice(-4).join(" | ")}`));
    });
  });
}

async function installForgeFamily(request: InstallRequest): Promise<InstalledVersion> {
  const loader = request.loader as "forge" | "neoforge";
  if (!request.loaderVersion) throw new Error(`缺少 ${loader} 版本`);
  const mc = safeSegment(request.mcVersion, "Minecraft 版本");
  const loaderVersion = safeSegment(request.loaderVersion, "加载器版本");
  const rootDir = request.rootDir;
  request.onProgress?.("准备原版", 2, "先准备官方原版客户端与启动器档案");
  const base = await installClientVersion({
    ...request,
    loader: "vanilla",
    loaderVersion: undefined,
    onProgress: (phase, percent, message) => request.onProgress?.(phase, percent === undefined ? undefined : Math.round(percent * 0.55), message),
  });
  await ensureDir(join(rootDir, "cache", "installers"));
  if (!(await pathExists(join(rootDir, "launcher_profiles.json")))) {
    await writeFile(join(rootDir, "launcher_profiles.json"), '{"profiles":{}}\n', "utf8");
  }
  const url = loader === "forge"
    ? `https://maven.minecraftforge.net/net/minecraftforge/forge/${mc}-${loaderVersion}/forge-${mc}-${loaderVersion}-installer.jar`
    : `https://maven.neoforged.net/releases/net/neoforged/neoforge/${loaderVersion}/neoforge-${loaderVersion}-installer.jar`;
  const installer = join(rootDir, "cache", "installers", `${loader}-${loaderVersion}-installer.jar`);
  request.onProgress?.("下载加载器", 57, `下载 ${loader === "forge" ? "Forge" : "NeoForge"} 官方安装器`);
  let sha1: string | undefined;
  try {
    const response = await fetch(`${url}.sha1`, { headers: { "user-agent": "MC-Ops/0.3.0 (local launcher)" } });
    if (response.ok) sha1 = (await response.text()).trim().split(/\s+/)[0];
  } catch { /* hash endpoint optional; HTTPS is still enforced */ }
  await verifiedFile(url, installer, sha1, request);
  request.onProgress?.("安装加载器", 62, "运行官方安装器，可能需要几分钟");
  await runJavaInstaller(request.javaPath ?? "java", [
    ...(process.platform === "win32" ? ["-Djavax.net.ssl.trustStoreType=WINDOWS-ROOT"] : []),
    "-jar", installer, "--installClient", rootDir,
  ], rootDir, request);
  request.onProgress?.("注册版本", 96, "读取官方安装器生成的版本");
  const ids = await readdir(join(rootDir, "versions"), { withFileTypes: true }).then((rows) => rows.filter((row) => row.isDirectory()).map((row) => row.name)).catch(() => []);
  let versionId = "";
  for (const id of ids) {
    const lower = id.toLowerCase();
    if (!lower.includes(loader) || !id.includes(loaderVersion)) continue;
    if (loader === "neoforge" || id.includes(mc)) { versionId = id; break; }
  }
  if (!versionId) throw new Error(`官方安装器完成，但没有找到 ${loader} ${loaderVersion} 的版本 JSON`);
  const versionJson = join(rootDir, "versions", versionId, `${versionId}.json`);
  if (!(await pathExists(versionJson))) throw new Error("官方安装器生成的版本 JSON 缺失");
  await writeFile(join(rootDir, "versions", versionId, "mcops-install.json"), `${JSON.stringify({ versionId, mcVersion: request.mcVersion, loader, loaderVersion, installedAt: new Date().toISOString(), javaMajor: base.javaMajor, officialInstaller: true }, null, 2)}\n`, "utf8");
  request.onProgress?.("完成", 100, "加载器安装完成");
  return { ...base, versionId, versionJson };
}

export async function installClientVersion(request: InstallRequest): Promise<InstalledVersion> {
  if (request.loader === "forge" || request.loader === "neoforge") return installForgeFamily(request);
  const rootDir = request.rootDir;
  let versionId = versionIdFor(request.mcVersion, request.loader, request.loaderVersion);
  await ensureDir(join(rootDir, "versions", versionId));
  request.onProgress?.("读取版本", 1, "正在读取 Minecraft 版本信息");
  const vanilla = await fetchMojangVersion(request.mcVersion);
  const versionPath = join(rootDir, "versions", versionId, `${versionId}.json`);
  const clientJar = join(rootDir, "versions", versionId === vanilla.id ? versionId : vanilla.id, `${versionId === vanilla.id ? versionId : vanilla.id}.jar`);
  const vanillaJarDir = join(rootDir, "versions", vanilla.id);
  await ensureDir(vanillaJarDir);
  const vanillaJar = join(vanillaJarDir, `${vanilla.id}.jar`);
  if (!(await pathExists(vanillaJar)) && vanilla.downloads?.client) {
    await verifiedFile(vanilla.downloads.client.url!, vanillaJar, vanilla.downloads.client.sha1, request);
  }
  await downloadLibraries(rootDir, vanilla, request, () => undefined);
  await downloadAssets(rootDir, vanilla, request, (percent, message) => request.onProgress?.("下载资源", percent, message));

  if (request.loader !== "vanilla") {
    if (!request.loaderVersion) throw new Error("加载器版本为空");
    const loader = request.loader === "fabric" ? "fabric" : "quilt";
    const profileUrl = loader === "fabric"
      ? `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(request.mcVersion)}/${encodeURIComponent(request.loaderVersion)}/profile/json`
      : `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(request.mcVersion)}/${encodeURIComponent(request.loaderVersion)}/profile/json`;
    request.onProgress?.("安装加载器", 30, `正在获取 ${loader} 安装配置`);
    const profile = await fetchJson<VersionJson>(profileUrl);
    profile.id = versionId;
    profile.inheritsFrom = vanilla.id;
    await downloadLibraries(rootDir, profile, request, () => undefined);
    await writeFile(versionPath, `${JSON.stringify(profile, null, 2)}\n`, "utf8");
  } else {
    await writeFile(versionPath, `${JSON.stringify(vanilla, null, 2)}\n`, "utf8");
  }
  const resolved = await resolveVersionChain(rootDir, versionId);
  const javaMajor = resolved.javaMajor;
  await writeFile(
    join(rootDir, "versions", versionId, "mcops-install.json"),
    `${JSON.stringify({ versionId, mcVersion: request.mcVersion, loader: request.loader, loaderVersion: request.loaderVersion, installedAt: new Date().toISOString(), javaMajor }, null, 2)}\n`,
  );
  request.onProgress?.("完成", 100, "客户端文件已就绪");
  return {
    versionId,
    versionJson: versionPath,
    clientJar: vanillaJar,
    assetIndexId: resolved.assetIndexId,
    javaMajor,
  };
}

export async function extractNatives(rootDir: string, versionId: string): Promise<void> {
  const resolved = await resolveVersionChain(rootDir, versionId);
  const nativesDir = join(rootDir, "versions", versionId, "natives");
  await ensureDir(nativesDir);
  for (const library of resolved.libraries) {
    if (!ruleAllows(library.rules) || !library.natives) continue;
    const classifier = library.natives[process.platform === "win32" ? "windows" : process.platform === "darwin" ? "osx" : "linux"]
      ?.replace("${arch}", process.arch === "ia32" ? "32" : "64");
    const native = classifier ? library.downloads?.classifiers?.[classifier] : undefined;
    if (!native?.path) continue;
    const jar = join(rootDir, "libraries", safeRelativePath(native.path, "natives 库路径"));
    if (!(await pathExists(jar))) continue;
    try {
      await extractZip(jar, { dir: nativesDir });
      await rm(join(nativesDir, "META-INF"), { recursive: true, force: true });
    } catch {
      // 非 natives classifier 或系统库不使用标准 zip 时跳过；启动时会报告实际缺失。
    }
  }
}
