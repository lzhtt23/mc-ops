import type { DaemonMessage, RpcMethod, RpcParams, RpcResult } from "@mcops/contracts";

interface Envelope {
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

interface McopsBridge {
  invoke<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<Envelope>;
  onEvent(listener: (message: DaemonMessage) => void): () => void;
  selectDirectory(): Promise<string | null>;
  selectJar(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  openEula(): Promise<void>;
  quit(): Promise<void>;
}

declare global {
  interface Window {
    mcops: McopsBridge;
  }
}

export class McopsError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function rpc<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
  const response = await window.mcops.invoke(method, params);
  if (!response.ok) throw new McopsError(response.error?.code ?? "UNKNOWN", response.error?.message ?? "操作失败");
  return response.result as RpcResult<M>;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const bridge = {
  onEvent: (listener: (message: DaemonMessage) => void) => window.mcops.onEvent(listener),
  selectDirectory: () => window.mcops.selectDirectory(),
  selectJar: () => window.mcops.selectJar(),
  openExternal: (url: string) => window.mcops.openExternal(url),
  openEula: () => window.mcops.openEula(),
  quit: () => window.mcops.quit(),
};
