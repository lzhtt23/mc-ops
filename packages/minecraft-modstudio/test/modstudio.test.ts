import { describe, expect, it, vi } from "vitest";
import { extractJsonObject, fabricTemplate, generateModWithAi, validateModId } from "../src/index";

describe("AI mod studio", () => {
  it("validates identifiers and generates a Fabric project scaffold", () => {
    expect(validateModId("MyMod")).toBe("mymod");
    expect(() => validateModId("../bad")).toThrow();
    const files = fabricTemplate({ modName: "Demo", modId: "demo_mod", packageName: "com.example.demomod", className: "DemoMod", mcVersion: "1.21.1" });
    expect(Object.keys(files)).toContain("src/main/java/com/example/demomod/DemoMod.java");
    expect(files["src/main/resources/fabric.mod.json"]).toContain("com.example.demomod.DemoMod");
    expect(files["gradle.properties"]).toContain("minecraft_version=1.21.1");
  });
  it("extracts JSON from fenced model output", () => {
    expect(extractJsonObject("```json\n{\"summary\":\"ok\",\"mainSource\":\"x\"}\n```")).toMatchObject({ summary: "ok" });
  });
  it("calls an OpenAI-compatible endpoint and assembles generated source", async () => {
    const source = "package com.example.demo;\nimport net.fabricmc.api.ModInitializer;\npublic class DemoMod implements ModInitializer { public void onInitialize() {} }";
    const fakeFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("meta.fabricmc.net/v2/versions/yarn/")) return new Response(JSON.stringify([{ version: "1.21.1+build.3" }]), { status: 200 });
      if (url.includes("meta.fabricmc.net/v2/versions/loader/")) return new Response(JSON.stringify([{ loader: { version: "0.16.14", stable: true } }]), { status: 200 });
      if (url.includes("api.modrinth.com/v2/project/P7dR8mSH/version")) return new Response(JSON.stringify([{ version_number: "0.115.0+1.21.1" }]), { status: 200 });
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: "生成成功", mainSource: source }) } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const project = await generateModWithAi({ baseUrl: "http://127.0.0.1:11434/v1", model: "qwen-coder" }, { modName: "Demo", modId: "demo", packageName: "com.example.demo", className: "DemoMod", mcVersion: "1.21.1", prompt: "记录玩家加入" }, fakeFetch);
    expect(project.summary).toBe("生成成功");
    expect(project.files["src/main/java/com/example/demo/DemoMod.java"]).toContain("onInitialize");
    expect(project.files["gradle.properties"]).toContain("loader_version=0.16.14");
    expect(project.files["gradle.properties"]).toContain("yarn_mappings=1.21.1+build.3");
    expect(project.files["gradle.properties"]).toContain("fabric_version=0.115.0+1.21.1");
    expect(String(fakeFetch.mock.calls[0]?.[0])).toBe("http://127.0.0.1:11434/v1/chat/completions");
  });
});
