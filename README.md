# MC-Ops

本地 Minecraft Java 版启动器与服务器工作台。界面与常驻后台服务分离：关闭窗口后服务器继续运行；游戏启动器和开服管理共用一个桌面入口。

![MC-Ops 0.3.0](docs/promo/01-hero.jpg)

[![MC-Ops 0.3.0 完整功能巡览](docs/promo/full-tour-poster.jpg)](docs/promo/MC-Ops-0.3.0-full-tour.mp4)

> 41 秒 1080p 完整功能巡览：[在线播放 / 下载](docs/promo/MC-Ops-0.3.0-full-tour.mp4) · 19 秒短版：[预告片](docs/promo/MC-Ops-0.3.0-promo.mp4)

> **MC-Ops** 把版本安装、正版/离线启动、模组与资源下载、皮肤披风、AI 模组创作和服务器管理收进一个本地桌面入口。数据保存在本机，窗口关闭后服务器继续运行。

> 当前版本为 **0.3.0 预览版**。在 0.2.0 离线启动器基础上新增微软正版登录底座、Forge/NeoForge 官方安装器接入、Modrinth 资源中心与必需依赖安装、皮肤/披风工作室、AI 模组源码生成。部分需要真实账号或外部网络的链路仍需实际环境验收，详见“当前验证状态”。

## 界面预览

![游戏库](docs/screenshots/08-game-library.jpg)

![安装游戏](docs/screenshots/09-game-wizard.jpg)

![导入的 Forge 客户端实际运行](docs/screenshots/11-forge-running.jpg)

![服务端概览](docs/screenshots/03-overview.jpg)

## 游戏启动器

### 0.3.0 新增

![MC-Ops 功能总览](docs/promo/02-features.jpg)

- 微软正版账户：BYO Azure Client ID、设备码登录、Xbox/XSTS/Minecraft 会话、加密刷新、在线启动与服务器加入。
- Forge / NeoForge：官方版本目录、官方 installer 下载校验、原版基底、`--installClient` 静默安装和生成版本注册。
- Modrinth 资源中心：模组、资源包、光影搜索与版本过滤，SHA-512 校验、原子安装、必需前置模组递归安装。
- 光影前置检测：Iris、Oculus、OptiFine。
- 皮肤与披风工作室：公开玩家查询、纹理下载、64×64 像素编辑器、正版皮肤上传/恢复、披风列表/切换/隐藏。
- AI 模组工坊：OpenAI 兼容接口或本机 Ollama、加密保存 API Key、Fabric Loom 项目模板、生成主类源码并保存到隔离项目目录。
- AI 工坊会在生成时从 Fabric Meta / Modrinth 解析目标版本的 Yarn 映射、Fabric Loader 和 Fabric API 版本，并写入 Gradle 配置。

- 游戏库 / 服务器双模式；游戏模式默认进入，保留原服务器实例列表。
- 多个离线账户；离线 UUID 按 `OfflinePlayer:<name>` 规则生成，界面明确标注离线模式。
- 正式版原版客户端安装：版本 JSON、client jar、库、natives、资源索引与资源对象，全部使用 SHA-1 校验和原子落盘。
- Fabric / Quilt 安装：读取加载器 meta profile，与父版本合并后安装库；共享客户端仓库，游戏存档目录按实例隔离。
- 导入现有 `.minecraft`：原版、Fabric、Quilt、Forge、NeoForge 版本均可扫描；引用型导入不复制文件、不修改原安装。
- 现代与旧版启动参数：`inheritsFrom`、OS/arch/features 规则、`arguments` 与 `minecraftArguments`、natives、classpath 和服务器自动加入。
- 游戏进程会话、日志、退出码、基础崩溃诊断和强制结束；关闭主窗口后游戏继续运行。
- 本地 Mods：列表、启用/停用、导入 jar、移入回收目录；重复文件只提示，不自动删除。
- 服务器概览可在服务端运行时启动游戏并加入本机端口（需已有游戏实例和离线账户）。

## 开服与管服

- 原版 Vanilla / Paper 一键安装，支持 1.20.6 以上正式版本。
- 自动检测本机 Java 21；缺失时从 Adoptium 获取并校验 Temurin JRE，支持公共镜像优先与官方回退。
- 下载均校验上游 SHA-1 / SHA-256；半成品不会被启动。Paper 首次启动所需的原版 jar 会在安装阶段预取并再次校验。
- 显式 EULA 确认，不预勾选、不代替用户接受。
- 多实例、独立目录、端口冲突检查、启动/停止/重启、崩溃退出码、日志与命令控制台。
- 可选崩溃自动重启，带 5 分钟窗口熔断；手动停止不会触发。
- 玩家在线名单、OP、白名单、封禁/解禁、踢出；命令执行后会读回名单文件确认。
- `server.properties` 可视化编辑，保留注释、顺序、CRLF 和未知键；外部修改冲突会阻止覆盖。
- 世界与配置备份：运行中先 `save-off` + `save-all flush`，确认落盘后打包；恢复前自动生成当前状态备份，失败回滚。
- 备份固定、保留最近 10 份非固定普通备份、每 6/12/24/48/168 小时自动备份。
- Windows 托盘常驻、退出前确认并请求正常停服；后台服务异常退出后，下次启动会识别并清理带实例标记的残留 Java 进程。

## 尚未覆盖

- 真实微软 Azure Client ID 登录、皮肤上传、披风切换和正版服务器加入尚未做真机验收。
- Forge/NeoForge 自动安装已完成代码接入，真实全链路安装启动尚未验收。
- CurseForge 已作为可选源接入，需要环境变量 `CURSEFORGE_API_KEY`；未配置时使用 Modrinth。
- AI 工坊已接入 `gradle build`、构建日志展示和“确认安装到 Mods”；需要本机 Gradle 或环境变量 `MCOPS_GRADLE`，真实完整构建尚未验收，未构建源码不会放进 Mods。
- 整合包导入、世界管理。
- 基岩版、联机大厅、皮肤、自动更新、商店分发。
- 公网穿透、端口映射、云主机托管、多人协作或远程管理。

服务器默认监听 `127.0.0.1`，可在实例设置中开启局域网监听。公网暴露需要用户自行配置防火墙、反向代理和访问控制。

## 运行与构建

![MC-Ops 0.3.0 发布图](docs/promo/03-release.jpg)

环境：Windows 10/11 x64、Node.js 22+、pnpm 11。

```powershell
pnpm install
# 如果 pnpm 未执行 Electron 安装脚本：
node apps/desktop/node_modules/electron/install.js

pnpm typecheck
pnpm test
pnpm build
```

开发时界面与 Electron 可分开启动：

```powershell
pnpm --filter @mcops/daemon dev
$env:VITE_DEV_SERVER_URL="http://127.0.0.1:5173"; pnpm --filter @mcops/desktop dev
```

生产验证：

```powershell
$env:MCOPS_DATA_DIR="$PWD\.tmp-data\dev"
pnpm --filter @mcops/desktop start
```

打包便携目录：

```powershell
node scripts/package-win.mjs
# 输出 release/MC-Ops-0.3.0-win-x64
```

需要指定 Electron 运行时目录时，设置 `MCOPS_ELECTRON_DIST` 到包含 `electron.exe` 的 `dist` 目录。

## 数据位置

默认数据根：`%LOCALAPPDATA%\MC-Ops`

- `state.json`：服务端实例清单（原子写入，上一版为 `.bak`）。
- `runtimes/`：MC-Ops 管理的 Java 运行时。
- `logs/<instance-id>/server.log`：轮转服务端日志。
- `backups/<instance-id>/`：服务器备份归档与元数据。
- `run/<instance-id>.json`：运行中的 Java PID 标记，用于异常退出后的残留识别。
- `minecraft/`：客户端共享仓库（versions、libraries、assets）。
- `games/state.json`：游戏实例与离线账户清单。
- `games/<instance-id>/game/`：托管游戏实例的存档、mods 和配置。
- `logs/games/<instance-id>/game.log`：游戏启动日志。

实例世界、配置与游戏存档位于创建时选择的目录。卸载程序默认保留此数据，`-PurgeData` 才会删除。

## 安全与可靠性

- 渲染进程启用上下文隔离、沙箱、CSP，关闭 Node 集成；文件与进程操作只在后台服务中执行。
- 后台服务仅通过每用户命名管道通信，连接需随机令牌；不监听 TCP。
- 子进程使用参数数组启动，不经过 shell；玩家名、命令、配置值、版本 ID 和离线名称均校验。
- 实例目录必须是空目录；拒绝删除磁盘根目录、用户主目录和数据根目录。
- 备份归档校验 SHA-256，恢复时拒绝绝对路径、`..` 和链接条目。
- 客户端库路径、版本 ID 和 natives 解压均做相对路径与路径穿越检查；下载文件只有匹配上游哈希后才激活。
- 导入的 Forge/NeoForge 版本会作为本地 Java 程序启动；只导入用户明确选择的 `.minecraft`，不自动扫描未知目录。
- 已知限制：Windows 被强制结束时无法由应用立即回收 Java 子进程；下次启动后台服务时会依据 PID 与 `-Dmcops.instance` 标记清理对应进程树。

## 当前验证状态

- TypeScript 全量类型检查通过。
- 41 项单元/集成测试通过，新增认证设备码/刷新/在线启动参数、Modrinth 搜索/哈希/依赖、CurseForge 搜索/SHA-1、光影前置、皮肤纹理/上传请求、AI 模板/JSON 生成等测试。
- 已完成真实 Paper 1.21.1 与 Vanilla 1.21.1 服务端联调。
- 已完成真实 `1.20.1-Forge_47.4.4` 引用导入并发起游戏，窗口标题为 `Minecraft* Forge 1.20.1`，日志显示 `Setting user: Alex_01`。
- 已完成真实 Vanilla 1.21.5 托管安装：版本 JSON、client jar、库、4200 个资源对象及资源索引校验完成，LaunchPlan 生成 85 项 classpath。
- 已实测打包后的安装目录版本：窗口、后台服务、托盘与独立数据目录均可启动。
- 真实客户端加入服务器、多人并发、长时间运行、公网环境和安装包签名不在本轮自动验收范围内。

## 测试

```powershell
pnpm test
```

真实联网验收不默认执行，避免普通测试依赖 Mojang/Paper/GitHub 网络。可用界面手动完成，或按 `packages/daemon/test/daemon.integration.test.ts` 和 `packages/minecraft-client/test/client.test.ts` 的流程扩展。

## 许可证

本项目使用 MIT License，与 `tts_reader` 阅读器项目一致。详见 [LICENSE](LICENSE)。

Copyright (c) 2026 Lzh1106
