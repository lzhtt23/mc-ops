import { createHash } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import type { ContentFile, ContentKind, ContentProject, ContentVersionOption } from "@mcops/contracts";

const API = "https://api.modrinth.com/v2";
const USER_AGENT = "MC-Ops/0.3.0 (local Minecraft launcher)";

interface ModrinthSearch {
  hits: Array<{
    project_id: string;
    slug: string;
    title: string;
    description: string;
    icon_url: string | null;
    author: string;
    downloads: number;
    follows: number;
    categories: string[];
    project_type: ContentKind;
  }>;
}

interface ModrinthVersion extends ContentVersionOption {
  projectId: string;
  url: string;
  sha512: string;
}

async function getJson<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { "user-agent": USER_AGENT, accept: "application/json" } });
  } catch (error) {
    throw new Error(`无法连接 Modrinth：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new Error(`Modrinth 请求失败（HTTP ${response.status}）`);
  return await response.json() as T;
}

export async function searchModrinth(options: { query: string; kind: ContentKind; mcVersion: string; loader?: string; limit?: number; offset?: number }): Promise<ContentProject[]> {
  const facets: unknown[][] = [[`project_type:${options.kind}`]];
  if (options.mcVersion) facets.push([`versions:${options.mcVersion}`]);
  if (options.kind === "mod" && options.loader) facets.push([`categories:${options.loader}`]);
  const params = new URLSearchParams({
    query: options.query.trim(),
    limit: String(Math.min(30, Math.max(1, options.limit ?? 12))),
    offset: String(Math.max(0, options.offset ?? 0)),
    index: options.query.trim() ? "relevance" : "downloads",
    facets: JSON.stringify(facets),
  });
  const data = await getJson<ModrinthSearch>(`${API}/search?${params}`);
  return (data.hits ?? []).map((hit) => ({
    projectId: hit.project_id,
    slug: hit.slug,
    title: hit.title,
    description: hit.description,
    iconUrl: hit.icon_url,
    author: hit.author,
    downloads: hit.downloads,
    follows: hit.follows,
    categories: hit.categories,
    projectType: hit.project_type,
  }));
}

export async function listModrinthVersions(projectId: string, options: { mcVersion: string; loader?: string; kind: ContentKind }): Promise<ContentVersionOption[]> {
  if (!/^[A-Za-z0-9_-]{2,80}$/.test(projectId)) throw new Error("无效的 Modrinth 项目 ID");
  const params: string[] = [];
  if (options.mcVersion) params.push(`game_versions=${encodeURIComponent(JSON.stringify([options.mcVersion]))}`);
  if (options.kind === "mod" && options.loader) params.push(`loaders=${encodeURIComponent(JSON.stringify([options.loader]))}`);
  const raw = await getJson<Array<{
    id: string; project_id: string; name: string; version_number: string; version_type: string;
    date_published: string; downloads: number; game_versions: string[]; loaders: string[];
    dependencies: Array<{ project_id?: string; version_id?: string; dependency_type: string }>;
    files: Array<{ filename: string; size: number; url: string; primary: boolean; hashes: { sha512?: string } }>;
  }>>(`${API}/project/${projectId}/version?${params.join("&")}`);
  return raw.map((version) => {
    const file = version.files.find((item) => item.primary) ?? version.files[0];
    if (!file?.hashes.sha512) throw new Error(`Modrinth 版本 ${version.version_number} 缺少主文件或 SHA-512`);
    return {
      id: version.id,
      name: version.name,
      versionNumber: version.version_number,
      versionType: version.version_type,
      datePublished: version.date_published,
      downloads: version.downloads,
      fileName: file.filename,
      fileSize: file.size,
      gameVersions: version.game_versions,
      loaders: version.loaders,
      dependencies: (version.dependencies ?? []).map((d) => ({ projectId: d.project_id, versionId: d.version_id, type: d.dependency_type })),
      projectId: version.project_id,
      url: file.url,
      sha512: file.hashes.sha512,
    } satisfies ModrinthVersion;
  });
}

function mapModrinthVersion(version: {
  id: string; project_id: string; name: string; version_number: string; version_type: string;
  date_published: string; downloads: number; game_versions: string[]; loaders: string[];
  dependencies: Array<{ project_id?: string; version_id?: string; dependency_type: string }>;
  files: Array<{ filename: string; size: number; url: string; primary: boolean; hashes: { sha512?: string } }>;
}): ModrinthVersion {
  const file = version.files.find((item) => item.primary) ?? version.files[0];
  if (!file?.hashes.sha512) throw new Error(`Modrinth 版本 ${version.version_number} 缺少主文件或 SHA-512`);
  return {
    id: version.id, name: version.name, versionNumber: version.version_number, versionType: version.version_type,
    datePublished: version.date_published, downloads: version.downloads, fileName: file.filename, fileSize: file.size,
    gameVersions: version.game_versions, loaders: version.loaders,
    dependencies: (version.dependencies ?? []).map((d) => ({ projectId: d.project_id, versionId: d.version_id, type: d.dependency_type })),
    projectId: version.project_id, url: file.url, sha512: file.hashes.sha512,
  };
}

async function getModrinthVersionById(versionId: string): Promise<ModrinthVersion> {
  if (!/^[A-Za-z0-9_-]{2,80}$/.test(versionId)) throw new Error("无效的 Modrinth 版本 ID");
  return mapModrinthVersion(await getJson(`${API}/version/${versionId}`));
}

function contentDir(gameDir: string, kind: ContentKind): string {
  return join(gameDir, kind === "mod" ? "mods" : kind === "resourcepack" ? "resourcepacks" : "shaderpacks");
}

export async function installModrinthContent(gameDir: string, kind: ContentKind, projectId: string, versionId: string | undefined, mcVersion: string, loader?: string): Promise<ContentFile[]> {
  const versions = await listModrinthVersions(projectId, { mcVersion, loader, kind }) as ModrinthVersion[];
  const version = versionId ? versions.find((item) => item.id === versionId) : versions[0];
  if (!version) throw new Error("没有找到与当前实例版本、加载器匹配的文件");
  return installSelectedVersion(gameDir, kind, projectId, version);
}

async function installSelectedVersion(gameDir: string, kind: ContentKind, projectId: string, version: ModrinthVersion): Promise<ContentFile[]> {
  if (version.projectId !== projectId) throw new Error("Modrinth 版本与项目不匹配");
  if (!/^https:\/\//.test(version.url)) throw new Error("文件地址不是 HTTPS");
  const fileName = basename(version.fileName);
  if (!fileName || fileName.length > 220 || /[<>:"/\\|?*\x00-\x1f]/.test(fileName)) throw new Error("下载文件名不安全");
  const dir = contentDir(gameDir, kind);
  await mkdir(dir, { recursive: true });
  const target = resolve(dir, fileName);
  if (!target.startsWith(resolve(dir) + sep)) throw new Error("下载目标超出内容目录");
  let response: Response;
  try {
    response = await fetch(version.url, { headers: { "user-agent": USER_AGENT } });
  } catch (error) {
    throw new Error(`下载失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}）`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (version.fileSize && bytes.length !== version.fileSize) throw new Error("下载大小与 Modrinth 元数据不一致");
  const hash = createHash("sha512").update(bytes).digest("hex");
  if (hash !== version.sha512) throw new Error("SHA-512 校验失败，文件未写入");
  await rm(`${target}.bak`, { force: true }).catch(() => undefined);
  try {
    await rename(target, `${target}.bak`);
  } catch { /* new file */ }
  const temp = `${target}.download`;
  await writeFile(temp, bytes);
  await rename(temp, target);
  return listContentFiles(gameDir, kind);
}

export async function installModrinthContentWithDependencies(
  gameDir: string, kind: ContentKind, projectId: string, versionId: string | undefined, mcVersion: string, loader?: string,
  onDependency?: (projectId: string) => void,
): Promise<ContentFile[]> {
  if (kind !== "mod") return installModrinthContent(gameDir, kind, projectId, versionId, mcVersion, loader);
  const visited = new Set<string>();
  const install = async (targetProject: string, targetVersionId?: string): Promise<void> => {
    if (visited.has(targetProject)) return;
    visited.add(targetProject);
    const versions = await listModrinthVersions(targetProject, { mcVersion, loader, kind }) as ModrinthVersion[];
    const version = targetVersionId ? versions.find((item) => item.id === targetVersionId) : versions[0];
    if (!version) throw new Error(`模组 ${targetProject} 没有匹配 Minecraft ${mcVersion} / ${loader ?? "当前加载器"} 的版本`);
    for (const dependency of version.dependencies) {
      if (dependency.type !== "required") continue;
      let depProject = dependency.projectId;
      let depVersion = dependency.versionId;
      if (!depProject && depVersion) depProject = (await getModrinthVersionById(depVersion)).projectId;
      if (!depProject || visited.has(depProject)) continue;
      onDependency?.(depProject);
      await install(depProject, depVersion);
    }
    await installSelectedVersion(gameDir, kind, targetProject, version);
  };
  await install(projectId, versionId);
  return listContentFiles(gameDir, kind);
}

export async function listContentFiles(gameDir: string, kind: ContentKind): Promise<ContentFile[]> {
  const dir = contentDir(gameDir, kind);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: ContentFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.endsWith(".bak") || entry.name.endsWith(".download")) continue;
      const info = await stat(join(dir, entry.name));
      files.push({ fileName: entry.name, size: info.size, modifiedAt: info.mtime.toISOString() });
    }
    return files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  } catch {
    return [];
  }
}

export async function detectShaderSupport(gameDir: string, loader: string, versionId: string): Promise<{ supported: boolean; reason: string }> {
  let names: string[] = [];
  try {
    names = (await readdir(join(gameDir, "mods"))).filter((name) => !name.toLowerCase().endsWith(".disabled"));
  } catch { /* no mods directory */ }
  const hasIris = names.some((name) => /^iris[-_.]/i.test(name));
  const hasOculus = names.some((name) => /^occulus[-_.]/i.test(name));
  if (loader === "fabric" || loader === "quilt") {
    return hasIris ? { supported: true, reason: "检测到 Iris，支持光影包" } : { supported: false, reason: "Fabric/Quilt 光影需要先在资源中心安装 Iris 模组" };
  }
  if (loader === "forge" || loader === "neoforge") {
    return hasIris || hasOculus ? { supported: true, reason: "检测到 Iris/Oculus，支持光影包" } : { supported: false, reason: "Forge/NeoForge 光影需要 Iris 或 Oculus 模组" };
  }
  const optifine = /optifine/i.test(versionId) || names.some((name) => /optifine/i.test(name));
  return optifine ? { supported: true, reason: "检测到 OptiFine，支持 OptiFine 光影包" } : { supported: false, reason: "原版实例需要 OptiFine 或 Iris 才能加载光影；仍可下载但游戏不会启用" };
}

const CF_API = "https://api.curseforge.com/v1";
const CF_CLASS: Record<ContentKind, number> = { mod: 6, resourcepack: 12, shader: 6552 };
const CF_LOADER: Record<string, number> = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
const CFWIDGET = "https://api.cfwidget.com";
const cfWidgetCache = new Map<string, Promise<CfwidgetProject>>();

interface CfwidgetProject {
  id: number; title: string; summary?: string; thumbnail?: string; urls?: { curseforge?: string };
  downloads?: { total?: number }; categories?: string[];
  files?: Array<{ id: number; name: string; display?: string; type?: string; version?: string; filesize?: number; uploaded_at?: string; versions?: string[] }>;
}

async function cfWidget(path: string): Promise<CfwidgetProject> {
  let pending = cfWidgetCache.get(path);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(`${CFWIDGET}${path}`, { headers: { accept: "application/json", "user-agent": USER_AGENT } });
      if (!response.ok) throw new Error(`CFWidget 请求失败（HTTP ${response.status}）`);
      return await response.json() as CfwidgetProject;
    })();
    cfWidgetCache.set(path, pending);
    pending.catch(() => cfWidgetCache.delete(path));
  }
  return await pending;
}

async function searchCurseForgeKeyless(query: string, kind: ContentKind): Promise<ContentProject[]> {
  const input = query.trim();
  const fromUrl = /curseforge\.com\/minecraft\/mc-mods\/([a-z0-9-]+)/i.exec(input)?.[1];
  const slug = fromUrl ?? (/^[a-z0-9][a-z0-9-]{1,80}$/i.test(input) ? input.toLowerCase() : undefined);
  if (!slug) throw new Error("CurseForge 搜索需要 API Key；未配置密钥时可直接输入 CurseForge 项目 slug（例如 jei）或项目链接");
  const project = await cfWidget(`/minecraft/mc-mods/${encodeURIComponent(slug)}`);
  return [{
    projectId: String(project.id), slug, title: project.title, description: project.summary ?? "", iconUrl: project.thumbnail ?? null,
    author: "CurseForge", downloads: project.downloads?.total ?? 0, follows: 0, categories: project.categories ?? [], projectType: kind,
  }];
}

function cfHeaders(apiKey?: string): Record<string, string> {
  const key = apiKey?.trim() || process.env.CURSEFORGE_API_KEY?.trim();
  if (!key) throw new Error("未配置 CurseForge API Key。请设置环境变量 CURSEFORGE_API_KEY 后重启 MC-Ops");
  return { "x-api-key": key, accept: "application/json", "user-agent": USER_AGENT };
}

async function cfJson<T>(url: string, apiKey?: string): Promise<T> {
  let response: Response;
  try { response = await fetch(url, { headers: cfHeaders(apiKey) }); }
  catch (error) { throw new Error(`无法连接 CurseForge：${error instanceof Error ? error.message : String(error)}`); }
  if (!response.ok) throw new Error(`CurseForge 请求失败（HTTP ${response.status}）`);
  return await response.json() as T;
}

export async function searchCurseForge(options: { query: string; kind: ContentKind; mcVersion: string; loader?: string; limit?: number; apiKey?: string }): Promise<ContentProject[]> {
  const key = options.apiKey?.trim() || process.env.CURSEFORGE_API_KEY?.trim();
  if (!key) return await searchCurseForgeKeyless(options.query, options.kind);
  const params = new URLSearchParams({
    gameId: "432", searchFilter: options.query.trim(), classId: String(CF_CLASS[options.kind]), pageSize: String(Math.min(30, options.limit ?? 12)), index: "0", sortField: "2", sortOrder: "desc",
  });
  if (options.mcVersion) params.set("gameVersion", options.mcVersion);
  const loaderType = options.loader ? CF_LOADER[options.loader] : undefined;
  if (options.kind === "mod" && loaderType) params.set("modLoaderType", String(loaderType));
  const data = await cfJson<{ data?: Array<{ id: number; slug: string; name: string; summary: string; logo?: { thumbnailUrl?: string }; authors?: Array<{ name: string }>; downloadCount?: number; categories?: Array<{ name: string }> }> }>(`${CF_API}/mods/search?${params}`, options.apiKey);
  return (data.data ?? []).map((item) => ({
    projectId: String(item.id), slug: String(item.slug ?? item.id), title: String(item.name ?? ""), description: String(item.summary ?? ""),
    iconUrl: item.logo?.thumbnailUrl ?? null, author: item.authors?.[0]?.name ?? "CurseForge", downloads: item.downloadCount ?? 0, follows: 0,
    categories: (item.categories ?? []).map((category) => category.name), projectType: options.kind,
  }));
}

interface CurseForgeFile {
  id: number; displayName?: string; fileName: string; releaseType?: number; fileDate?: string; fileLength?: number;
  downloadUrl?: string | null; hashes?: Array<{ value: string; algo: number }>; gameVersions?: string[];
  dependencies?: Array<{ modId: number; relationType: number }>;
}

async function cfFiles(projectId: string, mcVersion: string, loader?: string, apiKey?: string, kind: ContentKind = "mod"): Promise<CurseForgeFile[]> {
  if (!/^\d+$/.test(projectId)) throw new Error("无效的 CurseForge 项目 ID");
  const key = apiKey?.trim() || process.env.CURSEFORGE_API_KEY?.trim();
  if (!key) {
    const project = await cfWidget(`/${projectId}`);
    const loaderName = loader === "neoforge" ? "neoforge" : loader?.toLowerCase();
    return (project.files ?? []).filter((file) => {
      const versions = (file.versions ?? []).map((value) => value.toLowerCase());
      const versionOk = !mcVersion || versions.includes(mcVersion.toLowerCase()) || file.version?.toLowerCase() === mcVersion.toLowerCase() || versions.some((value) => value.includes(mcVersion.toLowerCase()));
      const loaderOk = kind !== "mod" || !loaderName || versions.includes(loaderName);
      return versionOk && loaderOk;
    }).map((file) => ({
      id: file.id, fileName: file.name, displayName: file.display ?? file.name,
      releaseType: file.type === "beta" ? 2 : file.type === "alpha" ? 3 : 1,
      fileDate: file.uploaded_at, fileLength: file.filesize,
      gameVersions: file.versions, downloadUrl: null, hashes: [], dependencies: [],
    }));
  }
  const params = new URLSearchParams({ gameVersion: mcVersion, pageSize: "50" });
  const loaderType = loader ? CF_LOADER[loader] : undefined;
  if (loaderType) params.set("modLoaderType", String(loaderType));
  const data = await cfJson<{ data?: CurseForgeFile[] }>(`${CF_API}/mods/${projectId}/files?${params}`, key);
  return data.data ?? [];
}

export async function listCurseForgeVersions(projectId: string, options: { mcVersion: string; loader?: string }): Promise<ContentVersionOption[]> {
  return (await cfFiles(projectId, options.mcVersion, options.loader)).map((file) => ({
    id: String(file.id), name: file.displayName ?? file.fileName, versionNumber: file.displayName ?? String(file.id),
    versionType: file.releaseType === 2 ? "beta" : file.releaseType === 3 ? "alpha" : "release", datePublished: file.fileDate ?? "",
    downloads: 0, fileName: file.fileName, fileSize: file.fileLength ?? 0, gameVersions: file.gameVersions ?? [], loaders: [],
    dependencies: (file.dependencies ?? []).filter((d) => d.relationType === 3).map((d) => ({ projectId: String(d.modId), type: "required" })),
  }));
}

export async function installCurseForgeContent(gameDir: string, kind: ContentKind, projectId: string, versionId: string | undefined, mcVersion: string, loader?: string, apiKey?: string): Promise<ContentFile[]> {
  const files = await cfFiles(projectId, mcVersion, loader, apiKey, kind);
  const file = versionId ? files.find((item) => String(item.id) === versionId) : files[0];
  if (!file) throw new Error("没有找到匹配的 CurseForge 文件");
  const url = file.downloadUrl || `${(apiKey?.trim() || process.env.CURSEFORGE_API_KEY?.trim()) ? "https://edge.forgecdn.net" : "https://mediafilez.forgecdn.net"}/files/${Math.floor(file.id / 1000)}/${file.id % 1000}/${encodeURIComponent(file.fileName)}`;
  if (!/^https:\/\//.test(url)) throw new Error("CurseForge 文件地址不是 HTTPS");
  const response = await fetch(url, { headers: { "user-agent": USER_AGENT } });
  if (!response.ok) throw new Error(`CurseForge 下载失败（HTTP ${response.status}）`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha1 = file.hashes?.find((hash) => hash.algo === 1)?.value;
  if (sha1 && createHash("sha1").update(bytes).digest("hex") !== sha1.toLowerCase()) throw new Error("CurseForge SHA-1 校验失败，文件未写入");
  const fileName = basename(file.fileName);
  if (!fileName || /[<>:"/\\|?*\x00-\x1f]/.test(fileName)) throw new Error("下载文件名不安全");
  const dir = contentDir(gameDir, kind);
  await mkdir(dir, { recursive: true });
  const target = resolve(dir, fileName);
  if (!target.startsWith(resolve(dir) + sep)) throw new Error("下载目标超出内容目录");
  await rm(`${target}.bak`, { force: true }).catch(() => undefined);
  try { await rename(target, `${target}.bak`); } catch { /* new */ }
  await writeFile(`${target}.download`, bytes);
  await rename(`${target}.download`, target);
  return listContentFiles(gameDir, kind);
}
