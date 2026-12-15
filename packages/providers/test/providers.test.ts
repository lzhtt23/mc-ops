import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadVerified, fetchJson, HttpError } from "../src/http";
import { compareVersions, isSupportedModernVersion, MojangProvider, PaperProvider } from "../src/index";

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mcops-provider-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const sha256 = (value: Buffer) => createHash("sha256").update(value).digest("hex");

describe("version helpers", () => {
  it("compares dotted numeric versions", () => {
    expect(compareVersions("1.21.1", "1.20.6")).toBeGreaterThan(0);
    expect(compareVersions("1.20.6", "1.20.6")).toBe(0);
    expect(compareVersions("1.20.5", "1.20.6")).toBeLessThan(0);
  });
  it("accepts only modern release version shapes", () => {
    expect(isSupportedModernVersion("1.20.6")).toBe(true);
    expect(isSupportedModernVersion("1.21.1")).toBe(true);
    expect(isSupportedModernVersion("1.20.4")).toBe(false);
    expect(isSupportedModernVersion("1.21.1-rc1")).toBe(false);
    expect(isSupportedModernVersion("26.4")).toBe(false);
  });
});

describe("downloadVerified", () => {
  it("streams to a .part file and activates only after checksum verification", async () => {
    const dir = await tempDir();
    const body = Buffer.from("paper-jar-binary-content");
    const seen: string[] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(String(input));
      expect(init?.redirect).toBe("manual");
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    const result = await downloadVerified("https://fill.papermc.io/fake.jar", join(dir, "paper.jar"), { algorithm: "sha256", value: sha256(body) }, { fetchImpl: fakeFetch });
    expect(result.bytes).toBe(body.length);
    expect(result.sha256).toBe(sha256(body));
    expect(await readFile(join(dir, "paper.jar"), "utf8")).toBe(body.toString());
    expect(await readdir(dir)).toEqual(["paper.jar"]);
    expect(seen[0]).toContain("fill.papermc.io");
  });

  it("discards content on bad checksum and does not leave a destination or part", async () => {
    const dir = await tempDir();
    const fakeFetch = (async () => new Response(Buffer.from("tampered"), { status: 200 })) as typeof fetch;
    await expect(downloadVerified("https://fill.papermc.io/fake.jar", join(dir, "paper.jar"), { algorithm: "sha256", value: "0".repeat(64) }, { fetchImpl: fakeFetch, attempts: 1 })).rejects.toThrow(/校验失败/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("falls back to the configured mirror on retry and follows only allowed redirects", async () => {
    const dir = await tempDir();
    const body = Buffer.from("mirrored");
    const seen: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      if (url.includes("piston-data")) return new Response(null, { status: 302, headers: { location: "https://evil.example/file" } });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    const result = await downloadVerified(
      "https://piston-data.mojang.com/a",
      join(dir, "server.jar"),
      { algorithm: "sha256", value: sha256(body) },
      { fetchImpl: fakeFetch, mirrors: ["https://bmclapi2.bangbang93.com/a"], attempts: 2 },
    );
    expect(result.bytes).toBe(body.length);
    expect(seen[0]).toContain("piston-data");
    expect(seen.some((u) => u.includes("bmclapi2"))).toBe(true);
  });

  it("rejects non-HTTPS and unknown hosts before network access", async () => {
    const dir = await tempDir();
    let called = false;
    const fakeFetch = (async () => { called = true; return new Response("x"); }) as typeof fetch;
    await expect(downloadVerified("https://evil.example/x", join(dir, "x"), { algorithm: "sha256", value: sha256(Buffer.from("x")) }, { fetchImpl: fakeFetch, attempts: 1 })).rejects.toBeInstanceOf(HttpError);
    expect(called).toBe(false);
  });

  it("reports non-2xx JSON fetch failure with status", async () => {
    const fakeFetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    await expect(fetchJson("https://fill.papermc.io/v3/projects/paper", { fetchImpl: fakeFetch })).rejects.toMatchObject({ status: 503 });
  });
});

describe("PaperProvider", () => {
  it("lists modern versions and resolves the stable default server download", async () => {
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/projects/paper")) {
        return json({ versions: { "1.21": ["1.21.4", "1.21.1", "1.21-rc1"], "1.20": ["1.20.6", "1.20.4"] } });
      }
      if (url.includes("/versions/1.21.1/builds/latest")) {
        return json({ id: 133, channel: "STABLE", downloads: { "server:default": { name: "paper-1.21.1-133.jar", size: 3, checksums: { sha256: "abc" }, url: "https://fill-data.papermc.io/v1/paper.jar" } } });
      }
      return json({}, 404);
    }) as typeof fetch;
    const provider = new PaperProvider();
    const versions = await provider.listVersions({ fetchImpl: fakeFetch });
    expect(versions.map((v) => v.version)).toEqual(["1.21.4", "1.21.1", "1.20.6"]);
    const artifact = await provider.resolve("1.21.1", { fetchImpl: fakeFetch });
    expect(artifact).toMatchObject({ fileName: "paper.jar", build: "133", javaMajor: 21, checksum: { algorithm: "sha256", value: "abc" } });
  });

  it("refuses experimental-only builds", async () => {
    const fakeFetch = (async () => json({ id: 1, channel: "EXPERIMENTAL", downloads: { "server:default": { name: "x", size: 1, checksums: { sha256: "x" }, url: "https://fill-data.papermc.io/x" } } })) as typeof fetch;
    await expect(new PaperProvider().resolve("1.21.1", { fetchImpl: fakeFetch })).rejects.toThrow(/稳定版/);
  });
});

describe("MojangProvider", () => {
  it("falls back to configured mirror metadata and retains mirror file fallback", async () => {
    const manifest = { versions: [
      { id: "1.21.1", type: "release", url: "https://piston-meta.mojang.com/v1/packages/a/1.21.1.json" },
      { id: "1.20.4", type: "release", url: "https://piston-meta.mojang.com/v1/packages/b/1.20.4.json" },
      { id: "1.21.2-pre1", type: "snapshot", url: "https://piston-meta.mojang.com/v1/packages/c/x.json" },
    ] };
    const detail = { id: "1.21.1", type: "release", javaVersion: { majorVersion: 21 }, downloads: { server: { sha1: "f".repeat(40), size: 123, url: "https://piston-data.mojang.com/v1/objects/f/server.jar" } } };
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://piston-meta.mojang.com")) throw new Error("official blocked");
      if (url.endsWith("version_manifest_v2.json")) return json(manifest);
      if (url.endsWith("/v1/packages/a/1.21.1.json")) return json(detail);
      return json({}, 404);
    }) as typeof fetch;
    const provider = new MojangProvider();
    expect((await provider.listVersions({ fetchImpl: fakeFetch })).map((v) => v.version)).toEqual(["1.21.1"]);
    const artifact = await provider.resolve("1.21.1", { fetchImpl: fakeFetch });
    expect(artifact.checksum).toEqual({ algorithm: "sha1", value: "f".repeat(40) });
    expect(artifact.mirrors).toEqual(["https://bmclapi2.bangbang93.com/v1/objects/f/server.jar"]);
  });
});
