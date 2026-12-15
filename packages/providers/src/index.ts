import type { ProviderId, VersionInfo } from "@mcops/contracts";
import { downloadVerified, fetchJson, HttpError, type DownloadOptions } from "./http";

export * from "./http";
export * from "./zip";

export interface ResolvedServerArtifact {
  provider: ProviderId;
  version: string;
  javaMajor: number;
  fileName: string;
  url: string;
  mirrors: string[];
  checksum: { algorithm: "sha1" | "sha256"; value: string };
  expectedBytes?: number;
  build?: string;
}

export interface ServerProvider {
  readonly id: ProviderId;
  listVersions(options?: DownloadOptions): Promise<VersionInfo[]>;
  resolve(version: string, options?: DownloadOptions): Promise<ResolvedServerArtifact>;
}

const MIRROR = "https://bmclapi2.bangbang93.com";

interface MojangManifest {
  versions: Array<{ id: string; type: string; url: string }>;
}

interface MojangVersion {
  id: string;
  type: string;
  javaVersion?: { majorVersion: number };
  downloads?: { server?: { sha1: string; size: number; url: string } };
}

function numericParts(version: string): number[] {
  return version.split(".").map((x) => Number(x));
}

export function compareVersions(a: string, b: string): number {
  const pa = numericParts(a);
  const pb = numericParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function isSupportedModernVersion(version: string): boolean {
  if (!/^\d+(\.\d+){1,3}$/.test(version)) return false;
  return version.startsWith("1.") && compareVersions(version, "1.20.6") >= 0;
}

function mirrorPath(url: string): string {
  return `${MIRROR}${new URL(url).pathname}`;
}

export class MojangProvider implements ServerProvider {
  readonly id = "vanilla" as const;
  private manifest?: MojangManifest;
  private manifestUrl: string;

  constructor(
    private readonly options: {
      manifestUrl?: string;
      mirrorUrl?: string;
    } = {},
  ) {
    this.manifestUrl = options.manifestUrl ?? "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
  }

  private async manifestData(opts: DownloadOptions): Promise<MojangManifest> {
    if (this.manifest) return this.manifest;
    try {
      this.manifest = await fetchJson<MojangManifest>(this.manifestUrl, opts);
    } catch (officialError) {
      const mirror = `${this.options.mirrorUrl ?? MIRROR}/mc/game/version_manifest_v2.json`;
      if (mirror === this.manifestUrl) throw officialError;
      let lastMirrorError = officialError;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          this.manifest = await fetchJson<MojangManifest>(mirror, opts);
          break;
        } catch (error) {
          lastMirrorError = error;
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      if (!this.manifest) throw lastMirrorError;
    }
    return this.manifest;
  }

  async listVersions(options: DownloadOptions = {}): Promise<VersionInfo[]> {
    const manifest = await this.manifestData(options);
    const ids = manifest.versions
      .filter((v) => v.type === "release" && isSupportedModernVersion(v.id))
      .map((v) => v.id);
    return [...new Set(ids)]
      .sort((a, b) => compareVersions(b, a))
      .map((version) => ({ provider: this.id, version, javaMajor: 21, stable: true }));
  }

  async resolve(version: string, options: DownloadOptions = {}): Promise<ResolvedServerArtifact> {
    if (!isSupportedModernVersion(version)) throw new HttpError(`原版仅支持 1.20.6 及以上的正式版本号：${version}`);
    const manifest = await this.manifestData(options);
    const entry = manifest.versions.find((v) => v.id === version && v.type === "release");
    if (!entry) throw new HttpError(`Mojang 版本目录中没有原版 ${version}`);
    let detail: MojangVersion | undefined;
    try {
      detail = await fetchJson<MojangVersion>(entry.url, options);
    } catch (error) {
      if (this.options.manifestUrl) throw error;
      let lastDetailError: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          detail = await fetchJson<MojangVersion>(mirrorPath(entry.url), options);
          break;
        } catch (error) {
          lastDetailError = error;
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      if (!detail) throw lastDetailError;
    }
    const server = detail.downloads?.server;
    if (!server) throw new HttpError(`原版 ${version} 没有可用的服务端下载`);
    if ((detail.javaVersion?.majorVersion ?? 21) !== 21) {
      throw new HttpError(`原版 ${version} 需要 Java ${detail.javaVersion?.majorVersion}，当前基线只准备 Java 21`);
    }
    return {
      provider: this.id,
      version,
      javaMajor: 21,
      fileName: "server.jar",
      url: server.url,
      mirrors: this.options.manifestUrl ? [] : [mirrorPath(server.url)],
      checksum: { algorithm: "sha1", value: server.sha1 },
      expectedBytes: server.size,
    };
  }
}

interface PaperProjectResponse {
  versions: Record<string, string[]>;
}

interface PaperBuild {
  id: number;
  channel: string;
  downloads: Record<
    string,
    { name: string; size: number; checksums: { sha256: string }; url: string }
  >;
}

export class PaperProvider implements ServerProvider {
  readonly id = "paper" as const;
  constructor(private readonly baseUrl = "https://fill.papermc.io/v3") {}

  async listVersions(options: DownloadOptions = {}): Promise<VersionInfo[]> {
    const data = await fetchJson<PaperProjectResponse>(`${this.baseUrl}/projects/paper`, options);
    const all = Object.values(data.versions).flat();
    return [...new Set(all.filter(isSupportedModernVersion))]
      .sort((a, b) => compareVersions(b, a))
      .map((version) => ({ provider: this.id, version, javaMajor: 21, stable: true }));
  }

  async resolve(version: string, options: DownloadOptions = {}): Promise<ResolvedServerArtifact> {
    if (!isSupportedModernVersion(version)) throw new HttpError(`Paper 仅支持 1.20.6 及以上的正式版本号：${version}`);
    const build = await fetchJson<PaperBuild & { channel?: string }>(
      `${this.baseUrl}/projects/paper/versions/${encodeURIComponent(version)}/builds/latest`,
      options,
    );
    const effectiveChannel = build.channel ?? (build as { channel?: string }).channel;
    const download = build.downloads["server:default"];
    if (!download) throw new HttpError(`Paper ${version} 没有可用的服务端构建`);
    if (effectiveChannel && effectiveChannel.toUpperCase() !== "STABLE") {
      throw new HttpError(`Paper ${version} 当前只有 ${effectiveChannel} 构建，本工具只安装稳定版`);
    }
    return {
      provider: this.id,
      version,
      javaMajor: 21,
      fileName: "paper.jar",
      url: download.url,
      mirrors: [],
      checksum: { algorithm: "sha256", value: download.checksums.sha256 },
      expectedBytes: download.size,
      build: String((build as { id?: number }).id ?? "latest"),
    };
  }
}

export function createProvider(id: ProviderId): ServerProvider {
  return id === "paper" ? new PaperProvider() : new MojangProvider();
}

export async function downloadServerArtifact(
  artifact: ResolvedServerArtifact,
  destination: string,
  options: DownloadOptions = {},
): Promise<{ bytes: number; sha256: string }> {
  return downloadVerified(artifact.url, destination, artifact.checksum, {
    ...options,
    mirrors: [...artifact.mirrors, ...(options.mirrors ?? [])],
    attempts: Math.max(options.attempts ?? 1, 4),
    preferMirrors: options.preferMirrors ?? (artifact.provider === "vanilla" && artifact.mirrors.length > 0),
    minBytesPerSecond: options.minBytesPerSecond ?? (artifact.mirrors.length ? 80_000 : undefined),
  });
}
