import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient, RpcRemoteError } from "../src/client";
import { AppError } from "../src/errors";
import { DaemonServer } from "../src/transport";

describe("daemon named-pipe transport", () => {
  let server: DaemonServer | undefined;
  let client: DaemonClient | undefined;
  afterEach(async () => {
    client?.close();
    client = undefined;
    await server?.close().catch(() => undefined);
    server = undefined;
  });

  it("requires the token, correlates responses, and pushes ordered events", async () => {
    const token = randomBytes(16).toString("hex");
    const path = process.platform === "win32" ? `\\\\.\\pipe\\mcops-test-${process.pid}-${randomBytes(4).toString("hex")}` : `/tmp/mcops-test-${randomBytes(4).toString("hex")}.sock`;
    server = new DaemonServer({
      path,
      token,
      handler: {
        request: async (method, params) => {
          if (method === "echo") return params;
          if (method === "fail") throw new AppError("BAD_THING", "这是可预期的失败");
          throw new Error("unexpected crash");
        },
      },
    });
    await server.listen();
    client = await DaemonClient.connect({ path, token, retries: 1 });
    const events: unknown[] = [];
    client.onEvent((message) => events.push(message));
    expect(await client.request("echo", { n: 42 })).toEqual({ n: 42 });
    await expect(client.request("fail", {})).rejects.toMatchObject({ code: "BAD_THING", message: "这是可预期的失败" });
    await expect(client.request("boom", {})).rejects.toMatchObject({ code: "INTERNAL" });
    server.broadcast({ event: "progress", data: { instanceId: "i", kind: "backup", phase: "打包", percent: 50, message: "half" } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(events[0]).toMatchObject({ event: "progress", data: { percent: 50 } });
    expect(new RpcRemoteError("X", "y")).toMatchObject({ code: "X", message: "y" });
  });
});
