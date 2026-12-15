import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { cp, mkdir, rm } from "node:fs/promises";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
await rm(dist, { recursive: true, force: true });

await Promise.all([
  build({
    entryPoints: [resolve(root, "src/main/main.ts")],
    outfile: resolve(dist, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    sourcemap: false,
    legalComments: "none",
    logLevel: "info",
  }),
  build({
    entryPoints: [resolve(root, "src/main/preload.ts")],
    outfile: resolve(dist, "preload.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    sourcemap: false,
    legalComments: "none",
    logLevel: "info",
  }),
]);
await mkdir(resolve(dist, "assets"), { recursive: true });
await cp(resolve(root, "src/main/assets/tray.png"), resolve(dist, "assets/tray.png"));
await cp(resolve(root, "src/main/assets/icon.png"), resolve(dist, "assets/icon.png"));
