import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const releaseName = `MC-Ops-${pkg.version}-win-x64`;
const out = join(root, "release", releaseName);
const electronDist = process.env.MCOPS_ELECTRON_DIST
  ? resolve(process.env.MCOPS_ELECTRON_DIST)
  : join(root, "apps", "desktop", "node_modules", "electron", "dist");
if (!existsSync(join(electronDist, "electron.exe"))) throw new Error(`Electron dist not found: ${electronDist}`);

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(electronDist, out, { recursive: true });
await rename(join(out, "electron.exe"), join(out, "MC-Ops.exe"));
await rm(join(out, "resources", "default_app.asar"), { force: true });

const appDir = join(out, "resources", "app");
await mkdir(appDir, { recursive: true });
for (const file of ["main.cjs", "preload.cjs"]) {
  await cp(join(root, "apps", "desktop", "dist", file), join(appDir, file));
}
await cp(join(root, "apps", "desktop", "dist", "renderer"), join(appDir, "renderer"), { recursive: true });
await cp(join(root, "apps", "desktop", "dist", "assets"), join(appDir, "assets"), { recursive: true });
await writeFile(
  join(appDir, "package.json"),
  `${JSON.stringify({ name: "mc-ops", productName: "MC-Ops", version: pkg.version, description: pkg.description, main: "main.cjs" }, null, 2)}\n`,
);
await cp(join(root, "packages", "daemon", "dist", "daemon.cjs"), join(out, "resources", "daemon.cjs"));
await cp(join(root, "README.md"), join(out, "使用说明.md"));
await cp(join(root, "docs", "screenshots"), join(out, "docs", "screenshots"), { recursive: true });

// 使用带 16/24/32/48/64/128/256 多尺寸 PNG 条目的图标，供快捷方式和窗口统一使用。
await cp(join(root, "apps", "desktop", "src", "main", "assets", "icon.ico"), join(out, "MC-Ops.ico"));

await writeFile(
  join(out, "启动 MC-Ops.cmd"),
  [
    "@echo off",
    "rem Clear debug-only Electron mode before launching.",
    "set ELECTRON_RUN_AS_NODE=",
    'start "" "%~dp0MC-Ops.exe" %*',
    "",
  ].join("\r\n"),
  "utf8",
);

await writeFile(
  join(out, "安装.ps1"),
  "\uFEFF" + String.raw`param(
  [switch]$Uninstall,
  [switch]$PurgeData
)
$ErrorActionPreference = "Stop"
$source = Split-Path -Parent $MyInvocation.MyCommand.Path
$target = Join-Path $env:LOCALAPPDATA "Programs\MC-Ops"
$desktop = [Environment]::GetFolderPath("Desktop")
$startMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
$shell = New-Object -ComObject WScript.Shell
$shortcuts = @(
  (Join-Path $desktop "MC-Ops.lnk"),
  (Join-Path $startMenu "MC-Ops.lnk")
)

if ($Uninstall) {
  if (Get-Process -Name "MC-Ops" -ErrorAction SilentlyContinue) {
    Write-Error "MC-Ops 正在运行。请先从托盘退出应用（应用会先正常停止服务器），再执行卸载。"
    exit 1
  }
  foreach ($shortcut in $shortcuts) { Remove-Item $shortcut -Force -ErrorAction SilentlyContinue }
  if (Test-Path $target) { Remove-Item $target -Recurse -Force }
  if ($PurgeData) {
    $data = Join-Path $env:LOCALAPPDATA "MC-Ops"
    if (Test-Path $data) { Remove-Item $data -Recurse -Force }
  }
  Write-Host "MC-Ops 已卸载。$(if ($PurgeData) { '实例数据与备份也已删除。' } else { '实例数据保留在 %LOCALAPPDATA%\MC-Ops。' })"
  exit 0
}

if (Get-Process -Name "MC-Ops" -ErrorAction SilentlyContinue) {
  Write-Error "MC-Ops 正在运行。请先从托盘退出应用，再重新安装或升级。"
  exit 1
}

$sameLocation = [IO.Path]::GetFullPath($source).TrimEnd("\") -eq [IO.Path]::GetFullPath($target).TrimEnd("\")
if (-not $sameLocation) {
  $staging = "$target.new"
  $old = "$target.old"
  Remove-Item $staging, $old -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $staging | Out-Null
  try {
    Get-ChildItem $source -Force | ForEach-Object {
      Copy-Item $_.FullName -Destination $staging -Recurse -Force
    }
    if (Test-Path $target) { Rename-Item $target $old }
    try {
      Rename-Item $staging $target
    } catch {
      if (Test-Path $old) { Rename-Item $old $target -ErrorAction SilentlyContinue }
      throw
    }
    Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue
  } catch {
    Remove-Item $staging -Recurse -Force -ErrorAction SilentlyContinue
    throw
  }
}
foreach ($shortcut in $shortcuts) {
  New-Item -ItemType Directory -Force -Path (Split-Path $shortcut -Parent) | Out-Null
  $link = $shell.CreateShortcut($shortcut)
  $link.TargetPath = Join-Path $target "MC-Ops.exe"
  $link.WorkingDirectory = $target
  $link.IconLocation = (Join-Path $target "MC-Ops.ico") + ",0"
  $link.Description = "MC-Ops 本地 Minecraft 启动器与服务器工作台"
  $link.Save()
}
Write-Host "MC-Ops 已安装到 $target"
Write-Host "可以从桌面或开始菜单启动。"
`,
  "utf8",
);

await writeFile(
  join(out, "卸载.cmd"),
  [
    "@echo off",
    "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"%~dp0安装.ps1\" -Uninstall",
    "pause",
    "",
  ].join("\r\n"),
  "utf8",
);

process.stdout.write(`Packaged: ${out}\n`);
