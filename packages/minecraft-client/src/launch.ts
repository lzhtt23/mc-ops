import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { LaunchOptions, LaunchPlan, Library, ResolvedVersion } from "./types";
import { resolveVersionChain } from "./mojang";
import {
  flattenArguments,
  libraryPathFromName,
  platformName,
  ruleAllows,
  safeRelativePath,
  splitExtraArgs,
  splitLegacyArgs,
  substitute,
} from "./util";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export function selectedLibraries(version: ResolvedVersion): Library[] {
  return version.libraries.filter((library) => ruleAllows(library.rules));
}

export function libraryArtifactPath(library: Library): string | null {
  return safeRelativePath(library.downloads?.artifact?.path ?? libraryPathFromName(library.name), "库文件路径");
}

export function nativeClassifier(library: Library): string | undefined {
  if (!library.natives) return undefined;
  return library.natives[platformName()]?.replace("${arch}", process.arch === "ia32" ? "32" : "64");
}

export async function buildLaunchPlan(rootDir: string, versionId: string, options: LaunchOptions): Promise<LaunchPlan> {
  const version = await resolveVersionChain(rootDir, versionId);
  const classpath: string[] = [];
  for (const library of selectedLibraries(version)) {
    if (library.natives) continue;
    const relative = libraryArtifactPath(library);
    if (!relative) continue;
    const path = join(rootDir, "libraries", relative);
    if (!(await exists(path))) throw new Error(`缺少库文件：${relative}`);
    classpath.push(path);
  }
  const clientJar = join(rootDir, "versions", version.clientJarVersionId, `${version.clientJarVersionId}.jar`);
  if (!(await exists(clientJar))) throw new Error(`缺少客户端 jar：versions/${version.clientJarVersionId}/${version.clientJarVersionId}.jar`);
  classpath.push(clientJar);
  const nativesDir = join(rootDir, "versions", versionId, "natives");
  await mkdir(nativesDir, { recursive: true });
  const features = {
    is_demo_user: false,
    has_custom_resolution: options.width > 0 && options.height > 0,
    has_quick_plays_support: false,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: Boolean(options.server),
    is_quick_play_realms: false,
  };
  const variables: Record<string, string> = {
    auth_player_name: options.profile.name,
    auth_uuid: options.profile.uuid,
    auth_access_token: options.profile.accessToken,
    auth_session: options.profile.accessToken,
    auth_xuid: "0",
    clientid: "mcops",
    user_type: options.profile.userType,
    user_properties: "{}",
    version_name: versionId,
    version_type: version.json.type ?? "release",
    game_directory: options.gameDir,
    assets_root: join(rootDir, "assets"),
    game_assets: join(rootDir, "assets", "virtual", "legacy"),
    assets_index_name: version.assetIndexId,
    natives_directory: nativesDir,
    library_directory: join(rootDir, "libraries"),
    launcher_name: "MC-Ops",
    launcher_version: "0.2.0",
    classpath: classpath.join(process.platform === "win32" ? ";" : ":"),
    classpath_separator: process.platform === "win32" ? ";" : ":",
    resolution_width: String(options.width),
    resolution_height: String(options.height),
  };
  const jvmValues = version.chain.flatMap((json) => flattenArguments(json.arguments?.jvm, features));
  const jvmArgs: string[] = [`-Xmx${options.memoryMb}m`, `-Xms${Math.min(options.memoryMb, 1024)}m`];
  if (jvmValues.length) {
    jvmArgs.push(...jvmValues.map((value) => substitute(value, variables)));
  } else {
    jvmArgs.push(
      `-Djava.library.path=${nativesDir}`,
      "-Dminecraft.launcher.brand=MC-Ops",
      "-Dminecraft.launcher.version=0.2.0",
      "-cp",
      variables.classpath ?? "",
    );
  }
  jvmArgs.push(...splitExtraArgs(options.extraJvmArgs ?? ""));
  const gameValues = version.json.arguments?.game
    ? version.chain.flatMap((json) => flattenArguments(json.arguments?.game, features))
    : splitLegacyArgs(version.json.minecraftArguments ?? "");
  const gameArgs = gameValues.map((value) => substitute(value, variables));
  if (options.fullscreen && !gameArgs.includes("--fullscreen")) gameArgs.push("--fullscreen");
  if (options.server) {
    gameArgs.push("--server", options.server.host, "--port", String(options.server.port));
  }
  return {
    command: options.javaPath,
    args: [...jvmArgs, version.mainClass, ...gameArgs],
    cwd: options.gameDir,
    version,
    classpath,
    nativesDir,
  };
}
