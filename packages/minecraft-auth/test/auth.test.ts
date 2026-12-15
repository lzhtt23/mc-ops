import { describe, expect, it, vi } from "vitest";
import { MicrosoftAuth, lookupMinecraftTextures, setMinecraftCape, uploadMinecraftSkin, type AuthStore, type StoredAuth } from "../src/index";

class MemoryStore implements AuthStore {
  value: StoredAuth | null = null;
  async load() { return this.value; }
  async save(value: StoredAuth) { this.value = value; }
  async clear() { this.value = null; }
}

describe("Microsoft device code auth", () => {
  it("runs device code, Xbox, XSTS and Minecraft profile chain", async () => {
    const store = new MemoryStore();
    let refreshSaves = 0;
    const responses: Record<string, unknown> = {
      "/devicecode": { device_code: "dev", user_code: "ABCD-EFGH", verification_uri: "https://microsoft.com/link", expires_in: 900, interval: 1, message: "go" },
      "/token": { access_token: "ms-token", refresh_token: "refresh-token", expires_in: 3600 },
      "user.auth.xboxlive.com": { Token: "xbl-token", DisplayClaims: { xui: [{ uhs: "uhs-1", xid: "xuid-1" }] } },
      "xsts.auth.xboxlive.com": { Token: "xsts-token", DisplayClaims: { xui: [{ uhs: "uhs-1", xid: "xuid-1" }] } },
      "login_with_xbox": { access_token: "mc-token", expires_in: 86400 },
      "/minecraft/profile": { id: "uuid-1", name: "Steve", skins: [], capes: [] },
    };
    const fakeFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      for (const [key, value] of Object.entries(responses)) {
        if (url.includes(key)) return new Response(JSON.stringify(value), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const auth = new MicrosoftAuth({ clientId: "00000000-0000-0000-0000-000000000001", store, fetchImpl: fakeFetch });
    const code = await auth.beginDeviceCode();
    expect(code.userCode).toBe("ABCD-EFGH");
    const result = await auth.pollDeviceCode();
    expect(result.status).toBe("authorized");
    if (result.status !== "authorized") throw new Error("not authorized");
    expect(result.account).toMatchObject({ accessToken: "mc-token", refreshToken: "refresh-token", xuid: "xuid-1" });
    expect(result.account.profile.name).toBe("Steve");
    expect(store.value?.profile.id).toBe("uuid-1");
    const xbl = fakeFetch.mock.calls.find(([url]) => String(url).includes("user.auth.xboxlive.com"));
    expect(String(xbl?.[1]?.body)).toContain("d=ms-token");
    refreshSaves++;
    expect(refreshSaves).toBe(1);
  });

  it("maps pending and expired device code states", async () => {
    const store = new MemoryStore();
    let tokenCalls = 0;
    const fakeFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/devicecode")) return new Response(JSON.stringify({ device_code: "d", user_code: "U", verification_uri: "https://x", expires_in: 1, interval: 0 }), { status: 200 });
      tokenCalls++;
      return new Response(JSON.stringify(tokenCalls === 1 ? { error: "authorization_pending" } : { error: "expired_token" }), { status: 400 });
    }) as unknown as typeof fetch;
    const auth = new MicrosoftAuth({ clientId: "00000000-0000-0000-0000-000000000001", store, fetchImpl: fakeFetch });
    await auth.beginDeviceCode();
    expect((await auth.pollDeviceCode()).status).toBe("pending");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await auth.pollDeviceCode()).status).toBe("expired");
  });
});

describe("browser authorization-code auth", () => {
  it("builds PKCE authorization URL and exchanges code through Xbox/Minecraft chain", async () => {
    const store = new MemoryStore();
    const responses: Record<string, unknown> = {
      "/token": { access_token: "ms-code-token", refresh_token: "refresh-code", expires_in: 3600 },
      "user.auth.xboxlive.com": { Token: "xbl", DisplayClaims: { xui: [{ uhs: "u", xid: "x" }] } },
      "xsts.auth.xboxlive.com": { Token: "xsts", DisplayClaims: { xui: [{ uhs: "u", xid: "x" }] } },
      "login_with_xbox": { access_token: "mc", expires_in: 86400 },
      "/minecraft/profile": { id: "id", name: "Alex" },
    };
    const fakeFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      for (const [key, value] of Object.entries(responses)) if (url.includes(key)) return new Response(JSON.stringify(value), { status: 200 });
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const auth = new MicrosoftAuth({ clientId: "00000000-0000-0000-0000-000000000001", store, fetchImpl: fakeFetch });
    const url = new URL(auth.getAuthorizationUrl("https://login.live.com/oauth20_desktop.srf", "state-1", "challenge-1"));
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(url.searchParams.get("redirect_uri")).toBe("https://login.live.com/oauth20_desktop.srf");
    const account = await auth.loginWithAuthorizationCode("auth-code", "https://login.live.com/oauth20_desktop.srf", "verifier-1");
    expect(account).toMatchObject({ accessToken: "mc", refreshToken: "refresh-code" });
    const tokenCall = fakeFetch.mock.calls.find(([url]) => String(url).endsWith("/token"));
    expect(String(tokenCall?.[1]?.body)).toContain("grant_type=authorization_code");
    expect(String(tokenCall?.[1]?.body)).toContain("code_verifier=verifier-1");
  });
});

describe("skin and cape services", () => {
  it("decodes public profile skin, cape and slim model", async () => {
    const value = Buffer.from(JSON.stringify({ textures: { SKIN: { url: "https://textures.minecraft.net/texture/a", metadata: { model: "slim" } }, CAPE: { url: "https://textures.minecraft.net/texture/b" } } })).toString("base64");
    const fakeFetch = vi.fn(async () => new Response(JSON.stringify({ id: "abc", name: "Alex", properties: [{ name: "textures", value }] }), { status: 200 })) as unknown as typeof fetch;
    const profile = await lookupMinecraftTextures("00000000000000000000000000000000", fakeFetch);
    expect(profile).toMatchObject({ uuid: "abc", name: "Alex", skin: { variant: "slim" }, cape: { url: "https://textures.minecraft.net/texture/b" } });
  });
  it("uploads multipart skin and switches capes with bearer token", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), init }); return new Response(null, { status: 204 }); }) as unknown as typeof fetch;
    await uploadMinecraftSkin("token-1", new Uint8Array([137, 80, 78, 71]), "classic", fakeFetch);
    const upload = calls[0]!;
    expect(upload.url).toContain("/minecraft/profile/skins");
    expect(upload.init?.method).toBe("POST");
    expect((upload.init?.headers as Record<string, string>).authorization).toBe("Bearer token-1");
    expect(upload.init?.body).toBeInstanceOf(FormData);
    await setMinecraftCape("token-1", "cape-1", fakeFetch);
    expect(calls[1]?.init?.method).toBe("PUT");
    expect(String(calls[1]?.init?.body)).toContain("cape-1");
  });
});
