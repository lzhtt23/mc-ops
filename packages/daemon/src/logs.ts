import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { LogLine } from "@mcops/contracts";
import { pathExists } from "./fsUtil";

export function stripAnsi(input: string): string {
  return input.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

export class LogStore {
  private lines: LogLine[] = [];
  private seq = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly maxLines: number;

  constructor(
    private readonly file: string,
    options: { maxLines?: number } = {},
  ) {
    this.maxLines = options.maxLines ?? 5000;
  }

  async init(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    try {
      const info = await stat(this.file);
      if (info.size > 10 * 1024 * 1024) {
        for (let i = 3; i >= 1; i--) {
          const from = i === 1 ? this.file : `${this.file}.${i - 1}`;
          const to = `${this.file}.${i}`;
          if (await pathExists(from)) {
            await rename(from, to).catch(() => undefined);
          }
        }
      }
    } catch {
      // 新实例尚无日志
    }
  }

  append(stream: LogLine["stream"], text: string, ts = new Date().toISOString()): LogLine {
    const line: LogLine = { seq: ++this.seq, ts, stream, text: stripAnsi(text).slice(0, 16_000) };
    this.lines.push(line);
    if (this.lines.length > this.maxLines) this.lines.splice(0, this.lines.length - this.maxLines);
    const record = `${line.ts} [${stream}] ${line.text}\n`;
    this.writeChain = this.writeChain
      .then(() => appendFile(this.file, record, "utf8"))
      .catch(() => undefined);
    return line;
  }

  history(limit = 1000): LogLine[] {
    return this.lines.slice(-Math.max(1, Math.min(5000, limit)));
  }

  clear(): void {
    this.lines = [];
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }
}
