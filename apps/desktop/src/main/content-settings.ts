import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { safeStorage } from "electron";

interface ContentConfig {
  curseForgeKey?: string;
}

export class ContentSettingsService {
  private readonly file: string;
  constructor(dataDir: string) {
    this.file = join(dataDir, "content-config.json");
  }

  async handle(method: string, params: unknown): Promise<unknown> {
    const input = (params ?? {}) as Record<string, unknown>;
    if (method === "content.settings.get") {
      return { hasCurseForgeKey: Boolean((await this.read()).curseForgeKey), secureStorage: safeStorage.isEncryptionAvailable() };
    }
    if (method === "content.settings.set") {
      const config = await this.read();
      if (typeof input.curseForgeKey === "string") {
        if (!input.curseForgeKey.trim()) delete config.curseForgeKey;
        else if (safeStorage.isEncryptionAvailable()) config.curseForgeKey = safeStorage.encryptString(input.curseForgeKey.trim()).toString("base64");
        else throw new Error("系统安全存储不可用，CurseForge 密钥未保存");
      }
      await this.write(config);
      return { ok: true };
    }
    throw new Error(`未知内容设置方法：${method}`);
  }

  async getCurseForgeKey(): Promise<string | undefined> {
    const config = await this.read();
    if (!config.curseForgeKey || !safeStorage.isEncryptionAvailable()) return undefined;
    try { return safeStorage.decryptString(Buffer.from(config.curseForgeKey, "base64")); }
    catch { return undefined; }
  }

  private async read(): Promise<ContentConfig> {
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as ContentConfig;
      return { ...(typeof raw.curseForgeKey === "string" ? { curseForgeKey: raw.curseForgeKey } : {}) };
    } catch { return {}; }
  }
  private async write(value: ContentConfig): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temp, this.file);
  }
}
