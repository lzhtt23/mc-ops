export interface AiProviderConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface ModRequest {
  modName: string;
  modId: string;
  packageName: string;
  className: string;
  mcVersion: string;
  prompt: string;
}

export interface GeneratedProject {
  summary: string;
  packageName: string;
  className: string;
  mainSource: string;
  files: Record<string, string>;
}

export function validateModId(value: string): string {
  const id = value.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(id)) throw new Error("Mod ID 需要以小写字母开头，只含小写字母、数字、下划线，长度 2–40");
  return id;
}

export function validateJavaIdentifier(value: string, label: string): string {
  const id = value.trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$]{0,49}$/.test(id)) throw new Error(`${label}不是合法的 Java 标识符`);
  return id;
}

export function validatePackageName(value: string): string {
  const parts = value.trim().split(".");
  if (parts.length < 2 || parts.some((part) => !/^[a-z_][a-z0-9_]*$/.test(part))) throw new Error("Java 包名需要是小写点分标识符，例如 com.example.mymod");
  return parts.join(".");
}

export function extractJsonObject(text: string): Record<string, unknown> {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  const candidate = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  let value: unknown;
  try { value = JSON.parse(candidate); } catch { throw new Error("AI 返回内容不是有效 JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("AI 返回内容需要是 JSON 对象");
  return value as Record<string, unknown>;
}

export interface FabricToolchain {
  loaderVersion: string;
  yarnMappings: string;
  fabricApiVersion: string;
}

export async function resolveFabricToolchain(mcVersion: string, fetchImpl: typeof fetch = fetch): Promise<FabricToolchain> {
  const headers = { "user-agent": "MC-Ops/0.3.0 (local mod studio)" };
  const yarnResponse = await fetchImpl(`https://meta.fabricmc.net/v2/versions/yarn/${encodeURIComponent(mcVersion)}`, { headers });
  if (!yarnResponse.ok) throw new Error(`没有找到 Minecraft ${mcVersion} 的 Yarn 映射`);
  const yarn = await yarnResponse.json() as Array<{ version: string }>;
  const loaderResponse = await fetchImpl(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`, { headers });
  if (!loaderResponse.ok) throw new Error(`没有找到 Minecraft ${mcVersion} 的 Fabric Loader`);
  const loaders = await loaderResponse.json() as Array<{ loader?: { version?: string; stable?: boolean } }>;
  const apiResponse = await fetchImpl(`https://api.modrinth.com/v2/project/P7dR8mSH/version?game_versions=${encodeURIComponent(JSON.stringify([mcVersion]))}&loaders=${encodeURIComponent(JSON.stringify(["fabric"]))}`, { headers });
  if (!apiResponse.ok) throw new Error("无法读取 Fabric API 版本目录");
  const apiVersions = await apiResponse.json() as Array<{ version_number?: string }>;
  const loaderVersion = loaders.find((item) => item.loader?.stable)?.loader?.version ?? loaders[0]?.loader?.version;
  const yarnMappings = yarn[0]?.version;
  const fabricApiVersion = apiVersions[0]?.version_number;
  if (!loaderVersion || !yarnMappings || !fabricApiVersion) throw new Error(`Minecraft ${mcVersion} 的 Fabric 工具链不完整`);
  return { loaderVersion, yarnMappings, fabricApiVersion };
}

export function fabricTemplate(input: Pick<ModRequest, "modName" | "modId" | "packageName" | "className" | "mcVersion">, mainSource?: string, toolchain: FabricToolchain = { loaderVersion: "0.16.14", yarnMappings: `${input.mcVersion}+build.1`, fabricApiVersion: `0.115.0+${input.mcVersion}` }): Record<string, string> {
  const modId = validateModId(input.modId);
  const packageName = validatePackageName(input.packageName);
  const className = validateJavaIdentifier(input.className, "主类名");
  const modName = input.modName.trim().slice(0, 80) || modId;
  const mcVersion = input.mcVersion.trim();
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(mcVersion)) throw new Error("Minecraft 版本格式不正确");
  const java = mainSource?.trim() || `package ${packageName};\n\nimport net.fabricmc.api.ModInitializer;\nimport org.slf4j.Logger;\nimport org.slf4j.LoggerFactory;\n\npublic class ${className} implements ModInitializer {\n    public static final String MOD_ID = "${modId}";\n    public static final Logger LOGGER = LoggerFactory.getLogger(MOD_ID);\n\n    @Override\n    public void onInitialize() {\n        LOGGER.info("{} initialized", MOD_ID);\n    }\n}\n`;
  if (!java.includes("package ") || !java.includes("class ")) throw new Error("AI 主类源码缺少 package 或 class 声明");
  const path = `${packageName.replace(/\./g, "/")}/${className}.java`;
  return {
    "gradle.properties": `org.gradle.jvmargs=-Xmx2G\norg.gradle.parallel=true\nminecraft_version=${mcVersion}\nloader_version=${toolchain.loaderVersion}\nyarn_mappings=${toolchain.yarnMappings}\nfabric_version=${toolchain.fabricApiVersion}\nmod_version=1.0.0\nmaven_group=${packageName.split(".").slice(0, 3).join(".")}\narchives_base_name=${modId}\n`,
    "settings.gradle": `pluginManagement {\n    repositories {\n        maven { name = "Fabric"; url = "https://maven.fabricmc.net/" }\n        mavenCentral()\n        gradlePluginPortal()\n    }\n}\nrootProject.name = "${modId}"\n`,
    "build.gradle": `plugins {\n    id "fabric-loom" version "1.7.4"\n    id "maven-publish"\n}\nversion = project.mod_version\ngroup = project.maven_group\nbase { archivesName = project.archives_base_name }\nrepositories { mavenCentral() }\ndependencies {\n    minecraft "com.mojang:minecraft:\${project.minecraft_version}"\n    mappings "net.fabricmc:yarn:\${project.yarn_mappings}:v2"\n    modImplementation "net.fabricmc:fabric-loader:\${project.loader_version}"\n    modImplementation "net.fabricmc.fabric-api:fabric-api:\${project.fabric_version}"\n}\njava { toolchain { languageVersion = JavaLanguageVersion.of(21) } }\n`,
    "src/main/resources/fabric.mod.json": JSON.stringify({
      schemaVersion: 1,
      id: modId,
      version: "1.0.0",
      name: modName,
      environment: "*",
      entrypoints: { main: [`${packageName}.${className}`] },
      depends: { fabricloader: ">=0.16.0", minecraft: `~${mcVersion}`, "fabric-api": "*" },
    }, null, 2) + "\n",
    [`src/main/java/${path}`]: java.endsWith("\n") ? java : `${java}\n`,
    [`src/main/resources/assets/${modId}/lang/en_us.json`]: JSON.stringify({ [`itemGroup.${modId}.main`]: modName }, null, 2) + "\n",
  };
}

export async function generateModWithAi(config: AiProviderConfig, request: ModRequest, fetchImpl: typeof fetch = fetch): Promise<GeneratedProject> {
  const base = config.baseUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) throw new Error("AI 接口地址需要以 http:// 或 https:// 开头");
  if (!config.model.trim()) throw new Error("请先配置 AI 模型");
  if (!request.prompt.trim()) throw new Error("请描述你想制作的模组功能");
  const modId = validateModId(request.modId);
  const packageName = validatePackageName(request.packageName);
  const className = validateJavaIdentifier(request.className, "主类名");
  const mcVersion = request.mcVersion.trim();
  const system = [
    "你是 Minecraft Fabric 模组开发助手。只输出一个 JSON 对象，不要输出 Markdown。",
    "JSON 结构: {\"summary\":\"中文简述\",\"mainSource\":\"完整的 Java 主类源码\"}。",
    `主类必须是 package ${packageName}; 并且 public class ${className} implements ModInitializer。`,
    `目标 Minecraft ${mcVersion}，使用 Fabric Loader 0.16.x、Fabric API 与 Yarn 映射。`,
    "只使用 Fabric API 和原版 Minecraft API；不要引用不存在的类。",
    "如果需求超出单一入口类的能力，请用注释明确说明需要后续拆分，并给出可以编译的最小实现。",
  ].join("\n");
  let response: Response;
  try {
    response = await fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify({
        model: config.model.trim(),
        temperature: 0.2,
        messages: [
          { role: "system", content: system },
          { role: "user", content: `模组名称：${request.modName}\nMod ID：${modId}\n需求：${request.prompt}` },
        ],
      }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (error) {
    throw new Error(`无法连接 AI 服务：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new Error(`AI 服务返回 HTTP ${response.status}：${(await response.text()).slice(0, 300)}`);
  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("AI 服务没有返回生成内容");
  const parsed = extractJsonObject(content);
  const mainSource = typeof parsed.mainSource === "string" ? parsed.mainSource.trim() : "";
  if (!mainSource) throw new Error("AI 没有返回 mainSource");
  const toolchain = await resolveFabricToolchain(mcVersion, fetchImpl);
  const files = fabricTemplate({ ...request, modId, packageName, className, mcVersion }, mainSource, toolchain);
  const summary = typeof parsed.summary === "string" ? parsed.summary : "AI 已生成 Fabric 模组源码";
  return { summary, packageName, className, mainSource, files: { ...files, "AI-SUMMARY.txt": `${summary}\n\n需求：${request.prompt}\n` } };
}
