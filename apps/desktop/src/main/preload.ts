import { contextBridge, ipcRenderer } from "electron";
import type { DaemonMessage, RpcMethod, RpcParams, RpcResult } from "@mcops/contracts";

export interface InvokeEnvelope {
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

const api = {
  invoke<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<InvokeEnvelope> {
    return ipcRenderer.invoke("mcops:invoke", method, params) as Promise<InvokeEnvelope>;
  },
  onEvent(listener: (message: DaemonMessage) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, message: DaemonMessage) => listener(message);
    ipcRenderer.on("mcops:event", handler);
    return () => ipcRenderer.removeListener("mcops:event", handler);
  },
  selectDirectory(): Promise<string | null> {
    return ipcRenderer.invoke("mcops:selectDirectory") as Promise<string | null>;
  },
  selectJar(): Promise<string | null> {
    return ipcRenderer.invoke("mcops:selectJar") as Promise<string | null>;
  },
  openExternal(url: string): Promise<void> {
    return ipcRenderer.invoke("mcops:openExternal", url) as Promise<void>;
  },
  openEula(): Promise<void> {
    return ipcRenderer.invoke("mcops:openEula") as Promise<void>;
  },
  quit(): Promise<void> {
    return ipcRenderer.invoke("mcops:quit") as Promise<void>;
  },
};

contextBridge.exposeInMainWorld("mcops", api);
