import yauzl from "yauzl";

/** 从 zip/jar 中只读取一个小文本条目，不把整个服务端 jar 解压到磁盘。 */
export function readZipEntryText(zipPath: string, entryName: string, maxBytes = 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (openError, zip) => {
      if (openError || !zip) return reject(openError ?? new Error("无法打开 jar"));
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(error);
      };
      zip.on("error", fail);
      zip.on("end", () => fail(new Error(`jar 中没有 ${entryName}`)));
      zip.on("entry", (entry) => {
        if (entry.fileName !== entryName) {
          zip.readEntry();
          return;
        }
        if (entry.uncompressedSize > maxBytes) return fail(new Error(`${entryName} 异常过大`));
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return fail(streamError ?? new Error("无法读取 jar 条目"));
          const chunks: Buffer[] = [];
          let total = 0;
          stream.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              stream.destroy();
              fail(new Error(`${entryName} 超过读取上限`));
              return;
            }
            chunks.push(chunk);
          });
          stream.on("error", fail);
          stream.on("end", () => {
            if (settled) return;
            settled = true;
            zip.close();
            resolve(Buffer.concat(chunks).toString("utf8"));
          });
        });
      });
      zip.readEntry();
    });
  });
}

export interface PaperclipDownloadContext {
  sha256: string;
  url: string;
  fileName: string;
}

export function parsePaperclipDownloadContext(raw: string): PaperclipDownloadContext | null {
  const line = raw.split(/\r?\n/).map((value) => value.trim()).find(Boolean);
  if (!line) return null;
  const [sha256, url, fileName] = line.split("\t");
  if (!sha256 || !/^[a-f0-9]{64}$/i.test(sha256) || !url || !fileName) return null;
  if (!/^https:\/\//.test(url)) return null;
  if (!/^[^/\\]+\.jar$/i.test(fileName)) return null;
  return { sha256: sha256.toLowerCase(), url, fileName };
}

export async function readPaperclipDownloadContext(paperJar: string): Promise<PaperclipDownloadContext | null> {
  try {
    const raw = await readZipEntryText(paperJar, "META-INF/download-context", 8192);
    return parsePaperclipDownloadContext(raw);
  } catch {
    return null;
  }
}
