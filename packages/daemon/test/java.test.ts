import { describe, expect, it } from "vitest";
import { parseJavaVersionOutput } from "../src/java";

describe("Java version probe output", () => {
  it("parses modern and legacy versions", () => {
    expect(parseJavaVersionOutput('openjdk version "21.0.13" 2026-01-01 LTS\nOpenJDK Runtime Environment Temurin').major).toBe(21);
    expect(parseJavaVersionOutput('java version "1.8.0_401"\nJava(TM) SE Runtime Environment').major).toBe(8);
    expect(parseJavaVersionOutput('openjdk version "17" 2021-09-14')).toMatchObject({ major: 17 });
  });
  it("returns null for garbage", () => {
    expect(parseJavaVersionOutput("not a jdk")).toBeNull();
    expect(parseJavaVersionOutput("")).toBeNull();
  });
});
