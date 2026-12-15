import { describe, expect, it } from "vitest";
import {
  defaultServerProperties,
  parseProperties,
  readPropertyValue,
  updateProperties,
  validatePropertyValue,
  withListener,
} from "../src/properties";

describe("server.properties", () => {
  const sample = [
    "# header comment",
    "motd=Hello = world",
    "server-port=25565",
    "online-mode=true",
    "view-distance=10",
    "",
    "# custom note",
    "custom-key=keep:me",
    "difficulty=normal",
    "",
  ].join("\r\n");

  it("parses known entries while retaining unknown keys and revision", () => {
    const doc = parseProperties(sample);
    expect(doc.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(doc.entries.find((e) => e.key === "motd")?.value).toBe("Hello = world");
    expect(doc.entries.find((e) => e.key === "server-port")?.restartRequired).toBe(true);
    expect(doc.unknownKeys).toEqual(["custom-key"]);
  });

  it("updates only changed known values and preserves comments, order, CRLF, unknown keys", () => {
    const next = updateProperties(sample, { motd: "新标语", "max-players": "30", "online-mode": "false" });
    expect(next).toContain("# header comment\r\n");
    expect(next).toContain("# custom note\r\n");
    expect(next).toContain("custom-key=keep:me\r\n");
    expect(next).toContain("motd=新标语\r\n");
    expect(next).toContain("online-mode=false\r\n");
    expect(next).toContain("max-players=30\r\n");
    expect(next.indexOf("motd=")).toBeLessThan(next.indexOf("server-port="));
    expect(next.endsWith("\r\n")).toBe(true);
    expect(next).not.toContain("\n\n\n");
  });

  it("keeps no-op values unchanged byte for byte", () => {
    expect(updateProperties(sample, { motd: "Hello = world", "server-port": "25565" })).toBe(sample);
  });

  it("rejects invalid types and ranges", () => {
    expect(() => validatePropertyValue("online-mode", "yes")).toThrow(/true/);
    expect(() => validatePropertyValue("server-port", "70000")).toThrow(/1 到 65535/);
    expect(() => validatePropertyValue("difficulty", "nightmare")).toThrow(/允许/);
    expect(() => validatePropertyValue("motd", "a\nstop")).toThrow(/换行/);
    expect(() => validatePropertyValue("unknown-key", "x")).toThrow(/不是可编辑/);
  });

  it("switches listener fields without touching the rest", () => {
    const raw = defaultServerProperties(25565, false);
    expect(readPropertyValue(raw, "server-ip")).toBe("127.0.0.1");
    const lan = withListener(raw, 25570, true);
    expect(readPropertyValue(lan, "server-ip")).toBe("");
    expect(readPropertyValue(lan, "server-port")).toBe("25570");
    expect(readPropertyValue(lan, "online-mode")).toBe("true");
  });
});
