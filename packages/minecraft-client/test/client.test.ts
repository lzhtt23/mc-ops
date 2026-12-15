import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installClientVersion } from "../src/installer";
import { detectShaderSupport, installCurseForgeContent, installModrinthContent, installModrinthContentWithDependencies, listContentFiles, listModrinthVersions, searchCurseForge, searchModrinth } from "../src/content";
import { searchMcmod } from "../src/mcmod";
import { scanMinecraftRoot } from "../src/import";
import { buildLaunchPlan } from "../src/launch";
import { readInstalledVersionJson, resolveVersionChain } from "../src/mojang";
import { importMod, listMods, removeMod, setModEnabled } from "../src/mods";
import { offlineProfile, offlineUuid, ruleAllows } from "../src/util";

const dirs: string[] = [];
async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mcops-client-"));
  dirs.push(dir);
  return dir;
}

async function writeVersion(root: string, id: string, json: unknown, jar = true) {
  const dir = join(root, "versions", id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${id}.json`), JSON.stringify(json, null, 2));
  if (jar) await writeFile(join(dir, `${id}.jar`), "jar");
}

async function addLibrary(root: string, relative: string) {
  await mkdir(join(root, "libraries", relative, ".."), { recursive: true });
  await writeFile(join(root, "libraries", relative), "lib");
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("offline account and rules", () => {
  it("creates deterministic version-3 UUIDs and profile shape", () => {
    const uuid = offlineUuid("Alex_01");
    expect(uuid).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-3[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(offlineUuid("Alex_01")).toBe(uuid);
    expect(offlineProfile("Alex_01")).toMatchObject({ name: "Alex_01", uuid, accessToken: "0", userType: "legacy" });
  });
  it("evaluates disallow rules after allow rules", () => {
    expect(ruleAllows([{ action: "allow" }, { action: "disallow", os: { name: "windows" } }])).toBe(false);
    expect(ruleAllows([{ action: "allow" }, { action: "disallow", os: { name: "osx" } }])).toBe(true);
    expect(ruleAllows([{ action: "allow", features: { is_demo_user: true } }], {})).toBe(false);
  });
});

describe("version chain and launch plan", () => {
  it("accepts PCL/CurseForge display names with spaces while rejecting traversal", async () => {
    const root = await tempRoot();
    await writeVersion(root, "DeceasedCraft - Urban Zombie Apocalypse", { id: "DeceasedCraft - Urban Zombie Apocalypse", mainClass: "x" });
    expect((await readInstalledVersionJson(root, "DeceasedCraft - Urban Zombie Apocalypse")).id).toBe("DeceasedCraft - Urban Zombie Apocalypse");
    await expect(readInstalledVersionJson(root, "../escape")).rejects.toThrow("版本目录名不安全");
    await expect(readInstalledVersionJson(root, "bad:name")).rejects.toThrow("版本目录名不安全");
  });
  it("merges a Fabric child version and builds classpath and placeholders", async () => {
    const root = await tempRoot();
    const vanilla = {
      id: "1.21.1",
      type: "release",
      mainClass: "net.minecraft.client.main.Main",
      assetIndex: { id: "17" },
      assets: "17",
      javaVersion: { majorVersion: 21 },
      downloads: { client: { sha1: "x" } },
      libraries: [
        { name: "com.example:parent:1.0", downloads: { artifact: { path: "com/example/parent/1.0/parent-1.0.jar" } } },
        { name: "com.example:osx-only:1.0", downloads: { artifact: { path: "com/example/osx-only/1.0/osx-only-1.0.jar" } }, rules: [{ action: "allow", os: { name: "osx" } }] },
      ],
      arguments: {
        jvm: ["-Djava.library.path=${natives_directory}", "-cp", "${classpath}"],
        game: ["--username", "${auth_player_name}", "--uuid", "${auth_uuid}", "--accessToken", "${auth_access_token}", "--userType", "${user_type}", "--gameDir", "${game_directory}", "--assetsDir", "${assets_root}", "--assetIndex", "${assets_index_name}", "--version", "${version_name}"],
      },
    };
    const fabric = {
      id: "fabric-loader-0.16.5-1.21.1",
      inheritsFrom: "1.21.1",
      mainClass: "net.fabricmc.loader.impl.launch.knot.KnotClient",
      libraries: [{ name: "net.fabricmc:fabric-loader:0.16.5", downloads: { artifact: { path: "net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar" } } }],
      arguments: { jvm: ["-DFabricMcEmu=net.minecraft.client.main.Main"], game: ["--fabric"] },
    };
    await writeVersion(root, "1.21.1", vanilla);
    await addLibrary(root, "com/example/parent/1.0/parent-1.0.jar");
    await writeVersion(root, "fabric-loader-0.16.5-1.21.1", fabric, false);
    await addLibrary(root, "net/fabricmc/fabric-loader/0.16.5/fabric-loader-0.16.5.jar");
    const resolved = await resolveVersionChain(root, "fabric-loader-0.16.5-1.21.1");
    expect(resolved.mainClass).toContain("KnotClient");
    expect(resolved.clientJarVersionId).toBe("1.21.1");
    expect(resolved.javaMajor).toBe(21);
    const plan = await buildLaunchPlan(root, "fabric-loader-0.16.5-1.21.1", {
      rootDir: root,
      versionId: "fabric-loader-0.16.5-1.21.1",
      gameDir: join(root, "game"),
      javaPath: "java",
      memoryMb: 4096,
      width: 1280,
      height: 720,
      fullscreen: false,
      profile: offlineProfile("Alex_01"),
      server: { host: "127.0.0.1", port: 25565 },
    });
    expect(plan.args).toContain("net.fabricmc.loader.impl.launch.knot.KnotClient");
    expect(plan.args).toContain("Alex_01");
    expect(plan.args).toContain("--server");
    expect(plan.args).toContain("25565");
    expect(plan.args.join(" ")).not.toContain("osx-only");
    expect(plan.classpath.some((path) => path.includes("fabric-loader"))).toBe(true);
    expect(plan.classpath.at(-1)).toContain("1.21.1.jar");
    const online = await buildLaunchPlan(root, "fabric-loader-0.16.5-1.21.1", {
      rootDir: root, versionId: "fabric-loader-0.16.5-1.21.1", gameDir: join(root, "game"), javaPath: "java",
      memoryMb: 4096, width: 1280, height: 720, fullscreen: false,
      profile: { name: "Steve", uuid: "uuid-online", accessToken: "minecraft-access-token", userType: "msa" },
    });
    expect(online.args).toContain("minecraft-access-token");
    expect(online.args).toContain("msa");
  });
});

describe("import scanning and local mods", () => {
  it("detects launchability and inherited loader metadata", async () => {
    const root = await tempRoot();
    await writeVersion(root, "1.21.1", {
      id: "1.21.1",
      assets: "17",
      javaVersion: { majorVersion: 21 },
      downloads: { client: { sha1: "x" } },
      libraries: [{ name: "com.example:a:1.0", downloads: { artifact: { path: "com/example/a/1.0/a-1.0.jar" } } }],
    });
    await addLibrary(root, "com/example/a/1.0/a-1.0.jar");
    await writeVersion(root, "fabric-loader-0.16.5-1.21.1", { id: "fabric-loader-0.16.5-1.21.1", inheritsFrom: "1.21.1", mainClass: "x", libraries: [] }, false);
    const items = await scanMinecraftRoot(root);
    const fabric = items.find((item) => item.versionId.includes("fabric"));
    expect(fabric).toMatchObject({ loader: "fabric", launchable: true, mcVersion: "1.21.1" });
  });

  it("enables, disables and removes mods without deleting the jar", async () => {
    const game = await tempRoot();
    await mkdir(join(game, "mods"), { recursive: true });
    const source = join(game, "source.jar");
    await writeFile(source, "mod");
    let mods = await importMod(game, source);
    expect(mods).toHaveLength(1);
    mods = await setModEnabled(game, mods[0]!.fileName, false);
    expect(mods[0]).toMatchObject({ enabled: false });
    expect(mods[0]!.fileName).toMatch(/\.disabled$/);
    mods = await setModEnabled(game, mods[0]!.fileName, true);
    expect(mods[0]?.enabled).toBe(true);
    mods = await removeMod(game, mods[0]!.fileName);
    expect(mods).toHaveLength(0);
    expect((await listMods(game))).toHaveLength(0);
    expect(await readFile(source, "utf8")).toBe("mod");
  });
});

describe("client installer", () => {
  it("installs a vanilla version, libraries and asset objects with verified hashes", async () => {
    const root = await tempRoot();
    const client = Buffer.from("client-jar");
    const library = Buffer.from("library-jar");
    const asset = Buffer.from("asset-bytes");
    const sha1 = (value: Buffer) => createHash("sha1").update(value).digest("hex");
    const index = Buffer.from(JSON.stringify({ objects: { "minecraft/sounds/a.ogg": { hash: sha1(asset), size: asset.length } } }));
    const version = {
      id: "1.21.1",
      type: "release",
      mainClass: "net.minecraft.client.main.Main",
      assets: "17",
      assetIndex: { id: "17", sha1: sha1(index), size: index.length, url: "https://piston-meta.mojang.com/v1/index.json" },
      javaVersion: { majorVersion: 21 },
      downloads: { client: { sha1: sha1(client), size: client.length, url: "https://piston-data.mojang.com/v1/client.jar" } },
      libraries: [{ name: "com.example:test:1.0", downloads: { artifact: { path: "com/example/test/1.0/test-1.0.jar", sha1: sha1(library), size: library.length, url: "https://piston-data.mojang.com/v1/test.jar" } } }],
      arguments: { game: ["--username", "${auth_player_name}"], jvm: ["-cp", "${classpath}"] },
    };
    const manifest = { versions: [{ id: "1.21.1", type: "release", url: "https://piston-meta.mojang.com/v1/1.21.1.json", releaseTime: "2024-08-08T12:24:45Z" }] };
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("version_manifest_v2.json")) return new Response(JSON.stringify(manifest), { status: 200 });
      if (url.endsWith("1.21.1.json")) return new Response(JSON.stringify(version), { status: 200 });
      if (url.endsWith("index.json")) return new Response(index, { status: 200 });
      if (url.endsWith("client.jar")) return new Response(client, { status: 200 });
      if (url.endsWith("test-1.0.jar") || url.endsWith("/v1/test.jar")) return new Response(library, { status: 200 });
      if (url.includes("resources.download.minecraft.net")) return new Response(asset, { status: 200 });
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    vi.stubGlobal("fetch", fakeFetch);
    const result = await installClientVersion({ mcVersion: "1.21.1", loader: "vanilla", rootDir: root });
    expect(result).toMatchObject({ versionId: "1.21.1", javaMajor: 21 });
    expect(await readFile(join(root, "versions/1.21.1/1.21.1.jar"), "utf8")).toBe("client-jar");
    expect(await readFile(join(root, "libraries/com/example/test/1.0/test-1.0.jar"), "utf8")).toBe("library-jar");
    expect(await readFile(join(root, "assets/objects", sha1(asset).slice(0, 2), sha1(asset)), "utf8")).toBe("asset-bytes");
    expect(await readFile(join(root, "assets/indexes/17.json"), "utf8")).toContain("minecraft/sounds/a.ogg");
  });
});

describe("Modrinth content center", () => {
  it("searches, filters and installs a SHA-512 verified mod", async () => {
    const bytes = Buffer.from("fabric-mod-bytes");
    const hash = createHash("sha512").update(bytes).digest("hex");
    const version = {
      id: "ver-1", project_id: "proj-1", name: "Example 1.0", version_number: "1.0.0", version_type: "release",
      date_published: "2026-01-01T00:00:00Z", downloads: 10, game_versions: ["1.21.1"], loaders: ["fabric"],
      dependencies: [{ project_id: "proj-dep", dependency_type: "required" }],
      files: [{ filename: "example-1.0.jar", size: bytes.length, url: "https://cdn.modrinth.com/example-1.0.jar", primary: true, hashes: { sha512: hash } }],
    };
    const fakeFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/search?")) return new Response(JSON.stringify({ hits: [{ project_id: "proj-1", slug: "example", title: "Example", description: "desc", icon_url: null, author: "alice", downloads: 100, follows: 5, categories: ["fabric"], project_type: "mod" }] }), { status: 200 });
      if (url.includes("/project/proj-1/version")) return new Response(JSON.stringify([version]), { status: 200 });
      if (url.includes("cdn.modrinth.com/example-1.0.jar")) return new Response(bytes, { status: 200 });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fakeFetch);
    const projects = await searchModrinth({ query: "example", kind: "mod", mcVersion: "1.21.1", loader: "fabric" });
    expect(projects[0]).toMatchObject({ projectId: "proj-1", projectType: "mod" });
    const searchUrl = String(fakeFetch.mock.calls[0]?.[0]);
    expect(decodeURIComponent(searchUrl)).toContain("project_type:mod");
    expect(decodeURIComponent(searchUrl)).toContain("categories:fabric");
    const versions = await listModrinthVersions("proj-1", { kind: "mod", mcVersion: "1.21.1", loader: "fabric" });
    expect(versions[0]).toMatchObject({ id: "ver-1", fileName: "example-1.0.jar", dependencies: [{ projectId: "proj-dep", type: "required" }] });
    const gameDir = await tempRoot();
    const files = await installModrinthContent(gameDir, "mod", "proj-1", "ver-1", "1.21.1", "fabric");
    expect(files).toMatchObject([{ fileName: "example-1.0.jar", size: bytes.length }]);
    expect(await readFile(join(gameDir, "mods", "example-1.0.jar"), "utf8")).toBe("fabric-mod-bytes");
  });

  it("rejects a tampered download and leaves no active file", async () => {
    const version = { id: "ver-2", project_id: "proj-2", name: "Bad", version_number: "1", version_type: "release", date_published: "2026-01-01T00:00:00Z", downloads: 0, game_versions: ["1.21.1"], loaders: ["fabric"], dependencies: [], files: [{ filename: "bad.jar", size: 3, url: "https://cdn.modrinth.com/bad.jar", primary: true, hashes: { sha512: "0".repeat(128) } }] };
    const fakeFetch = vi.fn(async (input: string | URL | Request) => String(input).includes("/project/") ? new Response(JSON.stringify([version]), { status: 200 }) : new Response("bad", { status: 200 })) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fakeFetch);
    const gameDir = await tempRoot();
    await expect(installModrinthContent(gameDir, "mod", "proj-2", undefined, "1.21.1", "fabric")).rejects.toThrow("SHA-512");
    expect(await listContentFiles(gameDir, "mod")).toEqual([]);
  });

  it("automatically installs required mod dependencies once", async () => {
    const files = { "parent.jar": Buffer.from("parent-bytes"), "dep.jar": Buffer.from("dependency-bytes") };
    const version = (id: string, project: string, fileName: string, dependencies: Array<{ project_id?: string; version_id?: string; dependency_type: string }>) => {
      const bytes = files[fileName as keyof typeof files];
      return { id, project_id: project, name: id, version_number: "1", version_type: "release", date_published: "2026-01-01T00:00:00Z", downloads: 0, game_versions: ["1.21.1"], loaders: ["fabric"], dependencies, files: [{ filename: fileName, size: bytes.length, url: `https://cdn.modrinth.com/${fileName}`, primary: true, hashes: { sha512: createHash("sha512").update(bytes).digest("hex") } }] };
    };
    const fakeFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/project/proj-parent/version")) return new Response(JSON.stringify([version("v-parent", "proj-parent", "parent.jar", [{ project_id: "proj-dep", version_id: "v-dep", dependency_type: "required" }])]), { status: 200 });
      if (url.includes("/project/proj-dep/version")) return new Response(JSON.stringify([version("v-dep", "proj-dep", "dep.jar", [])]), { status: 200 });
      if (url.endsWith("/parent.jar")) return new Response(files["parent.jar"], { status: 200 });
      if (url.endsWith("/dep.jar")) return new Response(files["dep.jar"], { status: 200 });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fakeFetch);
    const gameDir = await tempRoot();
    const installed = await installModrinthContentWithDependencies(gameDir, "mod", "proj-parent", undefined, "1.21.1", "fabric");
    expect(installed.map((file) => file.fileName).sort()).toEqual(["dep.jar", "parent.jar"]);
    expect(fakeFetch.mock.calls.filter(([url]) => String(url).includes("/project/proj-dep/version"))).toHaveLength(1);
  });
  it("detects Iris/Oculus/OptiFine shader prerequisites", async () => {
    const gameDir = await tempRoot();
    expect((await detectShaderSupport(gameDir, "fabric", "1.21.1")).supported).toBe(false);
    await mkdir(join(gameDir, "mods"), { recursive: true });
    await writeFile(join(gameDir, "mods", "iris-1.8.0.jar"), "mod");
    expect((await detectShaderSupport(gameDir, "fabric", "1.21.1")).supported).toBe(true);
    expect((await detectShaderSupport(gameDir, "vanilla", "1.20.1-OptiFine")).supported).toBe(true);
    await rm(join(gameDir, "mods", "iris-1.8.0.jar"));
    await writeFile(join(gameDir, "mods", "iris-1.8.0.jar.disabled"), "x");
    expect((await detectShaderSupport(gameDir, "quilt", "1.21.1")).supported).toBe(false);
  });
  it("searches and installs a SHA-1 verified CurseForge file with optional API key", async () => {
    const bytes = Buffer.from("curseforge-mod");
    const sha1 = createHash("sha1").update(bytes).digest("hex");
    process.env.CURSEFORGE_API_KEY = "test-key";
    const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/v1/mods/search")) return new Response(JSON.stringify({ data: [{ id: 123, slug: "jei", name: "JEI", summary: "items", logo: { thumbnailUrl: "https://example.invalid/logo.png" }, authors: [{ name: "mezz" }], downloadCount: 42, categories: [{ name: "API" }] }] }), { status: 200 });
      if (url.includes("/v1/mods/123/files")) return new Response(JSON.stringify({ data: [{ id: 9876, displayName: "JEI 1", fileName: "jei.jar", fileDate: "2026-01-01", fileLength: bytes.length, downloadUrl: "https://edge.forgecdn.net/files/jei.jar", hashes: [{ value: sha1, algo: 1 }], gameVersions: ["1.21.1"], dependencies: [] }] }), { status: 200 });
      if (url.endsWith("/jei.jar")) return new Response(bytes, { status: 200 });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fakeFetch);
    const projects = await searchCurseForge({ query: "jei", kind: "mod", mcVersion: "1.21.1", loader: "forge" });
    expect(projects[0]).toMatchObject({ projectId: "123", title: "JEI", author: "mezz" });
    expect((fakeFetch.mock.calls[0]?.[1]?.headers as Record<string, string>)["x-api-key"]).toBe("test-key");
    const gameDir = await tempRoot();
    const files = await installCurseForgeContent(gameDir, "mod", "123", undefined, "1.21.1", "forge");
    expect(files[0]).toMatchObject({ fileName: "jei.jar" });
    delete process.env.CURSEFORGE_API_KEY;
  });
});

describe("MC百科 metadata search", () => {
  it("parses public search result entries and decodes HTML", async () => {
    const html = `<div class="search-result-list"><div class="result-item"><div class="head"><div class="class-category"></div><a target="_blank" href="https://www.mcmod.cn/class/2021.html"><em>机械</em><em>动力</em> (Create)</a></div><div class="body">围绕<em>机械</em>与自动化的模组&nbsp;示例</div><div class="foot"><span class="info"><span>快照时间：</span><span class="value">2026-11-25</span></span></div></div></div>`;
    const fakeFetch = vi.fn(async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fakeFetch);
    const rows = await searchMcmod("机械动力", 5);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: "机械动力 (Create)", url: "https://www.mcmod.cn/class/2021.html", snapshotAt: "2026-11-25" });
    expect(rows[0]?.summary).toContain("围绕机械与自动化的模组 示例");
  });
});
