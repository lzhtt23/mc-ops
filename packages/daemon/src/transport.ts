import { timingSafeEqual } from "node:crypto";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import type { DaemonMessage, RpcErrorPayload } from "@mcops/contracts";
import { AppError, messageOf } from "./errors";

export interface RpcHandler {
  request(method: string, params: unknown): Promise<unknown>;
  connected?(send: (message: DaemonMessage) => void): void | Promise<void>;
}

function encodeLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function tokenMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class DaemonServer {
  private readonly server: Server;
  private readonly clients = new Set<(message: DaemonMessage) => void>();

  constructor(
    private readonly options: {
      path: string;
      token: string;
      handler: RpcHandler;
      log?: (message: string) => void;
    },
  ) {
    this.server = createServer((socket) => this.accept(socket));
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.options.path, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
  }

  broadcast(message: DaemonMessage): void {
    for (const send of this.clients) {
      try {
        send(message);
      } catch {
        // 断开由 socket 自己处理
      }
    }
  }

  async close(): Promise<void> {
    for (const send of [...this.clients]) {
      try {
        send({ event: "daemon-closing" } as unknown as DaemonMessage);
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private accept(socket: Socket): void {
    let authorized = false;
    let buffer = "";
    const send = (message: DaemonMessage) => {
      if (socket.destroyed) return;
      socket.write(encodeLine(message));
    };
    socket.setEncoding("utf8");
    socket.on("error", () => undefined);
    socket.on("close", () => this.clients.delete(send));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 2_000_000) {
        socket.destroy();
        return;
      }
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line) as Record<string, unknown>;
        } catch {
          socket.destroy();
          return;
        }
        if (!authorized) {
          if (typeof message.token !== "string" || !tokenMatches(message.token, this.options.token)) {
            socket.destroy();
            return;
          }
          authorized = true;
          this.clients.add(send);
          send({ event: "ready" } as unknown as DaemonMessage);
          Promise.resolve(this.options.handler.connected?.(send)).catch(() => undefined);
          continue;
        }
        if (typeof message.id !== "number" || typeof message.method !== "string") continue;
        const id = message.id;
        const method = message.method;
        const params = message.params ?? {};
        Promise.resolve()
          .then(() => this.options.handler.request(method, params))
          .then(
            (result) => send({ id, result }),
            (error: unknown) => {
              const payload: RpcErrorPayload =
                error instanceof AppError
                  ? { code: error.code, message: error.message }
                  : { code: "INTERNAL", message: messageOf(error) };
              if (!(error instanceof AppError)) this.options.log?.(`[rpc:${String(message.method)}] ${messageOf(error)}`);
              send({ id, error: payload });
            },
          );
      }
    });
  }
}

export class RpcRemoteError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RpcRemoteError";
  }
}

export type DaemonEventListener = (message: DaemonMessage) => void;

export class DaemonClient {
  private nextId = 1;
  private buffer = "";
  private ready!: () => void;
  private readonly readyPromise: Promise<void>;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private listeners = new Set<DaemonEventListener>();
  private closed = false;

  private constructor(
    private readonly socket: Socket,
    private readonly requestTimeoutMs: number,
  ) {
    this.readyPromise = new Promise<void>((resolve) => {
      this.ready = resolve;
    });
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onData(chunk));
    socket.on("error", (error) => this.failAll(error));
    socket.on("close", () => {
      this.closed = true;
      this.failAll(new Error("后台服务连接已断开"));
    });
  }

  static async connect(options: { path: string; token: string; timeoutMs?: number; retries?: number }): Promise<DaemonClient> {
    const retries = options.retries ?? 1;
    let lastError: unknown;
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        const socket = await new Promise<Socket>((resolve, reject) => {
          const s = createConnection(options.path);
          const timer = setTimeout(() => {
            s.destroy();
            reject(new Error("连接后台服务超时"));
          }, 5000);
          s.once("connect", () => {
            clearTimeout(timer);
            resolve(s);
          });
          s.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
          });
        });
        const client = new DaemonClient(socket, options.timeoutMs ?? 30 * 60_000);
        socket.write(encodeLine({ token: options.token }));
        await Promise.race([
          client.readyPromise,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("后台服务未接受认证")), 5000)),
        ]);
        return client;
      } catch (error) {
        lastError = error;
        if (attempt + 1 < retries) await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  onEvent(listener: DaemonEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  request<M extends string>(method: M, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("后台服务连接已断开"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`操作超时：${method}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(encodeLine({ id, method, params }));
    });
  }

  close(): void {
    this.closed = true;
    this.socket.destroy();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > 8_000_000) {
      this.socket.destroy();
      return;
    }
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof message.id === "number") {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error && typeof message.error === "object") {
          const error = message.error as RpcErrorPayload;
          pending.reject(new RpcRemoteError(error.code, error.message));
        } else pending.resolve(message.result);
      } else if (message.event === "ready") {
        this.ready();
      } else {
        for (const listener of this.listeners) listener(message as unknown as DaemonMessage);
      }
    }
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
