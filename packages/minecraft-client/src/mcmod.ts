export interface McmodResource {
  title: string;
  url: string;
  summary: string;
  snapshotAt?: string;
  iconUrl?: string;
}

function decodeHtml(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
      if (entity[0] === "#") {
        const code = entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return named[entity.toLowerCase()] ?? match;
    })
    .replace(/\s+/g, " ")
    .trim();
}

export async function searchMcmod(query: string, limit = 12): Promise<McmodResource[]> {
  const q = query.trim();
  if (!q) return [];
  const response = await fetch(`https://search.mcmod.cn/s?key=${encodeURIComponent(q)}`, {
    headers: { "user-agent": "MC-Ops/0.3.0 (local Minecraft launcher)", accept: "text/html" },
  });
  if (!response.ok) throw new Error(`MC百科搜索失败（HTTP ${response.status}）`);
  const html = await response.text();
  const results: McmodResource[] = [];
  for (const block of html.split('<div class="result-item">').slice(1)) {
    const head = /<div class="head">[\s\S]*?<a[^>]+href="(https:\/\/www\.mcmod\.cn\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!head) continue;
    const url = head[1]!;
    // MC百科接入只做模组检索：/class/ 是模组条目，物品/整合包/教程等不进入结果。
    if (!/^https:\/\/www\.mcmod\.cn\/class\//.test(url)) continue;
    const title = decodeHtml(head[2]!);
    const body = /<div class="body">([\s\S]*?)<\/div>/.exec(block)?.[1] ?? "";
    const summary = decodeHtml(body).replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 260);
    const snapshotAt = /快照时间：[\s\S]*?<span class="value">([^<]+)<\/span>/.exec(block)?.[1]?.trim();
    results.push({ title, url, summary, ...(snapshotAt ? { snapshotAt } : {}) });
    if (results.length >= Math.max(1, Math.min(20, limit))) break;
  }
  // Enrich the visible cards with the mod cover used by the MC百科 class page.
  let cursor = 0;
  const workers = Array.from({ length: Math.min(6, results.length) }, async () => {
    while (cursor < results.length) {
      const item = results[cursor++]!;
      try {
        const response = await fetch(item.url, { headers: { "user-agent": "MC-Ops/0.3.0 (local Minecraft launcher)" }, signal: AbortSignal.timeout(8000) });
        if (!response.ok) continue;
        const html = await response.text();
        const cover = /common-background\s*\{[^}]*background-image\s*:\s*url\(["']?([^"')]+)["']?\)/i.exec(html)?.[1];
        if (cover) item.iconUrl = cover.startsWith("//") ? `https:${cover}` : cover.replace(/^http:/, "https:");
      } catch { /* keep the text card when a cover cannot be fetched */ }
    }
  });
  await Promise.all(workers);
  return results;
}
