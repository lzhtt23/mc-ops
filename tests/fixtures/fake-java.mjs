// MC-Ops 集成测试用的 Minecraft 服务端替身：实现冒烟测试所需的控制台协议。
import { readFile, writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stderr.write('openjdk version "21.0.13" 2026-01-01 LTS\nOpenJDK Runtime Environment Temurin\n');
  process.exit(0);
}
let buffer = "";
const say = (text) => process.stdout.write(`[12:00:00] [Server thread/INFO]: ${text}\n`);
const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2));

setTimeout(() => say("Starting minecraft server version 1.21.1"), 20);
setTimeout(() => say('Done (0.18s)! For help, type "help"'), 70);
say("Loading properties");

process.stdin.setEncoding("utf8");
process.stdin.on("data", async (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const command = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!command) continue;
    say(`> ${command}`);
    if (command === "stop") {
      say("Stopping the server");
      setTimeout(() => process.exit(0), 45);
    } else if (command === "crash") {
      process.stderr.write("java.lang.RuntimeException: synthetic crash\n");
      setTimeout(() => process.exit(2), 25);
    } else if (command === "list") {
      say("Alex joined the game");
      say("There are 1 of a max of 20 players online: Alex");
    } else if (command === "save-all flush") {
      setTimeout(() => say("Saved the world"), 35);
    } else if (command === "save-off") {
      say("Automatic saving is now disabled");
    } else if (command === "save-on") {
      say("Automatic saving is now enabled");
    } else if (command.startsWith("op ")) {
      await writeJson("ops.json", [{ uuid: "00000000-0000-0000-0000-000000000001", name: command.slice(3), level: 4 }]);
      say(`Made ${command.slice(3)} a server operator`);
    } else if (command.startsWith("deop ")) {
      await writeJson("ops.json", []);
    } else if (command.startsWith("whitelist add ")) {
      const name = command.slice("whitelist add ".length);
      let list = [];
      try { list = JSON.parse(await readFile("whitelist.json", "utf8")); } catch {}
      if (!list.some((p) => p.name === name)) list.push({ uuid: "00000000-0000-0000-0000-000000000002", name });
      await writeJson("whitelist.json", list);
      say(`Added ${name} to the whitelist`);
    } else if (command.startsWith("whitelist remove ")) {
      const name = command.slice("whitelist remove ".length);
      let list = [];
      try { list = JSON.parse(await readFile("whitelist.json", "utf8")); } catch {}
      await writeJson("whitelist.json", list.filter((p) => p.name !== name));
    } else if (command.startsWith("ban ")) {
      await writeJson("banned-players.json", [{ uuid: "00000000-0000-0000-0000-000000000003", name: command.slice(4) }]);
      say("Banned player");
    } else if (command.startsWith("pardon ")) {
      await writeJson("banned-players.json", []);
    }
  }
});
