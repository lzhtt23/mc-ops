import type { GameLoader } from "@mcops/contracts";

export interface VersionRule {
  action: "allow" | "disallow";
  os?: { name?: string; arch?: string; version?: string };
  features?: Record<string, boolean>;
}

export type ArgumentValue = string | { rules?: VersionRule[]; value: string | string[] };

export interface DownloadArtifact {
  path?: string;
  sha1?: string;
  size?: number;
  url?: string;
}

export interface Library {
  name: string;
  downloads?: {
    artifact?: DownloadArtifact;
    classifiers?: Record<string, DownloadArtifact>;
  };
  natives?: Record<string, string>;
  rules?: VersionRule[];
  extract?: { exclude?: string[] };
  url?: string;
}

export interface VersionJson {
  id: string;
  type?: string;
  inheritsFrom?: string;
  mainClass?: string;
  assets?: string;
  assetIndex?: { id: string; sha1?: string; size?: number; url?: string; totalSize?: number };
  downloads?: { client?: DownloadArtifact; server?: DownloadArtifact };
  libraries?: Library[];
  javaVersion?: { component?: string; majorVersion: number };
  logging?: { client?: { argument?: string; file?: { id: string; sha1?: string; size?: number; url?: string } } };
  minecraftArguments?: string;
  arguments?: { game?: ArgumentValue[]; jvm?: ArgumentValue[] };
  releaseTime?: string;
  time?: string;
  complianceLevel?: number;
  jar?: string;
}

export interface ResolvedVersion {
  id: string;
  json: VersionJson;
  chain: VersionJson[];
  libraries: Library[];
  assetIndexId: string;
  assetIndex?: VersionJson["assetIndex"];
  mainClass: string;
  clientJarVersionId: string;
  javaMajor: number;
}

export interface LaunchProfile {
  name: string;
  uuid: string;
  accessToken: string;
  userType: string;
}

export type OfflineProfile = LaunchProfile & { accessToken: "0"; userType: "legacy" };

export interface LaunchOptions {
  rootDir: string;
  versionId: string;
  gameDir: string;
  javaPath: string;
  memoryMb: number;
  width: number;
  height: number;
  fullscreen: boolean;
  extraJvmArgs?: string;
  profile: LaunchProfile;
  server?: { host: string; port: number };
}

export interface LaunchPlan {
  command: string;
  args: string[];
  cwd: string;
  version: ResolvedVersion;
  classpath: string[];
  nativesDir: string;
}

export interface InstallRequest {
  mcVersion: string;
  loader: GameLoader;
  loaderVersion?: string;
  rootDir: string;
  javaPath?: string;
  signal?: AbortSignal;
  onProgress?: (phase: string, percent: number | undefined, message: string) => void;
  onLog?: (line: string) => void;
}

export interface InstalledVersion {
  versionId: string;
  versionJson: string;
  clientJar?: string;
  assetIndexId: string;
  javaMajor: number;
}

export interface ImportedVersionInfo {
  versionId: string;
  mcVersion: string;
  loader: string;
  loaderVersion?: string;
  versionJson: string;
  hasClientJar: boolean;
  missingLibraries: number;
  missingAssets: boolean;
  launchable: boolean;
}
