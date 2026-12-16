import { z } from "zod";

export const PROVIDERS = ["vanilla", "paper"] as const;
export const providerSchema = z.enum(PROVIDERS);
export type ProviderId = z.infer<typeof providerSchema>;

export const instanceStatusSchema = z.enum(["stopped", "starting", "running", "stopping", "crashed"]);
export type InstanceStatus = z.infer<typeof instanceStatusSchema>;

export interface VersionInfo {
  provider: ProviderId;
  version: string;
  javaMajor: number;
  stable: boolean;
}

export interface ServerInstall {
  provider: ProviderId;
  mcVersion: string;
  jarName: string;
  jarSha256: string;
  javaMajor: number;
  installedAt: string;
}

export interface JavaInstall {
  path: string;
  major: number;
  source: "system" | "managed";
  vendor?: string;
}

export interface InstanceRecord {
  id: string;
  name: string;
  provider: ProviderId;
  mcVersion: string;
  directory: string;
  port: number;
  memoryMb: number;
  minMemoryMb: number;
  allowLan: boolean;
  autoRestart: boolean;
  backupIntervalHours?: number;
  lastScheduledBackupAt?: string;
  eulaAccepted: boolean;
  install: ServerInstall | null;
  java: JavaInstall | null;
  createdAt: string;
  updatedAt: string;
}

export interface InstanceView extends InstanceRecord {
  status: InstanceStatus;
  installing?: boolean;
  pid?: number;
  startedAt?: string;
  exitCode?: number | null;
  exitReason?: string;
  lastError?: string;
  playersOnline?: number;
  playersMax?: number;
}

export interface LogLine {
  seq: number;
  ts: string;
  stream: "stdout" | "stderr" | "system";
  text: string;
}

export interface OperationProgress {
  instanceId: string;
  kind: "install" | "java" | "backup" | "restore" | "start" | "stop";
  phase: string;
  percent?: number;
  message: string;
  done?: boolean;
  error?: string;
}

export interface PlayerRecord {
  name: string;
  uuid?: string;
  level?: number;
  role?: string;
}

export interface PlayersView {
  online: string[];
  max?: number;
  ops: PlayerRecord[];
  whitelist: PlayerRecord[];
  banned: PlayerRecord[];
  confirmedAt: string;
  warning?: string;
}

export type PlayerAction = "list" | "op" | "deop" | "whitelistAdd" | "whitelistRemove" | "kick" | "ban" | "pardon";

export interface PropertyEntry {
  key: string;
  value: string;
  type: "boolean" | "number" | "string";
  label: string;
  help: string;
  restartRequired: boolean;
  advanced?: boolean;
  options?: string[];
  min?: number;
  max?: number;
}

export interface PropertiesDocument {
  revision: string;
  entries: PropertyEntry[];
  unknownKeys: string[];
}

export interface BackupInfo {
  id: string;
  instanceId: string;
  label: string;
  fileName: string;
  size: number;
  sha256: string;
  createdAt: string;
  pinned: boolean;
  kind: "manual" | "scheduled" | "pre-restore";
  worldNames: string[];
}

export interface CreateInstanceInput {
  name: string;
  provider: ProviderId;
  mcVersion: string;
  directory: string;
  port: number;
  memoryMb: number;
  minMemoryMb?: number;
  allowLan?: boolean;
}

export const createInstanceSchema = z.object({
  name: z.string().trim().min(1).max(40),
  provider: providerSchema,
  mcVersion: z.string().regex(/^\d+(\.\d+){1,3}$/),
  directory: z.string().min(3).max(400),
  port: z.number().int().min(1).max(65535),
  memoryMb: z.number().int().min(512).max(131072),
  minMemoryMb: z.number().int().min(128).max(131072).optional(),
  allowLan: z.boolean().optional(),
});

export interface DaemonInfo {
  version: string;
  pid: number;
  dataDir: string;
}

export const GAME_LOADERS = ["vanilla", "fabric", "quilt", "forge", "neoforge"] as const;
export type GameLoader = (typeof GAME_LOADERS)[number];
export type GameInstanceStatus = "not_installed" | "installing" | "ready" | "running" | "error";

export interface GameAccount {
  id: string;
  type: "offline";
  name: string;
  uuid: string;
  createdAt: string;
}

export interface ClientVersionInfo {
  id: string;
  type: "release" | "snapshot" | "old_beta" | "old_alpha";
  releaseTime: string;
}

export type ContentKind = "mod" | "resourcepack" | "shader";
export interface ContentProject {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl: string | null;
  author: string;
  downloads: number;
  follows: number;
  categories: string[];
  projectType: ContentKind;
}
export interface ContentVersionOption {
  id: string;
  name: string;
  versionNumber: string;
  versionType: string;
  datePublished: string;
  downloads: number;
  fileName: string;
  fileSize: number;
  gameVersions: string[];
  loaders: string[];
  dependencies: Array<{ projectId?: string; versionId?: string; type: string }>;
}
export interface ContentFile {
  fileName: string;
  size: number;
  modifiedAt: string;
}
export interface McmodResource {
  title: string;
  url: string;
  summary: string;
  snapshotAt?: string;
  iconUrl?: string;
}
export interface TextureView {
  uuid: string;
  name: string;
  skin?: { url: string; variant: string; dataUrl: string };
  cape?: { url: string; dataUrl: string };
}

export interface GameInstallInfo {
  versionId: string;
  versionJson: string;
  clientJar?: string;
  assetIndex?: string;
  installedAt: string;
  javaMajor: number;
}

export interface GameInstanceRecord {
  id: string;
  name: string;
  source: "managed" | "imported";
  rootDir: string;
  versionId: string;
  mcVersion: string;
  loader: GameLoader | string;
  loaderVersion?: string;
  gameDir: string;
  javaPath?: string;
  javaMajor: number;
  memoryMb: number;
  minMemoryMb: number;
  width: number;
  height: number;
  fullscreen: boolean;
  extraJvmArgs: string;
  install: GameInstallInfo | null;
  createdAt: string;
  updatedAt: string;
  lastPlayedAt?: string;
}

export interface GameDiagnostic {
  category: string;
  title: string;
  detail: string;
  suggestions: string[];
}

export interface GameInstanceView extends GameInstanceRecord {
  status: GameInstanceStatus;
  installing?: boolean;
  pid?: number;
  lastError?: string;
  sessionStartedAt?: string;
  diagnostic?: GameDiagnostic;
}

export interface GameSession {
  instanceId: string;
  accountId: string;
  pid?: number;
  status: "launching" | "running" | "exited" | "crashed";
  startedAt: string;
  endedAt?: string;
  exitCode?: number | null;
  lastError?: string;
}

export interface GameProgress {
  instanceId: string;
  kind: "install" | "repair" | "launch";
  phase: string;
  percent?: number;
  message: string;
  done?: boolean;
  error?: string;
}

export interface ImportCandidate {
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

export interface ModEntry {
  fileName: string;
  size: number;
  modifiedAt: string;
  enabled: boolean;
  sha1: string;
}

export interface InstallGameInput {
  name: string;
  mcVersion: string;
  loader: GameLoader;
  loaderVersion?: string;
  directory?: string;
  memoryMb?: number;
}

export interface RpcRequests {
  "auth.status": { params: Record<string, never>; result: { clientIdConfigured: boolean; clientId: string; secureStorage: boolean; account: { profile: { id: string; name: string; skins?: Array<{ id: string; state: string; url: string; variant?: string }>; capes?: Array<{ id: string; state: string; url: string; alias?: string }> }; expiresAt: number } | null } };
  "auth.setClientId": { params: { clientId: string }; result: { ok: true } };
  "auth.begin": { params: Record<string, never>; result: { userCode: string; verificationUri: string; interval: number; message: string } };
  "auth.beginBrowser": { params: Record<string, never>; result: { profile: { id: string; name: string }; expiresAt: number } };
  "auth.poll": { params: Record<string, never>; result: { status: "pending" | "slow_down" | "expired" | "authorized"; interval?: number } };
  "auth.logout": { params: Record<string, never>; result: { ok: true } };
  "auth.textures.lookup": { params: { query: string }; result: TextureView };
  "auth.skin.upload": { params: { filePath?: string; dataUrl?: string; variant: "classic" | "slim" }; result: { ok: true } };
  "auth.skin.reset": { params: Record<string, never>; result: { ok: true } };
  "auth.cape.set": { params: { capeId: string | null }; result: { ok: true } };
  "ai.settings.get": { params: Record<string, never>; result: { baseUrl: string; model: string; hasKey: boolean; secureStorage: boolean } };
  "ai.settings.set": { params: { baseUrl: string; model: string; apiKey?: string }; result: { ok: true } };
  "ai.generate": { params: { modName: string; modId: string; packageName: string; className: string; mcVersion: string; prompt: string }; result: { summary: string; projectDir: string; files: string[]; buildSupported: boolean; note: string } };
  "ai.build": { params: { projectDir: string }; result: { ok: boolean; log: string; jarPath?: string } };
  "ai.installBuilt": { params: { projectDir: string; id: string }; result: { ok: true; jarPath: string } };
  "games.javaPath": { params: { major: number }; result: { path: string; version: string } };
  "system.hello": { params: Record<string, never>; result: DaemonInfo };
  "instances.list": { params: Record<string, never>; result: InstanceView[] };
  "instances.create": { params: CreateInstanceInput; result: InstanceView };
  "instances.delete": { params: { id: string; deleteFiles: boolean; deleteBackups: boolean }; result: { ok: true } };
  "instances.update": { params: { id: string; patch: Partial<Pick<InstanceRecord, "name" | "autoRestart" | "allowLan" | "port" | "memoryMb" | "backupIntervalHours">> }; result: InstanceView };
  "instances.acceptEula": { params: { id: string }; result: InstanceView };
  "instances.install": { params: { id: string }; result: InstanceView };
  "instances.cancelInstall": { params: { id: string }; result: { ok: true } };
  "catalog.versions": { params: { provider: ProviderId }; result: VersionInfo[] };
  "server.start": { params: { id: string }; result: InstanceView };
  "server.stop": { params: { id: string }; result: InstanceView };
  "server.restart": { params: { id: string }; result: InstanceView };
  "server.command": { params: { id: string; command: string }; result: { ok: true } };
  "logs.history": { params: { id: string; limit?: number }; result: LogLine[] };
  "logs.clear": { params: { id: string }; result: { ok: true } };
  "players.get": { params: { id: string; refresh?: boolean }; result: PlayersView };
  "players.action": { params: { id: string; action: PlayerAction; player?: string }; result: PlayersView };
  "properties.get": { params: { id: string }; result: PropertiesDocument };
  "properties.save": { params: { id: string; revision: string; values: Record<string, string> }; result: PropertiesDocument };
  "backups.list": { params: { id: string }; result: BackupInfo[] };
  "backups.create": { params: { id: string; label?: string; pinned?: boolean; kind?: BackupInfo["kind"] }; result: BackupInfo };
  "backups.restore": { params: { id: string; backupId: string }; result: { ok: true } };
  "backups.delete": { params: { id: string; backupId: string }; result: { ok: true } };
  "backups.pin": { params: { id: string; backupId: string; pinned: boolean }; result: BackupInfo };
  "games.catalog": { params: { includeSnapshots?: boolean }; result: ClientVersionInfo[] };
  "games.loaders": { params: { mcVersion: string; loader: "fabric" | "quilt" | "forge" | "neoforge" }; result: Array<{ version: string; stable: boolean }> };
  "games.instances.list": { params: Record<string, never>; result: GameInstanceView[] };
  "games.install": { params: InstallGameInput; result: GameInstanceView };
  "games.cancelInstall": { params: { id: string }; result: { ok: true } };
  "games.instances.update": { params: { id: string; patch: Partial<Pick<GameInstanceRecord, "name" | "memoryMb" | "width" | "height" | "fullscreen" | "extraJvmArgs" | "javaPath">> }; result: GameInstanceView };
  "games.instances.delete": { params: { id: string; deleteFiles?: boolean }; result: { ok: true } };
  "games.repair": { params: { id: string }; result: GameInstanceView };
  "games.importScan": { params: { root: string }; result: ImportCandidate[] };
  "games.importCommit": { params: { root: string; versionId: string; name?: string; copy?: boolean }; result: GameInstanceView };
  "games.accounts.list": { params: Record<string, never>; result: GameAccount[] };
  "games.accounts.addOffline": { params: { name: string }; result: GameAccount };
  "games.accounts.remove": { params: { id: string }; result: { ok: true } };
  "games.launch": { params: { id: string; accountId: string; server?: { host: string; port: number } }; result: GameSession };
  "games.launchMicrosoft": { params: { id: string; server?: { host: string; port: number } }; result: GameSession };
  "games.stop": { params: { id: string }; result: { ok: true } };
  "games.logs.history": { params: { id: string; limit?: number }; result: LogLine[] };
  "games.mods.list": { params: { id: string }; result: ModEntry[] };
  "games.mods.setEnabled": { params: { id: string; fileName: string; enabled: boolean }; result: ModEntry[] };
  "games.mods.import": { params: { id: string; sourcePath: string }; result: ModEntry[] };
  "games.mods.remove": { params: { id: string; fileName: string }; result: ModEntry[] };
  "games.content.search": { params: { query: string; kind: ContentKind; mcVersion: string; loader?: string; limit?: number; offset?: number; source?: "modrinth" | "curseforge" }; result: ContentProject[] };
  "games.content.versions": { params: { projectId: string; kind: ContentKind; mcVersion: string; loader?: string }; result: ContentVersionOption[] };
  "games.content.install": { params: { id: string; kind: ContentKind; projectId: string; versionId?: string; source?: "modrinth" | "curseforge" }; result: ContentFile[] };
  "games.content.list": { params: { id: string; kind: ContentKind }; result: ContentFile[] };
  "games.content.capabilities": { params: { id: string; kind: ContentKind }; result: { supported: boolean; reason: string } };
  "content.mcmod.search": { params: { query: string; limit?: number }; result: McmodResource[] };
  "content.settings.get": { params: Record<string, never>; result: { hasCurseForgeKey: boolean; secureStorage: boolean } };
  "content.settings.set": { params: { curseForgeKey?: string }; result: { ok: true } };
}

export type RpcMethod = keyof RpcRequests;
export type RpcParams<M extends RpcMethod> = RpcRequests[M]["params"];
export type RpcResult<M extends RpcMethod> = RpcRequests[M]["result"];

export interface DaemonPush {
  instance: InstanceView;
}

export interface DaemonLogPush {
  id: string;
  lines: LogLine[];
}

export interface GameInstancePush {
  instance: GameInstanceView;
}

export interface GameLogPush {
  id: string;
  lines: LogLine[];
}

export interface GameSessionPush {
  session: GameSession;
}

export interface RpcErrorPayload {
  code: string;
  message: string;
}

export type DaemonMessage =
  | { id: number; result: unknown }
  | { id: number; error: RpcErrorPayload }
  | { event: "instance"; data: DaemonPush }
  | { event: "log"; data: DaemonLogPush }
  | { event: "progress"; data: OperationProgress }
  | { event: "game.instance"; data: GameInstancePush }
  | { event: "game.session"; data: GameSessionPush }
  | { event: "game.log"; data: GameLogPush }
  | { event: "game.progress"; data: GameProgress };

export const DEFAULT_MIN_MEMORY_MB = 512;
export const MANAGED_JAVA_MAJOR = 21;
