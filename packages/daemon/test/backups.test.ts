import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BackupManager } from "../src/backups";

const dirs: string[] = [];
async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mcops-backup-"));
  dirs.push(dir);
  return dir;
}
async function makeInstance(root: string) {
  const directory = join(root, "instance");
  await mkdir(join(directory, "world", "region"), { recursive: true });
  await writeFile(join(directory, "world", "level.dat"), "original-level");
  await writeFile(join(directory, "world", "region", "r.0.0.mca"), Buffer.alloc(2048, 7));
  await writeFile(join(directory, "server.properties"), "level-name=world\nserver-port=25565\nmotd=before\n");
  await writeFile(join(directory, "ops.json"), "[]\n");
  return { id: "instance-a", directory };
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("BackupManager", () => {
  it("creates a verified archive, releases quiesce hook, pins and prunes only eligible backups", async () => {
    const root = await tempRoot();
    const instance = await makeInstance(root);
    const manager = new BackupManager(join(root, "data"), { retention: 1, minFreeBytes: 0 });
    let released = 0;
    const first = await manager.create(instance, { label: "初始世界", pinned: true }, { beforeSnapshot: async () => () => { released++; } });
    expect(first.pinned).toBe(true);
    expect(first.kind).toBe("manual");
    expect(first.worldNames).toEqual(["world"]);
    expect(first.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(released).toBe(1);
    await manager.verifyArchive(instance.id, first.id);
    const second = await manager.create(instance, { label: "普通" });
    const third = await manager.create(instance, { label: "普通 2" });
    const list = await manager.list(instance.id);
    expect(list.map((b) => b.id)).toContain(first.id);
    expect(list.map((b) => b.id)).toContain(third.id);
    expect(list.map((b) => b.id)).not.toContain(second.id);
    const pinned = await manager.pin(instance.id, third.id, true);
    expect(pinned.pinned).toBe(true);
  });

  it("restores same-instance world and config and creates a pre-restore backup through the hook", async () => {
    const root = await tempRoot();
    const instance = await makeInstance(root);
    const manager = new BackupManager(join(root, "data"), { minFreeBytes: 0 });
    const backup = await manager.create(instance, { label: "好版本" });
    await writeFile(join(instance.directory, "world", "level.dat"), "corrupted-new-state");
    await writeFile(join(instance.directory, "server.properties"), "level-name=world\nserver-port=25565\nmotd=after\n");
    await writeFile(join(instance.directory, "world", "extra-new-file.txt"), "should remain or be replaced by swap of world");
    let preRestoreId = "";
    await manager.restore(instance, backup.id, {
      isStopped: () => true,
      createPreRestore: async () => {
        const info = await manager.create(instance, { kind: "pre-restore" });
        preRestoreId = info.id;
        return info;
      },
    });
    expect(await readFile(join(instance.directory, "world", "level.dat"), "utf8")).toBe("original-level");
    expect(await readFile(join(instance.directory, "server.properties"), "utf8")).toContain("motd=before");
    expect((await manager.list(instance.id)).some((b) => b.id === preRestoreId && b.kind === "pre-restore")).toBe(true);
  });

  it("rejects a running server, corrupt archive and refuses instances without world data", async () => {
    const root = await tempRoot();
    const instance = await makeInstance(root);
    const manager = new BackupManager(join(root, "data"), { minFreeBytes: 0 });
    const backup = await manager.create(instance);
    await expect(manager.restore(instance, backup.id, { isStopped: () => false })).rejects.toMatchObject({ code: "SERVER_RUNNING" });
    await writeFile(join(root, "data", "backups", instance.id, backup.fileName), "tampered");
    await expect(manager.restore(instance, backup.id, { isStopped: () => true })).rejects.toMatchObject({ code: "BACKUP_CORRUPT" });
    await rm(join(instance.directory, "world"), { recursive: true, force: true });
    await expect(manager.create(instance)).rejects.toMatchObject({ code: "BACKUP_NO_WORLD" });
  });
});
