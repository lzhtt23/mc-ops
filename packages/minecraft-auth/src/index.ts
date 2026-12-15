export interface AuthProfile {
  id: string;
  name: string;
  skins?: Array<{ id: string; state: string; url: string; variant?: string }>;
  capes?: Array<{ id: string; state: string; url: string; alias?: string }>;
}

export interface StoredAuth {
  profile: AuthProfile;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  xuid?: string;
}

export interface AuthStore {
  load(): Promise<StoredAuth | null>;
  save(value: StoredAuth): Promise<void>;
  clear(): Promise<void>;
}

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
  message: string;
}

export type PollResult =
  | { status: "pending" }
  | { status: "slow_down"; interval: number }
  | { status: "expired" }
  | { status: "authorized"; account: StoredAuth };

export interface MicrosoftAuthOptions {
  clientId: string;
  fetchImpl?: typeof fetch;
  store: AuthStore;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface RawDeviceCode {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  expires_in?: number;
  interval?: number;
  message?: string;
}

const DEVICE_CODE_URL = "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
const TOKEN_URL = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const SCOPE = "XboxLive.signin offline_access";

export class AuthError extends Error {
  constructor(message: string, readonly code: string, readonly detail?: string) {
    super(message);
    this.name = "AuthError";
  }
}

export interface TextureProfile {
  uuid: string;
  name: string;
  skin?: { url: string; variant?: string };
  cape?: { url: string };
}

export async function lookupMinecraftTextures(query: string, fetchImpl: typeof fetch = fetch): Promise<TextureProfile> {
  const value = query.trim();
  if (!value) throw new AuthError("请输入玩家名或 UUID", "LOOKUP_EMPTY");
  let uuid: string;
  if (/^[0-9a-f]{32}$/i.test(value.replace(/-/g, ""))) {
    uuid = value.replace(/-/g, "");
  } else if (/^[A-Za-z0-9_]{3,16}$/.test(value)) {
    const response = await fetchImpl(`https://api.minecraftservices.com/minecraft/profile/lookup/name/${encodeURIComponent(value)}`);
    if (!response.ok) throw new AuthError("找不到这个正版玩家", "PLAYER_NOT_FOUND");
    const profile = await response.json() as { id: string; name: string };
    uuid = profile.id;
  } else {
    throw new AuthError("玩家名或 UUID 格式不正确", "LOOKUP_INVALID");
  }
  const response = await fetchImpl(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`);
  if (!response.ok) throw new AuthError("玩家没有公开的皮肤档案", "PROFILE_NOT_FOUND");
  const profile = await response.json() as { id: string; name: string; properties?: Array<{ name: string; value: string }> };
  const property = profile.properties?.find((item) => item.name === "textures");
  if (!property) return { uuid: profile.id, name: profile.name };
  const decoded = JSON.parse(Buffer.from(property.value, "base64").toString("utf8")) as { textures?: { SKIN?: { url: string; metadata?: { model?: string } }; CAPE?: { url: string } } };
  const textures = decoded.textures ?? {};
  const secure = (url: string) => url.replace(/^http:\/\//i, "https://");
  return {
    uuid: profile.id,
    name: profile.name,
    ...(textures.SKIN ? { skin: { url: secure(textures.SKIN.url), variant: textures.SKIN.metadata?.model === "slim" ? "slim" : "classic" } } : {}),
    ...(textures.CAPE ? { cape: { url: secure(textures.CAPE.url) } } : {}),
  };
}

export async function uploadMinecraftSkin(accessToken: string, png: Uint8Array, variant: "classic" | "slim", fetchImpl: typeof fetch = fetch): Promise<void> {
  const form = new FormData();
  form.append("variant", variant);
  const bytes = new Uint8Array(png.byteLength);
  bytes.set(png);
  form.append("file", new Blob([bytes.buffer], { type: "image/png" }), "skin.png");
  const response = await fetchImpl("https://api.minecraftservices.com/minecraft/profile/skins", {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: form,
  });
  if (!response.ok) throw new AuthError(`皮肤上传失败（HTTP ${response.status}）`, "SKIN_UPLOAD_FAILED");
}

export async function resetMinecraftSkin(accessToken: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl("https://api.minecraftservices.com/minecraft/profile/skins/active", { method: "DELETE", headers: { authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new AuthError(`恢复默认皮肤失败（HTTP ${response.status}）`, "SKIN_RESET_FAILED");
}

export async function setMinecraftCape(accessToken: string, capeId: string | null, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl("https://api.minecraftservices.com/minecraft/profile/capes/active", {
    method: capeId ? "PUT" : "DELETE",
    headers: { authorization: `Bearer ${accessToken}`, ...(capeId ? { "content-type": "application/json" } : {}) },
    ...(capeId ? { body: JSON.stringify({ capeId }) } : {}),
  });
  if (!response.ok) throw new AuthError(`披风切换失败（HTTP ${response.status}）`, "CAPE_UPDATE_FAILED");
}

export class MicrosoftAuth {
  private readonly fetchImpl: typeof fetch;
  private device?: DeviceCode;
  private interval = 5;
  private lastPoll = 0;

  constructor(private readonly options: MicrosoftAuthOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async beginDeviceCode(): Promise<DeviceCode> {
    const body = new URLSearchParams({ client_id: this.options.clientId, scope: SCOPE });
    const data = await this.json<TokenResponse & RawDeviceCode>(DEVICE_CODE_URL, body);
    if (!data.device_code || !data.user_code || !data.verification_uri) {
      throw this.oauthError(data);
    }
    this.interval = data.interval ?? 5;
    this.lastPoll = 0;
    this.device = {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      expiresIn: data.expires_in ?? 900,
      interval: this.interval,
      message: data.message ?? `在浏览器中打开 ${data.verification_uri} 并输入 ${data.user_code}`,
    };
    return this.device;
  }

  getAuthorizationUrl(redirectUri: string, state: string, codeChallenge?: string): string {
    const params = new URLSearchParams({
      client_id: this.options.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      response_mode: "query",
      scope: SCOPE,
      state,
    });
    if (codeChallenge) {
      params.set("code_challenge", codeChallenge);
      params.set("code_challenge_method", "S256");
    }
    return `https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?${params}`;
  }

  async loginWithAuthorizationCode(code: string, redirectUri: string, codeVerifier?: string): Promise<StoredAuth> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: this.options.clientId,
      code,
      redirect_uri: redirectUri,
      scope: SCOPE,
    });
    if (codeVerifier) body.set("code_verifier", codeVerifier);
    const token = await this.json<TokenResponse>(TOKEN_URL, body);
    if (!token.access_token || !token.refresh_token) throw this.oauthError(token);
    return this.completeLogin(token.access_token, token.refresh_token);
  }

  async pollDeviceCode(): Promise<PollResult> {
    if (!this.device) throw new AuthError("没有进行中的设备码登录", "NO_DEVICE_CODE");
    const now = Date.now();
    if (now - this.lastPoll < this.interval * 1000) return { status: "pending" };
    this.lastPoll = now;
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      client_id: this.options.clientId,
      device_code: this.device.deviceCode,
    });
    const token = await this.json<TokenResponse>(TOKEN_URL, body, {}, true);
    if (token.error === "authorization_pending") return { status: "pending" };
    if (token.error === "slow_down") {
      this.interval += 5;
      this.device.interval = this.interval;
      return { status: "slow_down", interval: this.interval };
    }
    if (token.error === "expired_token") {
      this.device = undefined;
      return { status: "expired" };
    }
    if (token.error || !token.access_token || !token.refresh_token) throw this.oauthError(token);
    this.device = undefined;
    return { status: "authorized", account: await this.completeLogin(token.access_token, token.refresh_token) };
  }

  async refresh(): Promise<StoredAuth> {
    const current = await this.options.store.load();
    if (!current?.refreshToken) throw new AuthError("没有可用的微软登录会话", "NOT_LOGGED_IN");
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: this.options.clientId,
      refresh_token: current.refreshToken,
      scope: SCOPE,
    });
    const token = await this.json<TokenResponse>(TOKEN_URL, body);
    if (!token.access_token || !token.refresh_token) throw this.oauthError(token);
    return this.completeLogin(token.access_token, token.refresh_token);
  }

  async restore(): Promise<StoredAuth | null> {
    const stored = await this.options.store.load();
    if (!stored) return null;
    if (stored.expiresAt > Date.now() + 120_000) return stored;
    return this.refresh();
  }

  async logout(): Promise<void> {
    this.device = undefined;
    await this.options.store.clear();
  }

  private async completeLogin(msAccessToken: string, refreshToken: string): Promise<StoredAuth> {
    const xbl = await this.json<{ Token: string; DisplayClaims: { xui: Array<{ uhs: string; xid?: string }> } }>(
      "https://user.auth.xboxlive.com/user/authenticate",
      JSON.stringify({
        Properties: { RpsTicket: `d=${msAccessToken}`, SiteName: "user.auth.xboxlive.com" },
        RelyingParty: "http://auth.xboxlive.com",
        TokenType: "JWT",
      }),
      { "content-type": "application/json", "x-xbl-contract-version": "1" },
    );
    const xsts = await this.json<{ Token: string; DisplayClaims: { xui: Array<{ uhs: string; xid?: string }> } }>(
      "https://xsts.auth.xboxlive.com/xsts/authorize",
      JSON.stringify({
        Properties: { UserTokens: [xbl.Token], SandboxId: "RETAIL" },
        RelyingParty: "rp://api.minecraftservices.com/",
        TokenType: "JWT",
      }),
      { "content-type": "application/json", "x-xbl-contract-version": "1" },
    );
    const uhs = xsts.DisplayClaims.xui[0]?.uhs;
    if (!uhs) throw new AuthError("XSTS 响应缺少用户哈希", "XSTS_NO_UHS");
    const minecraft = await this.json<{ access_token: string; expires_in: number }>(
      "https://api.minecraftservices.com/authentication/login_with_xbox",
      JSON.stringify({ identityToken: `XBL3.0 x=${uhs};${xsts.Token}` }),
      { "content-type": "application/json", accept: "application/json" },
    );
    const profile = await this.json<AuthProfile>("https://api.minecraftservices.com/minecraft/profile", undefined, {
      authorization: `Bearer ${minecraft.access_token}`,
    });
    const account: StoredAuth = {
      profile,
      accessToken: minecraft.access_token,
      refreshToken,
      expiresAt: Date.now() + (minecraft.expires_in ?? 86_400) * 1000,
      xuid: xsts.DisplayClaims.xui[0]?.xid,
    };
    await this.options.store.save(account);
    return account;
  }

  private async json<T>(url: string, body?: BodyInit, headers: Record<string, string> = {}, allowOAuthErrors = false): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: body === undefined && url.endsWith("/profile") ? "GET" : "POST",
        headers: body instanceof URLSearchParams ? { "content-type": "application/x-www-form-urlencoded", ...headers } : headers,
        body,
      });
    } catch (error) {
      throw new AuthError("无法连接微软登录服务", "NETWORK", error instanceof Error ? error.message : String(error));
    }
    const text = await response.text();
    let data: T & { error?: string; error_description?: string; XErr?: number };
    try {
      data = JSON.parse(text) as T & { error?: string; error_description?: string; XErr?: number };
    } catch {
      throw new AuthError(`登录服务返回了无法解析的响应（HTTP ${response.status}）`, "BAD_RESPONSE", text.slice(0, 300));
    }
    if (!response.ok) {
      if (allowOAuthErrors && data.error) return data;
      if (data.XErr) throw this.xboxError(data.XErr, data.error_description);
      throw this.oauthError(data, `HTTP ${response.status}`);
    }
    return data;
  }

  private xboxError(code: number, detail?: string): AuthError {
    const messages: Record<number, string> = {
      2148916233: "该微软账户还没有 Xbox 档案，请先在 Xbox 官网创建档案",
      2148916235: "该地区无法使用 Xbox Live",
      2148916238: "儿童账户需要先在 Microsoft 家庭中批准",
      2148916227: "该微软账户已被 Xbox Live 封禁",
    };
    return new AuthError(messages[code] ?? `Xbox 登录失败（XErr ${code}）`, `XERR_${code}`, detail);
  }

  private oauthError(data: { error?: string; error_description?: string }, prefix?: string): AuthError {
    return new AuthError(data.error_description ?? data.error ?? prefix ?? "微软登录失败", data.error ?? "OAUTH_ERROR", prefix);
  }
}
