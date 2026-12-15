import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

export type FetchLike = typeof fetch;
export type ProgressFn = (received: number, total?: number) => void;

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface DownloadOptions {
  fetchImpl?: FetchLike;
  onProgress?: ProgressFn;
  signal?: AbortSignal;
  attempts?: number;
  mirrors?: string[];
  userAgent?: string;
  /** Java 运行时等可选公共镜像优先下载；所有候选都必须通过同一校验值。 */
  preferMirrors?: boolean;
  /** 低于该持续速率时放弃当前镜像节点并重试，避免卡在单个慢节点。 */
  minBytesPerSecond?: number;
}

export const DEFAULT_USER_AGENT = "MC-Ops/0.3.0 (local Minecraft launcher)";

function isAllowedDownloadUrl(raw: string): boolean {
  const url = new URL(raw);
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return (
    host === "piston-meta.mojang.com" ||
    host === "piston-data.mojang.com" ||
    host === "launchermeta.mojang.com" ||
    host === "launcher.mojang.com" ||
    host === "resources.download.minecraft.net" ||
    host === "libraries.minecraft.net" ||
    host === "meta.fabricmc.net" ||
    host === "meta.quiltmc.org" ||
    host === "maven.fabricmc.net" ||
    host === "maven.quiltmc.org" ||
    host === "fill.papermc.io" ||
    host === "fill-data.papermc.io" ||
    host === "api.adoptium.net" ||
    host === "github.com" ||
    host === "api.github.com" ||
    host === "objects.githubusercontent.com" ||
    host === "release-assets.githubusercontent.com" ||
    host.endsWith(".bangbang93.com") ||
    host.endsWith(".sakura.sld.tw") ||
    host === "mirrors.tuna.tsinghua.edu.cn"
  );
}

function isPublicHttpsUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    if (!host.includes(".") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
    // 字面量 IP 不随 BMCLAPI 的节点重定向放行；只接受公共域名节点。
    if (/^[\d.]+$/.test(host) || host.includes(":")) return false;
    return true;
  } catch {
    return false;
  }
}

async function fetchWithRedirects(
  url: string,
  init: RequestInit,
  fetchImpl: FetchLike,
  signal: AbortSignal,
  maxRedirects = 6,
): Promise<Response> {
  let current = url;
  // BMCLAPI 会把社区镜像请求重定向到不断变化的公共 CDN 节点（不同运营方域名）。
  // 只有从受信任的 BMCLAPI 入口出发的重定向才使用公共 HTTPS 域名规则，其余仍严格按来源白名单。
  const mirrorEntry = new URL(url).hostname.toLowerCase().endsWith(".bangbang93.com");
  for (let i = 0; i <= maxRedirects; i++) {
    if (!isAllowedDownloadUrl(current) && !(mirrorEntry && isPublicHttpsUrl(current))) {
      throw new HttpError(`下载地址不在允许的来源中：${new URL(current).host}`);
    }
    const response = await fetchImpl(current, { ...init, redirect: "manual", signal });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new HttpError(`重定向缺少目标地址：HTTP ${response.status}`, response.status);
      current = new URL(location, current).toString();
      continue;
    }
    return response;
  }
  throw new HttpError("重定向次数过多");
}

export async function fetchJson<T>(url: string, options: DownloadOptions = {}): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = options.signal ?? AbortSignal.timeout(25_000);
  const response = await fetchWithRedirects(
    url,
    { headers: { "User-Agent": options.userAgent ?? DEFAULT_USER_AGENT, Accept: "application/json" } },
    fetchImpl,
    signal,
  );
  if (!response.ok) throw new HttpError(`请求失败：HTTP ${response.status}`, response.status);
  return (await response.json()) as T;
}

/**
 * 下载到同目录的 .part 文件；只有完整字节数与校验值都通过后才原子改名。
 * 重试只针对幂等 GET，且每次都会重新开始 .part，避免拼接坏响应。
 */
export async function downloadVerified(
  url: string,
  destination: string,
  expected: { algorithm: "sha1" | "sha256"; value: string },
  options: DownloadOptions = {},
): Promise<{ bytes: number; sha256: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const attempts = Math.max(1, options.attempts ?? 3);
  const candidates = options.preferMirrors ? [...(options.mirrors ?? []), url] : [url, ...(options.mirrors ?? [])];
  let lastError: unknown;
  await mkdir(dirname(destination), { recursive: true });
  const part = `${destination}.part`;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const candidate = candidates[attempt % Math.max(1, candidates.length)] ?? url;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("下载超时")), 10 * 60_000);
    const onAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error("下载已取消");
      await rm(part, { force: true });
      const response = await fetchWithRedirects(
        candidate,
        { headers: { "User-Agent": options.userAgent ?? DEFAULT_USER_AGENT } },
        fetchImpl,
        controller.signal,
      );
      if (!response.ok || !response.body) throw new HttpError(`下载失败：HTTP ${response.status}`, response.status);
      const lengthHeader = Number(response.headers.get("content-length"));
      const expectedBytes = Number.isFinite(lengthHeader) && lengthHeader > 0 ? lengthHeader : undefined;
      let received = 0;
      const startedAt = Date.now();
      const hasher = createHash(expected.algorithm);
      const sha256 = createHash("sha256");
      let lastTick = 0;
      const source = Readable.fromWeb(response.body as never);
      source.on("data", (chunk: Buffer) => {
        received += chunk.length;
        hasher.update(chunk);
        sha256.update(chunk);
        const now = Date.now();
        if (now - lastTick > 120) {
          lastTick = now;
          options.onProgress?.(received, expectedBytes);
          const elapsedSeconds = (now - startedAt) / 1000;
          if (
            options.minBytesPerSecond &&
            elapsedSeconds >= 12 &&
            received / elapsedSeconds < options.minBytesPerSecond
          ) {
            controller.abort(new Error(`镜像下载速度过低（${Math.round(received / elapsedSeconds / 1024)} KB/s），正在切换节点`));
          }
        }
      });
      await pipeline(source, createWriteStream(part, { flags: "wx" }), { signal: controller.signal });
      const bytes = (await stat(part)).size;
      if (expectedBytes !== undefined && bytes !== expectedBytes) throw new Error(`文件长度不符：期望 ${expectedBytes}，实际 ${bytes}`);
      const actual = hasher.digest("hex");
      if (actual.toLowerCase() !== expected.value.toLowerCase()) {
        throw new Error(`${expected.algorithm.toUpperCase()} 校验失败，文件已丢弃`);
      }
      await rename(part, destination);
      options.onProgress?.(bytes, bytes);
      return { bytes, sha256: sha256.digest("hex") };
    } catch (error) {
      lastError = error;
      await rm(part, { force: true }).catch(() => undefined);
      if (options.signal?.aborted) break;
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new HttpError(`下载或校验失败：${message}`);
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}
