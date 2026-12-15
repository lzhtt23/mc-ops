// 开发期浏览器走查助手：通过 Electron 的 DevTools 协议截图或执行表达式。
// 用法：node scripts/cdp.mjs shot output.jpg | node scripts/cdp.mjs eval "document.body.innerText"
import { writeFile } from "node:fs/promises";

const port = process.env.MCOPS_CDP_PORT ?? "9223";
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = targets.find((t) => t.type === "page" && String(t.url).includes("mc-ops")) ?? targets.find((t) => t.type === "page");
if (!target) throw new Error("No page target");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});
let seq = 1;
const pending = new Map();
ws.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = seq++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

const [command, argument, ...rest] = process.argv.slice(2);
if (command === "shot") {
  await send("Page.bringToFront");
  const response = await send("Page.captureScreenshot", { format: "jpeg", quality: 88, fromSurface: true });
  if (!response.result?.data) throw new Error(JSON.stringify(response));
  await writeFile(argument, Buffer.from(response.result.data, "base64"));
  process.stdout.write(`saved ${argument}\n`);
} else if (command === "eval") {
  const expression = [argument, ...rest].filter(Boolean).join(" ");
  const response = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.text + " " + JSON.stringify(response.result.exceptionDetails.exception?.description));
  const value = response.result?.result?.value;
  process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
} else {
  throw new Error("Use shot or eval");
}
ws.close();
