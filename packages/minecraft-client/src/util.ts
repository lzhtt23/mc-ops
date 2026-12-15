import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { OfflineProfile, VersionRule } from "./types";

export function offlineUuid(name: string): string {
  const bytes = createHash("md5").update(`OfflinePlayer:${name}`, "utf8").digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x30;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function offlineProfile(name: string): OfflineProfile {
  return { name, uuid: offlineUuid(name), accessToken: "0", userType: "legacy" };
}

export function platformName(): "windows" | "osx" | "linux" {
  return process.platform === "win32" ? "windows" : process.platform === "darwin" ? "osx" : "linux";
}

export function platformArch(): "x86" | "x86_64" | "arm64" {
  if (process.arch === "ia32") return "x86";
  if (process.arch === "arm64") return "arm64";
  return "x86_64";
}

export function ruleAllows(rules: VersionRule[] | undefined, features: Record<string, boolean> = {}): boolean {
  if (!rules?.length) return true;
  let allowed = false;
  for (const rule of rules) {
    const osMatch =
      !rule.os ||
      ((!rule.os.name || rule.os.name === platformName()) &&
        (!rule.os.arch || rule.os.arch === platformArch()));
    const featureMatch =
      !rule.features ||
      Object.entries(rule.features).every(([key, value]) => Boolean(features[key]) === value);
    if (osMatch && featureMatch) {
      if (rule.action === "allow") allowed = true;
      if (rule.action === "disallow") allowed = false;
    }
  }
  return allowed;
}

export function flattenArguments(values: unknown[] | undefined, features: Record<string, boolean> = {}): string[] {
  if (!values) return [];
  const out: string[] = [];
  for (const item of values) {
    if (typeof item === "string") {
      out.push(item);
    } else if (item && typeof item === "object" && "value" in item) {
      const entry = item as { rules?: VersionRule[]; value: string | string[] };
      if (ruleAllows(entry.rules, features)) out.push(...(Array.isArray(entry.value) ? entry.value : [entry.value]));
    }
  }
  return out;
}

export function substitute(value: string, variables: Record<string, string>): string {
  return value.replace(/\$\{([^}]+)\}/g, (whole, key: string) => variables[key] ?? whole);
}

export function splitLegacyArgs(value: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && i + 1 < value.length) current += value[++i]!;
      else current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        out.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) out.push(current);
  return out;
}

export function splitExtraArgs(value: string): string[] {
  return value.trim() ? splitLegacyArgs(value) : [];
}

export function libraryPathFromName(name: string): string {
  const [coords] = name.split("@");
  const [group, artifact, version, classifier] = coords!.split(":");
  if (!group || !artifact || !version) throw new Error(`无效的库坐标：${name}`);
  return `${group.replace(/\./g, "/")}/${artifact}/${version}/${artifact}-${version}${classifier ? `-${classifier}` : ""}.jar`;
}

export function safeRelativePath(value: string, label = "文件路径"): string {
  const normalized = value.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`${label}必须是相对路径`);
  }
  const parts = normalized.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new Error(`${label}包含不安全路径`);
  return normalized;
}

export async function sha1File(path: string): Promise<string> {
  const hash = createHash("sha1");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

export function safeSegment(value: string, label: string): string {
  if (!value || value === "." || value === ".." || /[\\/:*?"<>|\u0000-\u001f]/.test(value)) {
    throw new Error(`${label}包含不安全字符`);
  }
  return value;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
