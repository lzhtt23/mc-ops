import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { safeStorage } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { AuthError, MicrosoftAuth, lookupMinecraftTextures, resetMinecraftSkin, setMinecraftCape, uploadMinecraftSkin, type AuthStore, type DeviceCode, type PollResult, type StoredAuth, type TextureProfile } from "@mcops/minecraft-auth";

interface AuthFile {
  clientId: string;
  encrypted?: string;
}

class EncryptedStore implements AuthStore {
  private cached: StoredAuth | null | undefined;
  private clientId = "";
  constructor(private readonly file: string) {}

  async readSettings(): Promise<AuthFile> {
    try {
      const value = JSON.parse(await readFile(this.file, "utf8")) as Partial<AuthFile>;
      this.clientId = typeof value.clientId === "string" ? value.clientId : "";
      return { clientId: this.clientId, encrypted: typeof value.encrypted === "string" ? value.encrypted : undefined };
    } catch {
      return { clientId: "" };
    }
  }

  async setClientId(clientId: string): Promise<void> {
    this.clientId = clientId;
    this.cached = null;
    await this.write({ clientId });
  }

  async load(): Promise<StoredAuth | null> {
    if (this.cached !== undefined) return this.cached;
    const file = await this.readSettings();
    if (!file.encrypted || !safeStorage.isEncryptionAvailable()) return (this.cached = null);
    try {
      const text = safeStorage.decryptString(Buffer.from(file.encrypted, "base64"));
      this.cached = JSON.parse(text) as StoredAuth;
    } catch {
      this.cached = null;
    }
    return this.cached;
  }

  async save(value: StoredAuth): Promise<void> {
    if (!safeStorage.isEncryptionAvailable()) throw new AuthError("系统安全存储不可用，无法保存登录令牌", "SECURE_STORAGE_UNAVAILABLE");
    const encrypted = safeStorage.encryptString(JSON.stringify(value)).toString("base64");
    this.cached = value;
    await this.write({ clientId: this.clientId, encrypted });
  }

  async clear(): Promise<void> {
    this.cached = null;
    await this.write({ clientId: this.clientId });
  }

  private async write(value: AuthFile): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temp, this.file);
  }
}

export class AuthService {
  private readonly store: EncryptedStore;
  private auth: MicrosoftAuth | null = null;
  private clientId = "";
  private browserFlow?: { auth: MicrosoftAuth; redirectUri: string; state: string; verifier: string };

  constructor(dataDir: string) {
    this.store = new EncryptedStore(join(dataDir, "auth.json"));
  }

  async initialize(): Promise<void> {
    const settings = await this.store.readSettings();
    this.clientId = settings.clientId;
  }

  async getOnlineSession(): Promise<{ profile: { id: string; name: string }; accessToken: string }> {
    const account = await this.requireAccount();
    return { profile: { id: account.profile.id, name: account.profile.name }, accessToken: account.accessToken };
  }

  async prepareBrowserLogin(): Promise<{ url: string; redirectUri: string }> {
    await this.initialize();
    if (!this.clientId) throw new AuthError("请先填写 Azure 公共客户端 ID", "CLIENT_ID_REQUIRED");
    const redirectUri = "https://login.live.com/oauth20_desktop.srf";
    const auth = new MicrosoftAuth({ clientId: this.clientId, store: this.store });
    const state = randomBytes(24).toString("base64url");
    const verifier = randomBytes(64).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    this.browserFlow = { auth, redirectUri, state, verifier };
    return { url: auth.getAuthorizationUrl(redirectUri, state, challenge), redirectUri };
  }

  async completeBrowserLogin(callbackUrl: string): Promise<{ profile: { id: string; name: string }; expiresAt: number }> {
    const flow = this.browserFlow;
    if (!flow) throw new AuthError("没有进行中的浏览器登录", "NO_BROWSER_FLOW");
    const params = new URL(callbackUrl).searchParams;
    if (params.get("state") !== flow.state) throw new AuthError("OAuth state 校验失败", "OAUTH_STATE_MISMATCH");
    const error = params.get("error");
    if (error) {
      this.browserFlow = undefined;
      throw new AuthError(params.get("error_description") ?? `微软登录失败：${error}`, error.toUpperCase());
    }
    const code = params.get("code");
    if (!code) return Promise.reject(new AuthError("回调中没有授权码", "OAUTH_NO_CODE"));
    this.browserFlow = undefined;
    const account = await flow.auth.loginWithAuthorizationCode(code, flow.redirectUri, flow.verifier);
    return { profile: { id: account.profile.id, name: account.profile.name }, expiresAt: account.expiresAt };
  }

  async handle(method: string, params: unknown): Promise<unknown> {
    const input = (params ?? {}) as Record<string, unknown>;
    switch (method) {
      case "auth.status": {
        await this.initialize();
        let account: StoredAuth | null = null;
        try { account = await this.store.load(); } catch { account = null; }
        return {
          clientIdConfigured: Boolean(this.clientId),
          clientId: this.clientId,
          secureStorage: safeStorage.isEncryptionAvailable(),
          account: account ? { profile: account.profile, expiresAt: account.expiresAt } : null,
        };
      }
      case "auth.setClientId": {
        const clientId = String(input.clientId ?? "").trim();
        if (!/^[0-9a-f-]{36}$/i.test(clientId)) throw new AuthError("Azure 客户端 ID 应为 36 位 GUID", "INVALID_CLIENT_ID");
        await this.store.setClientId(clientId);
        this.clientId = clientId;
        this.auth = null;
        return { ok: true };
      }
      case "auth.begin": {
        await this.initialize();
        if (!this.clientId) throw new AuthError("请先填写 Azure 公共客户端 ID", "CLIENT_ID_REQUIRED");
        this.auth = new MicrosoftAuth({ clientId: this.clientId, store: this.store });
        const device: DeviceCode = await this.auth.beginDeviceCode();
        return device;
      }
      case "auth.poll": {
        if (!this.auth) throw new AuthError("没有进行中的登录", "NO_LOGIN");
        const result: PollResult = await this.auth.pollDeviceCode();
        return result;
      }
      case "auth.restore": {
        await this.initialize();
        if (!this.clientId) return null;
        this.auth = new MicrosoftAuth({ clientId: this.clientId, store: this.store });
        return await this.auth.restore();
      }
      case "auth.logout":
        await this.auth?.logout();
        this.auth = null;
        return { ok: true };
      case "auth.textures.lookup": {
        const profile = await lookupMinecraftTextures(String(input.query ?? ""));
        return await this.textureView(profile);
      }
      case "auth.skin.upload": {
        const variant = input.variant === "slim" ? "slim" : "classic";
        let bytes: Buffer;
        if (typeof input.dataUrl === "string") {
          const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(input.dataUrl);
          if (!match) throw new AuthError("皮肤数据必须是 PNG Data URL", "INVALID_SKIN_FILE");
          bytes = Buffer.from(match[1]!, "base64");
        } else {
          bytes = await readFile(String(input.filePath ?? ""));
        }
        if (bytes.length < 24 || bytes.length > 1_048_576 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new AuthError("皮肤文件必须是 PNG", "INVALID_SKIN_FILE");
        const width = bytes.readUInt32BE(16);
        const height = bytes.readUInt32BE(20);
        if (width !== 64 || (height !== 64 && height !== 32)) throw new AuthError("皮肤 PNG 需要为 64×64 或 64×32", "INVALID_SKIN_SIZE");
        const account = await this.requireAccount();
        await uploadMinecraftSkin(account.accessToken, bytes, variant);
        await this.syncProfile(account);
        return { ok: true };
      }
      case "auth.skin.reset": {
        const account = await this.requireAccount();
        await resetMinecraftSkin(account.accessToken);
        await this.syncProfile(account);
        return { ok: true };
      }
      case "auth.cape.set": {
        const account = await this.requireAccount();
        const capeId = typeof input.capeId === "string" && input.capeId ? input.capeId : null;
        if (capeId && !account.profile.capes?.some((cape) => cape.id === capeId)) throw new AuthError("该披风不在当前账户的披风列表中", "CAPE_NOT_OWNED");
        await setMinecraftCape(account.accessToken, capeId);
        await this.syncProfile(account);
        return { ok: true };
      }
      default:
        throw new AuthError(`未知认证命令：${method}`, "UNKNOWN_METHOD");
    }
  }

  private async requireAccount(): Promise<StoredAuth> {
    await this.initialize();
    if (!this.clientId) throw new AuthError("请先配置 Azure 客户端 ID 并登录微软账户", "CLIENT_ID_REQUIRED");
    this.auth ??= new MicrosoftAuth({ clientId: this.clientId, store: this.store });
    const account = await this.auth.restore();
    if (!account) throw new AuthError("请先登录微软正版账户", "NOT_LOGGED_IN");
    return account;
  }

  private async syncProfile(account: StoredAuth): Promise<void> {
    try {
      const response = await fetch("https://api.minecraftservices.com/minecraft/profile", { headers: { authorization: `Bearer ${account.accessToken}` } });
      if (response.ok) {
        const profile = await response.json() as StoredAuth["profile"];
        if (profile?.id && profile?.name) await this.store.save({ ...account, profile });
      }
    } catch { /* the mutation already succeeded; status will refresh on next login */ }
  }

  private async textureView(profile: TextureProfile) {
    const image = async (url: string | undefined, transform?: (value: string) => string): Promise<string | undefined> => {
      if (!url) return undefined;
      let parsed: URL;
      try { parsed = new URL(url); } catch { return undefined; }
      if (parsed.protocol === "http:" && parsed.hostname === "textures.minecraft.net") parsed.protocol = "https:";
      if (parsed.protocol !== "https:" || parsed.hostname !== "textures.minecraft.net") throw new AuthError("皮肤纹理来源不在允许的 Mojang 域名", "TEXTURE_HOST_INVALID");
      const response = await fetch(parsed);
      if (!response.ok) throw new AuthError("无法读取皮肤纹理", "TEXTURE_FETCH_FAILED");
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > 2_097_152) throw new AuthError("皮肤纹理文件异常", "TEXTURE_TOO_LARGE");
      return `data:image/png;base64,${bytes.toString("base64")}`;
    };
    const skinData = await image(profile.skin?.url);
    const capeData = await image(profile.cape?.url);
    return {
      uuid: profile.uuid,
      name: profile.name,
      ...(profile.skin && skinData ? { skin: { ...profile.skin, variant: profile.skin.variant ?? "classic", dataUrl: skinData } } : {}),
      ...(profile.cape && capeData ? { cape: { url: profile.cape.url, dataUrl: capeData } } : {}),
    };
  }
}
