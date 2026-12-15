import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DaemonMessage, InstanceView, VersionInfo } from "@mcops/contracts";
import type { ResolvedServerArtifact, ServerProvider } from "@mcops/providers";
import { Daemon } from "../src/daemon";
import type { JavaManager } from "../src/java";

const rootDirs: string[] = [];
const daemons: Daemon[] = [];
const fakeJava = resolve(process.cwd(), "tests/fixtures/fake-java.mjs");

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.dispose().catch(() => undefined);
  await Promise.all(rootDirs.splice(0).map((d) => rm(d, { recursive: true, force: true }).catch(() => undefined)));
});

function waitFor<T>(probe: () => Promise<T | undefined | false>, timeoutMs = 8000, interval = 35): Promise<T> {
  return new Promise((resolveWait, rejectWait) => {
    const started = Date.now();
    const tick = async () => {
      try {
        const value = await probe();
        if (value) return resolveWait(value);
        if (Date.now() - started > timeoutMs) return rejectWait(new Error("waitFor timeout"));
        setTimeout(tick, interval);
      } catch (error) {
        rejectWait(error);
      }
    };
    void tick();
  });
}

async function makeHarness() {
  const root = await mkdtemp(join(tmpdir(), "mcops-int-"));
  rootDirs.push(root);
  const dataDir = join(root, "data");
  const directory = join(root, "instance");
  const jar = Buffer.from("synthetic-verified-paper-jar");
  const checksum = createHash("sha256").update(jar).digest("hex");
  const versions: VersionInfo[] = [{ provider: "paper", version: "1.21.1", javaMajor: 21, stable: true }];
  const provider: ServerProvider = {
    id: "paper",
    listVersions: async () => versions,
    resolve: async (): Promise<ResolvedServerArtifact> => ({
      provider: "paper",
      version: "1.21.1",
      javaMajor: 21,
      fileName: "paper.jar",
      url: "https://fill.papermc.io/v3/fake/paper.jar",
      mirrors: [],
      checksum: { algorithm: "sha256", value: checksum },
      expectedBytes: jar.length,
    }),
  };
  const fetchImpl = (async () => new Response(jar, { status: 200 })) as typeof fetch;
  const fakeJavaManager = {
    ensure: async () => ({ path: process.execPath, major: 21, source: "managed" as const, vendor: "integration fixture" }),
  } as unknown as JavaManager;
  const daemon = new Daemon({
    dataDir,
    providerImplementations: { paper: provider },
    fetchImpl,
    javaManager: fakeJavaManager,
    stopTimeoutMs: 2500,
    backupSaveTimeoutMs: 1500,
    commandOverride: () => ({ command: process.execPath, args: [fakeJava] }),
  });
  await daemon.init();
  daemons.push(daemon);
  const events: DaemonMessage[] = [];
  daemon.setBroadcaster((message) => events.push(message));
  const call = <T = unknown>(method: string, params: unknown = {}) => daemon.request(method, params) as Promise<T>;
  const list = () => call<InstanceView[]>("instances.list");
  const get = async (id: string) => (await list()).find((i) => i.id === id)!;
  return { root, dataDir, directory, daemon, events, call, list, get, provider, fetchImpl, fakeJavaManager };
}

describe("Daemon end-to-end with synthetic provider and Java process", () => {
  it("installs, gates start on EULA, runs console/players/properties, backs up and restores, then survives state reload", async () => {
    const h = await makeHarness();
    expect(await h.call("system.hello")).toMatchObject({ version: "0.3.0", dataDir: h.dataDir });
    expect((await h.call<VersionInfo[]>("catalog.versions", { provider: "paper" }))[0]?.version).toBe("1.21.1");
    await expect(h.call("instances.create", { name: "x", provider: "paper", mcVersion: "1.21.1", directory: "relative/path", port: 25565, memoryMb: 1024 })).rejects.toMatchObject({ code: "INVALID_DIRECTORY" });
    const created = await h.call<InstanceView>("instances.create", { name: "测试生存服", provider: "paper", mcVersion: "1.21.1", directory: h.directory, port: 25565, memoryMb: 1024 });
    expect(created).toMatchObject({ status: "stopped", install: null, eulaAccepted: false, allowLan: false });
    await expect(h.call("instances.create", { name: "冲突", provider: "paper", mcVersion: "1.21.1", directory: h.directory, port: 25566, memoryMb: 1024 })).rejects.toMatchObject({ code: "DIRECTORY_IN_USE" });
    await mkdir(join(h.directory, "world"), { recursive: true });
    await writeFile(join(h.directory, "world", "level.dat"), "original-level");

    const installed = await h.call<InstanceView>("instances.install", { id: created.id });
    expect(installed.install).toMatchObject({ provider: "paper", mcVersion: "1.21.1", jarName: "paper.jar", javaMajor: 21 });
    expect(installed.java).toMatchObject({ major: 21, source: "managed" });
    expect(await readFile(join(h.directory, "paper.jar"), "utf8")).toBe("synthetic-verified-paper-jar");
    expect(await readFile(join(h.directory, "eula.txt"), "utf8")).toContain("eula=false");
    expect(h.events.some((e) => "event" in e && e.event === "progress" && e.data.kind === "install" && e.data.done)).toBe(true);
    await expect(h.call("server.start", { id: created.id })).rejects.toMatchObject({ code: "EULA_REQUIRED" });
    const accepted = await h.call<InstanceView>("instances.acceptEula", { id: created.id });
    expect(accepted.eulaAccepted).toBe(true);
    expect(await readFile(join(h.directory, "eula.txt"), "utf8")).toContain("eula=true");

    await h.call("server.start", { id: created.id });
    const running = await waitFor(async () => { const v = await h.get(created.id); return v.status === "running" ? v : undefined; });
    expect(running.pid).toBeGreaterThan(0);
    await waitFor(async () => (await h.call("logs.history", { id: created.id })).some((l: { text: string }) => /Done \(/.test(l.text)));
    await expect(h.call("server.start", { id: created.id })).rejects.toMatchObject({ code: "ALREADY_RUNNING" });
    await expect(h.call("server.command", { id: created.id, command: "say a\nstop" })).rejects.toMatchObject({ code: "INVALID_COMMAND" });

    const players = await h.call("players.get", { id: created.id, refresh: true }) as { online: string[]; max?: number };
    expect(players).toMatchObject({ online: ["Alex"], max: 20 });
    const whitelisted = await h.call("players.action", { id: created.id, action: "whitelistAdd", player: "Bob" }) as { whitelist: Array<{ name: string }>; warning?: string };
    expect(whitelisted.warning).toBeUndefined();
    expect(whitelisted.whitelist.map((p) => p.name)).toEqual(["Bob"]);
    const opped = await h.call("players.action", { id: created.id, action: "op", player: "Alex" }) as { ops: Array<{ name: string; level?: number }> };
    expect(opped.ops).toEqual([expect.objectContaining({ name: "Alex", level: 4 })]);
    await expect(h.call("players.action", { id: created.id, action: "kick", player: "../bad" })).rejects.toMatchObject({ code: "INVALID_PLAYER" });

    const beforeProps = await h.call("properties.get", { id: created.id }) as { revision: string; entries: Array<{ key: string; value: string }> };
    expect(beforeProps.entries.find((e) => e.key === "motd")?.value).toContain("MC-Ops");
    const savedProps = await h.call("properties.save", { id: created.id, revision: beforeProps.revision, values: { motd: "Hello Ops", "max-players": "30" } }) as { revision: string; entries: Array<{ key: string; value: string }> };
    expect(savedProps.entries.find((e) => e.key === "motd")?.value).toBe("Hello Ops");
    expect(savedProps.revision).not.toBe(beforeProps.revision);
    await expect(h.call("properties.save", { id: created.id, revision: beforeProps.revision, values: { motd: "stale" } })).rejects.toMatchObject({ code: "PROPERTIES_CONFLICT" });
    const rawProps = await readFile(join(h.directory, "server.properties"), "utf8");
    expect(rawProps).toContain("# Generated by MC-Ops");
    expect(rawProps).toContain("motd=Hello Ops");
    expect(rawProps).toContain("max-players=30");

    const backup = await h.call("backups.create", { id: created.id, label: "开服首日" }) as { id: string; label: string; sha256: string; worldNames: string[] };
    expect(backup).toMatchObject({ label: "开服首日", worldNames: ["world"] });
    expect(backup.sha256).toMatch(/^[a-f0-9]{64}$/);
    const logTexts = (await h.call("logs.history", { id: created.id }) as Array<{ text: string }>).map((l) => l.text);
    expect(logTexts.some((t) => t.includes("save-off"))).toBe(true);
    expect(logTexts.some((t) => t.includes("save-on"))).toBe(true);
    expect((await h.events.filter((e) => "event" in e && e.event === "progress").map((e) => ("event" in e && e.event === "progress" ? e.data : null))).some((p) => p?.kind === "backup" && p.done && !p.error)).toBe(true);

    await h.call("instances.update", { id: created.id, patch: { backupIntervalHours: 6 } });
    const internal = h.daemon as unknown as {
      state: { instances: Array<{ id: string; lastScheduledBackupAt?: string }> };
      runBackupSchedule: () => Promise<void>;
    };
    const stateRecord = internal.state.instances.find((i) => i.id === created.id)!;
    stateRecord.lastScheduledBackupAt = new Date(Date.now() - 7 * 3_600_000).toISOString();
    await internal.runBackupSchedule();
    const scheduled = await h.call<Array<{ kind: string }>>("backups.list", { id: created.id });
    expect(scheduled.some((b) => b.kind === "scheduled")).toBe(true);

    await h.call("server.command", { id: created.id, command: "crash" });
    const crashed = await waitFor(async () => { const v = await h.get(created.id); return v.status === "crashed" ? v : undefined; });
    expect(crashed.exitCode).toBe(2);
    expect(crashed.lastError).toContain("意外退出");
    const stopped = await h.call<InstanceView>("server.stop", { id: created.id });
    expect(stopped.status).toBe("stopped");

    await writeFile(join(h.directory, "world", "level.dat"), "modified-after-backup");
    await writeFile(join(h.directory, "server.properties"), rawProps.replace("motd=Hello Ops", "motd=Damaged"));
    const restored = await h.call<{ ok: true }>("backups.restore", { id: created.id, backupId: backup.id });
    expect(restored.ok).toBe(true);
    expect(await readFile(join(h.directory, "world", "level.dat"), "utf8")).toBe("original-level");
    expect(await readFile(join(h.directory, "server.properties"), "utf8")).toContain("motd=Hello Ops");
    const backups = await h.call<Array<{ kind: string; label: string }>>("backups.list", { id: created.id });
    expect(backups.some((b) => b.kind === "pre-restore")).toBe(true);

    // 状态持久化：新后台对象只读磁盘清单，不继承旧进程的运行状态。
    await h.daemon.dispose();
    const reloaded = new Daemon({ dataDir: h.dataDir, providerImplementations: { paper: h.provider }, fetchImpl: h.fetchImpl, javaManager: h.fakeJavaManager, commandOverride: () => ({ command: process.execPath, args: [fakeJava] }) });
    await reloaded.init();
    daemons.push(reloaded);
    const list = await reloaded.request("instances.list", {}) as InstanceView[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: created.id, name: "测试生存服", status: "stopped", eulaAccepted: true });
    expect(list[0]?.install?.mcVersion).toBe("1.21.1");
  });

  it("auto-restarts a crash with backoff when opted in, and never revives a manual stop", async () => {
    const h = await makeHarness();
    const created = await h.call<InstanceView>("instances.create", { name: "自动重启", provider: "paper", mcVersion: "1.21.1", directory: h.directory, port: 25567, memoryMb: 1024 });
    await h.call("instances.install", { id: created.id });
    await h.call("instances.acceptEula", { id: created.id });
    await h.call("instances.update", { id: created.id, patch: { autoRestart: true } });
    await h.call("server.start", { id: created.id });
    await waitFor(async () => (await h.get(created.id)).status === "running");
    await h.call("server.command", { id: created.id, command: "crash" });
    await waitFor(async () => (await h.get(created.id)).status === "crashed");
    const restarted = await waitFor(async () => { const v = await h.get(created.id); return v.status === "running" ? v : undefined; }, 6000);
    expect(restarted.startedAt).toBeTruthy();
    const stopped = await h.call<InstanceView>("server.stop", { id: created.id });
    expect(stopped.status).toBe("stopped");
    await new Promise((r) => setTimeout(r, 2300));
    expect((await h.get(created.id)).status).toBe("stopped");
  });
});
