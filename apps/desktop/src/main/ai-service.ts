import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { safeStorage } from "electron";
import { generateModWithAi } from "@mcops/minecraft-modstudio";

interface AiConfigFile {
  baseUrl: string;
  model: string;
  encryptedKey?: string;
}

export class AiService {
  private readonly file: string;
  constructor(private readonly dataDir: string, private readonly daemonCall: (method: string, params: unknown) => Promise<unknown>) {
    this.file = join(dataDir, "ai-config.json");
  }

  async handle(method: string, params: unknown): Promise<unknown> {
    const input = (params ?? {}) as Record<string, unknown>;
    switch (method) {
      case "ai.settings.get": {
        const config = await this.read();
        return { baseUrl: config.baseUrl, model: config.model, hasKey: Boolean(config.encryptedKey), secureStorage: safeStorage.isEncryptionAvailable() };
      }
      case "ai.settings.set": {
        const baseUrl = String(input.baseUrl ?? "").trim().replace(/\/+$/, "");
        if (!/^https?:\/\//i.test(baseUrl)) throw new Error("AI 接口地址需要以 http:// 或 https:// 开头");
        const config = await this.read();
        const next: AiConfigFile = { baseUrl, model: String(input.model ?? "").trim(), ...(config.encryptedKey ? { encryptedKey: config.encryptedKey } : {}) };
        if (typeof input.apiKey === "string") {
          if (!input.apiKey.trim()) delete next.encryptedKey;
          else if (safeStorage.isEncryptionAvailable()) next.encryptedKey = safeStorage.encryptString(input.apiKey.trim()).toString("base64");
          else throw new Error("系统安全存储不可用，API Key 未保存");
        }
        await this.write(next);
        return { ok: true };
      }
      case "ai.generate": {
        const config = await this.read();
        let apiKey: string | undefined;
        if (config.encryptedKey) {
          if (!safeStorage.isEncryptionAvailable()) throw new Error("系统安全存储不可用，无法读取 AI Key");
          apiKey = safeStorage.decryptString(Buffer.from(config.encryptedKey, "base64"));
        }
        const project = await generateModWithAi({ baseUrl: config.baseUrl, model: config.model, ...(apiKey ? { apiKey } : {}) }, {
          modName: String(input.modName ?? ""),
          modId: String(input.modId ?? ""),
          packageName: String(input.packageName ?? ""),
          className: String(input.className ?? ""),
          mcVersion: String(input.mcVersion ?? ""),
          prompt: String(input.prompt ?? ""),
        });
        const projectsRoot = resolve(this.dataDir, "ai-projects");
        const projectDir = resolve(projectsRoot, `${String(input.modId ?? "mod").toLowerCase()}-${Date.now()}`);
        if (!projectDir.startsWith(projectsRoot + sep)) throw new Error("AI 项目目录不安全");
        for (const [relative, content] of Object.entries(project.files)) {
          const target = resolve(projectDir, relative);
          if (!target.startsWith(projectDir + sep)) throw new Error(`AI 返回了不安全路径：${relative}`);
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, content, "utf8");
        }
        return {
          summary: project.summary,
          projectDir,
          files: Object.keys(project.files),
          buildSupported: true,
          note: "已生成并保存 Fabric 项目源码。可以点击“Gradle 构建”；构建成功后需再次点击“确认安装到 Mods”。需要本机可用的 Gradle（或环境变量 MCOPS_GRADLE）。",
        };
      }
      case "ai.build": {
        const projectDir = this.projectDir(String(input.projectDir ?? ""));
        const java = await this.daemonCall("games.javaPath", { major: 21 }) as { path: string };
        const gradle = process.env.MCOPS_GRADLE?.trim() || (process.platform === "win32" ? "gradle.bat" : "gradle");
        const log: string[] = [];
        const result = await new Promise<{ code: number | null; error?: string }>((resolveRun) => {
          const child = spawn(gradle, ["build", "--no-daemon", "--console=plain", `-Dorg.gradle.java.home=${dirname(dirname(java.path))}`], { cwd: projectDir, windowsHide: true, shell: process.platform === "win32" });
          const collect = (chunk: Buffer) => { for (const line of chunk.toString("utf8").split(/\r?\n/)) { if (line.trim()) log.push(line.trim()); if (log.length > 160) log.shift(); } };
          child.stdout?.on("data", collect);
          child.stderr?.on("data", collect);
          child.once("error", (error) => resolveRun({ code: -1, error: `无法启动 Gradle：${error.message}。可设置环境变量 MCOPS_GRADLE 指向 gradle.bat` }));
          child.once("exit", (code) => resolveRun({ code }));
        });
        if (result.error || result.code !== 0) return { ok: false, log: `${result.error ? `${result.error}\n` : ""}${log.join("\n")}` };
        const libs = join(projectDir, "build", "libs");
        const outputs = (await readdir(libs)).filter((name) => name.endsWith(".jar") && !name.endsWith("-sources.jar") && !name.endsWith("-javadoc.jar"));
        if (!outputs.length) return { ok: false, log: `${log.join("\n")}\n构建成功但 build/libs 中没有模组 jar` };
        const jarPath = join(libs, outputs[0]!);
        return { ok: true, log: log.join("\n"), jarPath };
      }
      case "ai.installBuilt": {
        const projectDir = this.projectDir(String(input.projectDir ?? ""));
        const libs = join(projectDir, "build", "libs");
        const outputs = (await readdir(libs)).filter((name) => name.endsWith(".jar") && !name.endsWith("-sources.jar") && !name.endsWith("-javadoc.jar"));
        if (!outputs.length) throw new Error("没有找到已构建的模组 jar，请先执行构建");
        const jarPath = join(libs, outputs[0]!);
        await stat(jarPath);
        await this.daemonCall("games.mods.import", { id: String(input.id ?? ""), sourcePath: jarPath });
        return { ok: true, jarPath };
      }
      default:
        throw new Error(`未知 AI 操作：${method}`);
    }
  }

  private async read(): Promise<AiConfigFile> {
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as Partial<AiConfigFile>;
      return { baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : "http://127.0.0.1:11434/v1", model: typeof raw.model === "string" ? raw.model : "", ...(typeof raw.encryptedKey === "string" ? { encryptedKey: raw.encryptedKey } : {}) };
    } catch {
      return { baseUrl: "http://127.0.0.1:11434/v1", model: "" };
    }
  }
  private async write(value: AiConfigFile): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temp, this.file);
  }

  private projectDir(value: string): string {
    const root = resolve(this.dataDir, "ai-projects");
    const dir = resolve(value);
    if (!dir.startsWith(root + sep)) throw new Error("AI 项目目录不在允许范围内");
    return dir;
  }
}
