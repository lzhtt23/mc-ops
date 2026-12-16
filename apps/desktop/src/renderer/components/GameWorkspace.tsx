import { useEffect, useState } from "react";
import { AlertTriangle, Box, ChevronRight, CircleStop, Download, ExternalLink, FileArchive, FolderOpen, Gamepad2, HardDrive, LoaderCircle, Package, Play, Plus, RefreshCw, Search, Settings2, ShieldAlert, Sparkles, TerminalSquare, Trash2, UserRound, Wrench } from "lucide-react";
import type { ContentFile, ContentKind, ContentProject, GameAccount, GameInstanceRecord, GameInstanceView, GameProgress, LogLine, McmodResource, ModEntry } from "@mcops/contracts";
import { bridge, errorMessage, rpc } from "../api";
import { ConfirmDialog } from "./Dialogs";

type GameTab = "overview" | "mods" | "content" | "ai" | "logs" | "settings";
const TABS: Array<{ id: GameTab; label: string; icon: React.ComponentType<{ size?: number }> }> = [
  { id: "overview", label: "概览", icon: Gamepad2 },
  { id: "mods", label: "Mods", icon: Package },
  { id: "content", label: "资源中心", icon: Download },
  { id: "ai", label: "AI 工坊", icon: Sparkles },
  { id: "logs", label: "日志", icon: TerminalSquare },
  { id: "settings", label: "设置", icon: Settings2 },
];
const STATUS_LABEL: Record<GameInstanceView["status"], string> = {
  not_installed: "待安装",
  installing: "安装中",
  ready: "可启动",
  running: "游戏中",
  error: "需要处理",
};

function formatTime(value?: string) {
  if (!value) return "尚未启动";
  return new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

interface Props {
  instances: GameInstanceView[];
  accounts: GameAccount[];
  activeAccountId: string;
  onlineAccountName: string | null;
  selectedId: string | null;
  logs: Record<string, LogLine[]>;
  progress: Record<string, GameProgress>;
  onSelect: (id: string | null) => void;
  onNew: () => void;
  onImport: () => void;
  onAccounts: () => void;
  onAccountsChanged: (accounts: GameAccount[]) => void;
  onActiveAccount: (id: string) => void;
  onToast: (message: string, kind?: "info" | "success" | "error") => void;
}

export default function GameWorkspace(props: Props) {
  const selected = props.instances.find((item) => item.id === props.selectedId) ?? null;
  const activeAccount = props.accounts.find((item) => item.id === props.activeAccountId) ?? null;
  const [tab, setTab] = useState<GameTab>("overview");
  const [busy, setBusy] = useState(false);
  const [mods, setMods] = useState<ModEntry[]>([]);
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => {
    setTab("overview");
    setMods([]);
  }, [selected?.id]);

  useEffect(() => {
    if (!selected || tab !== "mods") return;
    let active = true;
    rpc("games.mods.list", { id: selected.id })
      .then((list) => active && setMods(list))
      .catch((error) => props.onToast(errorMessage(error), "error"));
    return () => { active = false; };
  }, [selected?.id, tab]);

  const launch = async () => {
    if (!selected) return;
    if (!activeAccount && !props.onlineAccountName) {
      props.onToast("先添加并选择一个离线账户", "error");
      props.onAccounts();
      return;
    }
    setBusy(true);
    try {
      if (props.onlineAccountName) await rpc("games.launchMicrosoft", { id: selected.id });
      else await rpc("games.launch", { id: selected.id, accountId: activeAccount!.id });
      props.onToast("游戏进程已启动", "success");
    } catch (error) {
      props.onToast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await rpc("games.stop", { id: selected.id });
      props.onToast("已请求结束游戏进程", "info");
    } catch (error) {
      props.onToast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };
  const repair = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await rpc("games.repair", { id: selected.id });
      props.onToast("客户端修复完成", "success");
    } catch (error) {
      props.onToast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };
  const deleteGame = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await rpc("games.instances.delete", { id: selected.id, deleteFiles: selected.source === "managed" });
      props.onSelect(null);
      props.onToast("游戏实例已删除", "success");
      setDeleteOpen(false);
    } catch (error) {
      props.onToast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };

  if (!selected) {
    return <GameHome {...props} activeAccount={activeAccount} />;
  }
  const currentProgress = props.progress[selected.id];
  const installing = selected.status === "installing";
  const running = selected.status === "running";
  return (
    <>
      <header className="workspace-head game-head">
        <div className="instance-heading">
          <div className="heading-top"><span className={`status-pill ${running ? "running" : selected.status === "error" ? "crashed" : "stopped"}`}><span />{STATUS_LABEL[selected.status]}</span><span className="provider-chip">{selected.loader} · {selected.mcVersion}</span></div>
          <h1>{selected.name}</h1>
        </div>
        <div className="head-controls">
          <button className="account-chip" onClick={props.onAccounts}><UserRound size={15} /><span>{props.onlineAccountName ? `微软 · ${props.onlineAccountName}` : activeAccount?.name ?? "选择离线账户"}</span><ChevronRight size={13} /></button>
          {running ? (
            <button className="btn danger" onClick={() => void stop()} disabled={busy}><CircleStop size={15} /> 结束游戏</button>
          ) : (
            <button className="btn primary" onClick={() => void launch()} disabled={busy || installing || selected.status === "not_installed"}><Play size={15} fill="currentColor" /> {selected.status === "error" ? "修复后启动" : "开始游戏"}</button>
          )}
        </div>
      </header>
      <nav className="tabs">
        {TABS.map(({ id, label, icon: Icon }) => <button key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}><Icon size={16} />{label}</button>)}
      </nav>
      <div className="workspace-scroll">
        {installing && (
          <div className="install-card game-install-card">
            <div className="install-copy"><span className="install-icon"><LoaderCircle size={22} className="spin" /></span><div><h3>正在安装客户端</h3><p>{currentProgress?.message ?? "正在准备文件…"}</p></div></div>
            <div className="install-progress"><div className="progress-track"><span style={{ width: `${currentProgress?.percent ?? 3}%` }} /></div><strong>{currentProgress?.percent ?? 0}%</strong></div>
          </div>
        )}
        {tab === "overview" && <GameOverview selected={selected} progress={currentProgress} busy={busy} onLaunch={() => void launch()} onRepair={() => void repair()} onDelete={() => setDeleteOpen(true)} />}
        {tab === "mods" && <ModsPanel selected={selected} mods={mods} setMods={setMods} onToast={props.onToast} />}
        {tab === "content" && <ContentBrowser selected={selected} onToast={props.onToast} />}
        {tab === "ai" && <AiModStudio selected={selected} onToast={props.onToast} />}
        {tab === "logs" && <GameLogs logs={props.logs[selected.id] ?? []} selected={selected} />}
        {tab === "settings" && <GameSettings selected={selected} onToast={props.onToast} onRepair={() => void repair()} onDelete={() => setDeleteOpen(true)} />}
      </div>
      {deleteOpen && (
        <ConfirmDialog
          title={`删除「${selected.name}」？`}
          message={selected.source === "managed" ? "实例记录和独立存档目录会被删除，共享的客户端与资源文件保留。" : "只会移除 MC-Ops 中的实例记录，原 .minecraft 文件保持不变。"}
          confirmLabel="删除实例"
          danger
          busy={busy}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void deleteGame()}
        />
      )}
    </>
  );
}

const CONTENT_TABS: Array<{ id: ContentKind; label: string; hint: string }> = [
  { id: "mod", label: "模组", hint: "按实例加载器与 MC 版本筛选" },
  { id: "resourcepack", label: "资源包", hint: "材质与语言资源包" },
  { id: "shader", label: "光影", hint: "需要 Iris 或 OptiFine" },
];

function ContentBrowser({ selected, onToast }: { selected: GameInstanceView; onToast: Props["onToast"] }) {
  const [kind, setKind] = useState<ContentKind>("mod");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<ContentProject[]>([]);
  const [installed, setInstalled] = useState<ContentFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);
  const [shaderState, setShaderState] = useState<{ supported: boolean; reason: string } | null>(null);
  const [source, setSource] = useState<"modrinth" | "curseforge" | "mcmod">("modrinth");
  const [cfKey, setCfKey] = useState("");
  const [cfConfigured, setCfConfigured] = useState(false);
  const [mcmod, setMcmod] = useState<McmodResource[]>([]);

  const loadInstalled = async (nextKind: ContentKind) => {
    try { setInstalled(await rpc("games.content.list", { id: selected.id, kind: nextKind })); }
    catch { setInstalled([]); }
  };
  const search = async (nextKind = kind, text = query) => {
    setLoading(true);
    try {
      if (source === "mcmod") {
        const list = text.trim() ? await rpc("content.mcmod.search", { query: text, limit: 18 }) : [];
        setMcmod(list); setItems([]);
      } else {
        const list = await rpc("games.content.search", { query: text, kind: nextKind, mcVersion: selected.mcVersion, loader: selected.loader, limit: 18, source: source === "curseforge" ? "curseforge" : "modrinth" });
        setItems(list); setMcmod([]);
      }
    } catch (error) { onToast(errorMessage(error), "error"); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    void search(kind, ""); void loadInstalled(kind);
    if (kind === "shader") rpc("games.content.capabilities", { id: selected.id, kind }).then(setShaderState).catch(() => setShaderState(null));
    else setShaderState(null);
  }, [selected.id, kind, source]);
  useEffect(() => { rpc("content.settings.get", {}).then((cfg) => setCfConfigured(cfg.hasCurseForgeKey)).catch(() => undefined); }, []);

  const install = async (project: ContentProject) => {
    setInstalling(project.projectId);
    try {
      const files = await rpc("games.content.install", { id: selected.id, kind, projectId: project.projectId, source: source === "curseforge" ? "curseforge" : "modrinth" });
      setInstalled(files);
      onToast(`已安装 ${project.title}`, "success");
    } catch (error) { onToast(errorMessage(error), "error"); }
    finally { setInstalling(null); }
  };
  const saveCurseForgeKey = async () => {
    try {
      await rpc("content.settings.set", { curseForgeKey: cfKey });
      setCfConfigured(Boolean(cfKey.trim())); setCfKey(""); onToast("CurseForge 密钥已加密保存", "success");
    } catch (error) { onToast(errorMessage(error), "error"); }
  };
  return (
    <div className="tab-stack content-browser">
      <div className="section-head"><div><h3>下载模组与资源</h3><p>Modrinth 官方目录 · 自动按 {selected.mcVersion} 与 {selected.loader} 过滤 · 下载后校验 SHA-512</p></div><div className="head-actions"><button className="btn ghost small" onClick={() => void loadInstalled(kind)}><RefreshCw size={14} /> 已安装 {installed.length}</button></div></div>
      <div className="content-tabs">{CONTENT_TABS.map((item) => <button key={item.id} className={kind === item.id ? "active" : ""} onClick={() => { setKind(item.id); setQuery(""); }}><strong>{item.label}</strong><small>{item.hint}</small></button>)}</div>
      <div className="source-switch"><button className={source === "modrinth" ? "active" : ""} onClick={() => setSource("modrinth")}>Modrinth</button><button className={source === "curseforge" ? "active" : ""} onClick={() => setSource("curseforge")}>CurseForge</button><button className={source === "mcmod" ? "active" : ""} onClick={() => setSource("mcmod")}>MC百科</button><span>{source === "curseforge" ? (cfConfigured ? "CurseForge 密钥已加密保存" : "未配置密钥：可输入项目 slug（如 jei）直接检索") : source === "mcmod" ? "中文模组检索" : "开放 API · 无需密钥"}</span></div>
      {source === "curseforge" && <div className="cf-config"><input className="input" type="password" value={cfKey} onChange={(e) => setCfKey(e.target.value)} placeholder={cfConfigured ? "输入新密钥可覆盖已保存密钥" : "CurseForge API Key（x-api-key）"} /><button className="btn ghost small" onClick={() => void saveCurseForgeKey()}>保存密钥</button></div>}
      <div className="content-search"><div className="search-box"><Search size={15} /><input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void search()} placeholder={`搜索${CONTENT_TABS.find((item) => item.id === kind)?.label}…`} /></div><button className="btn primary small" onClick={() => void search()} disabled={loading}>{loading ? <LoaderCircle size={14} className="spin" /> : <Search size={14} />} 搜索</button></div>
      {source === "mcmod" ? (mcmod.length > 0 ? <div className="content-grid">{mcmod.map((item) => <article className="content-card" key={item.url}>{item.iconUrl ? <img src={item.iconUrl} alt="" referrerPolicy="no-referrer" /> : <span className="content-icon"><FileArchive size={20} /></span>}<div className="content-copy"><div className="content-title"><strong>{item.title}</strong><span>MC百科 · 模组</span></div><p>{item.summary || "MC百科模组条目"}</p><div className="content-meta"><span>MC百科模组</span>{item.snapshotAt && <span>快照 {item.snapshotAt}</span>}</div></div><button className="btn ghost small" onClick={() => void bridge.openExternal(item.url)}><ExternalLink size={14} /> 查看条目</button></article>)}</div> : <div className="backup-empty"><FileArchive size={32} strokeWidth={1.3} /><h4>{loading ? "正在读取 MC百科…" : "输入关键词检索 MC百科模组"}</h4><p>只返回 MC百科的模组（class）条目，点击可打开模组资料页。</p></div>) : (items.length > 0 ? <div className="content-grid">{items.map((project) => <article className="content-card" key={project.projectId}>{project.iconUrl ? <img src={project.iconUrl} alt="" referrerPolicy="no-referrer" /> : <span className="content-icon"><Package size={20} /></span>}<div className="content-copy"><div className="content-title"><strong>{project.title}</strong><span>{project.author}</span></div><p>{project.description}</p><div className="content-meta"><span>{project.downloads.toLocaleString()} 次下载</span><span>{project.categories.slice(0, 3).join(" · ")}</span></div></div><button className="btn primary small" onClick={() => void install(project)} disabled={installing !== null}>{installing === project.projectId ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />} 安装{installed.some((file) => file.fileName.toLowerCase().includes(project.slug.toLowerCase())) ? " / 更新" : ""}</button></article>)}</div> : <div className="backup-empty"><Package size={32} strokeWidth={1.3} /><h4>{loading ? `正在读取 ${source === "curseforge" ? "CurseForge" : "Modrinth"}…` : "没有找到匹配内容"}</h4><p>尝试更换关键词，或确认实例版本与加载器是否在对应资源源有支持。</p></div>)}
      {kind === "shader" && shaderState && source !== "mcmod" && <div className={`inline-alert ${shaderState.supported ? "neutral" : "warning"}`}><AlertTriangle size={14} /> {shaderState.reason}</div>}
      <div className="inline-alert neutral">{source === "modrinth" ? "Modrinth 必需前置模组会自动安装，可选依赖不会自动加入。" : source === "curseforge" ? (cfConfigured ? "CurseForge 使用应用内加密保存的 API Key；必需前置自动解析本轮只对 Modrinth 启用。" : "CurseForge 未配置 API Key 时走公开 CFWidget 数据：可输入项目 slug 或 CurseForge 链接直接查找并安装，关键词搜索需要官方 API Key。") : "MC百科接入仅检索模组条目，提供中文资料索引；不直接托管模组下载文件。"} 光影需要 Iris 或 OptiFine；资源包与光影下载到实例对应目录。</div>
    </div>
  );
}

function AiModStudio({ selected, onToast }: { selected: GameInstanceView; onToast: Props["onToast"] }) {
  const initialId = selected.name.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 30) || "my_mod";
  const [baseUrl, setBaseUrl] = useState("http://127.0.0.1:11434/v1");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [modName, setModName] = useState("我的新模组");
  const [modId, setModId] = useState(initialId.length >= 2 ? initialId : "my_mod");
  const [packageName, setPackageName] = useState("com.example.mymod");
  const [className, setClassName] = useState("MyMod");
  const [prompt, setPrompt] = useState("添加一个简单的自定义物品，并在玩家第一次进入世界时给出提示。");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ summary: string; projectDir: string; files: string[]; note: string } | null>(null);
  const [buildLog, setBuildLog] = useState("");
  const [jarPath, setJarPath] = useState("");

  useEffect(() => {
    rpc("ai.settings.get", {}).then((config) => { setBaseUrl(config.baseUrl); setModel(config.model); setHasKey(config.hasKey); }).catch(() => undefined);
  }, []);
  const save = async () => {
    try {
      await rpc("ai.settings.set", { baseUrl, model, ...(apiKey ? { apiKey } : {}) });
      setHasKey(hasKey || Boolean(apiKey)); setApiKey(""); onToast("AI 接口配置已保存", "success");
    } catch (error) { onToast(errorMessage(error), "error"); }
  };
  const generate = async () => {
    setBusy(true);
    try {
      const value = await rpc("ai.generate", { modName, modId, packageName, className, mcVersion: selected.mcVersion, prompt });
      setResult(value); setBuildLog(""); setJarPath(""); onToast("AI 已生成模组项目源码", "success");
    } catch (error) { onToast(errorMessage(error), "error"); }
    finally { setBusy(false); }
  };
  const build = async () => {
    if (!result) return;
    setBusy(true);
    try {
      const output = await rpc("ai.build", { projectDir: result.projectDir });
      setBuildLog(output.log); setJarPath(output.jarPath ?? "");
      onToast(output.ok ? "Gradle 构建成功" : "Gradle 构建失败，请查看日志", output.ok ? "success" : "error");
    } catch (error) { onToast(errorMessage(error), "error"); }
    finally { setBusy(false); }
  };
  const installBuilt = async () => {
    if (!result) return;
    setBusy(true);
    try {
      const output = await rpc("ai.installBuilt", { projectDir: result.projectDir, id: selected.id });
      onToast(`已安装到 Mods：${output.jarPath}`, "success");
    } catch (error) { onToast(errorMessage(error), "error"); }
    finally { setBusy(false); }
  };
  return (
    <div className="tab-stack ai-studio">
      <div className="section-head"><div><h3>AI 模组工作台</h3><p>OpenAI 兼容接口 · Fabric Loom 项目模板 · 生成源码保存到隔离的 ai-projects 目录</p></div><button className="btn ghost small" onClick={() => void save()}><Sparkles size={14} /> 保存接口配置</button></div>
      <section className="panel settings-panel ai-provider">
        <div className="settings-grid"><div className="field-block span-2"><label className="field-label">AI 接口地址（OpenAI 兼容）</label><input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://127.0.0.1:11434/v1" /></div><div className="field-block"><label className="field-label">模型 ID</label><input className="input mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder="例如 qwen2.5-coder:7b" /></div><div className="field-block"><label className="field-label">API Key（可选）</label><input className="input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={hasKey ? "已安全保存，留空保持不变" : "本地 Ollama 可留空"} /></div></div>
      </section>
      <section className="panel settings-panel">
        <div className="settings-grid"><div className="field-block"><label className="field-label">模组名称</label><input className="input" value={modName} onChange={(e) => setModName(e.target.value)} /></div><div className="field-block"><label className="field-label">Mod ID</label><input className="input mono" value={modId} onChange={(e) => setModId(e.target.value)} /></div><div className="field-block"><label className="field-label">Java 包名</label><input className="input mono" value={packageName} onChange={(e) => setPackageName(e.target.value)} /></div><div className="field-block"><label className="field-label">主类名</label><input className="input mono" value={className} onChange={(e) => setClassName(e.target.value)} /></div></div>
        <div className="field-block"><label className="field-label">想制作什么功能？</label><textarea className="input jvm-textarea" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="描述玩法、触发条件、需要的物品/命令…" /></div>
        <div className="ai-generate-row"><span className="field-hint">目标实例：{selected.mcVersion} · {selected.loader}。当前首期只生成 Fabric 项目源码，不会自动把未构建源码放进 Mods。</span><button className="btn primary" onClick={() => void generate()} disabled={busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />} {busy ? "AI 正在编写…" : "生成 Fabric 项目"}</button></div>
      </section>
      {result && <section className="panel ai-result"><div className="section-head"><div><h3>生成结果</h3><p>{result.summary}<br /><span className="mono">{result.projectDir}</span></p></div></div><div className="ai-file-list">{result.files.map((file) => <span key={file} className="mono"><FileArchive size={12} /> {file}</span>)}</div><div className="inline-alert neutral"><AlertTriangle size={14} /> {result.note}</div><div className="ai-generate-row"><button className="btn primary" onClick={() => void build()} disabled={busy}><LoaderCircle size={14} className={busy ? "spin" : ""} /> 使用 Gradle 构建</button><button className="btn ghost" onClick={() => void installBuilt()} disabled={busy || !jarPath}>确认安装到 Mods</button>{jarPath && <span className="field-hint mono">{jarPath}</span>}</div>{buildLog && <pre className="ai-build-log">{buildLog}</pre>}</section>}
    </div>
  );
}

function GameHome({ instances, activeAccount, onlineAccountName, onNew, onImport, onSelect, onAccounts, onActiveAccount, activeAccountId }: Props & { activeAccount: GameAccount | null }) {
  const recent = [...instances].sort((a, b) => (b.lastPlayedAt ?? b.createdAt).localeCompare(a.lastPlayedAt ?? a.createdAt));
  const primary = recent[0];
  return (
    <div className="game-home">
      <div className="game-home-head">
        <div><span className="eyebrow">GAME LIBRARY</span><h1>启动你的世界。</h1><p>离线账户、独立实例、原版与模组环境。所有文件留在本机。</p></div>
        <div className="game-home-actions">
          <button className="account-chip" onClick={onAccounts}><UserRound size={15} />{onlineAccountName ? `微软 · ${onlineAccountName}` : activeAccount?.name ?? "添加离线账户"}</button>
          <button className="btn ghost" onClick={onImport}><FolderOpen size={15} /> 导入 .minecraft</button>
          <button className="btn primary" onClick={onNew}><Plus size={15} /> 安装游戏</button>
        </div>
      </div>
      {primary ? (
        <section className="continue-card">
          <div className="continue-art"><Gamepad2 size={38} strokeWidth={1.4} /><span className="continue-grid" /></div>
          <div className="continue-copy">
            <span className="eyebrow">CONTINUE</span>
            <h2>{primary.name}</h2>
            <p>{primary.loader} · {primary.mcVersion} · {primary.memoryMb} MB · 上次启动 {formatTime(primary.lastPlayedAt)}</p>
            <div className="continue-actions">
              <button className="btn primary large" onClick={() => onSelect(primary.id)}><Play size={16} fill="currentColor" /> 继续游戏</button>
              <button className="btn ghost" onClick={onNew}><Plus size={15} /> 新建实例</button>
            </div>
          </div>
        </section>
      ) : (
        <section className="game-empty">
          <div className="game-empty-icon"><Box size={32} strokeWidth={1.4} /></div>
          <h2>游戏库还是空的</h2>
          <p>安装一个原版或 Fabric 版本，或者导入现有 `.minecraft`。已有 PCL2 版本可以直接引用。</p>
          <div><button className="btn primary" onClick={onNew}><Plus size={15} /> 安装游戏</button><button className="btn ghost" onClick={onImport}><FolderOpen size={15} /> 导入现有版本</button></div>
        </section>
      )}
      {instances.length > 0 && (
        <section className="library-section">
          <div className="section-head"><div><h3>全部实例</h3><p>{instances.length} 个本地游戏实例</p></div></div>
          <div className="game-card-grid">
            {recent.map((game) => (
              <button key={game.id} className="game-card" onClick={() => onSelect(game.id)}>
                <div className="game-card-top"><span className={`status-dot ${game.status === "running" ? "running" : game.status === "error" ? "crashed" : ""}`} /><span>{STATUS_LABEL[game.status]}</span><ChevronRight size={15} /></div>
                <h4>{game.name}</h4>
                <p>{game.loader} · {game.mcVersion}</p>
                <div className="game-card-foot"><span>{game.source === "imported" ? "引用型" : "托管"}</span><span>{game.memoryMb} MB</span></div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function GameOverview({ selected, progress, busy, onLaunch, onRepair, onDelete }: { selected: GameInstanceView; progress?: GameProgress; busy: boolean; onLaunch: () => void; onRepair: () => void; onDelete: () => void }) {
  return (
    <div className="tab-stack">
      {selected.diagnostic && (
        <section className="crash-banner"><ShieldAlert size={22} /><div><h3>{selected.diagnostic.title}</h3><p>{selected.diagnostic.detail}</p><p>建议：{selected.diagnostic.suggestions.join("；")}</p></div></section>
      )}
      <div className="stat-grid game-stat-grid">
        <article className="stat-card feature game-play-card">
          <div className="stat-top"><span className={`status-orb ${selected.status === "running" ? "running" : selected.status === "error" ? "crashed" : ""}`} /><span className="stat-label">{STATUS_LABEL[selected.status]}</span>{selected.pid && <span className="pid-pill">PID {selected.pid}</span>}</div>
          <p className="stat-hint">{selected.status === "running" ? "游戏进程正在运行，可以切回游戏窗口。" : selected.lastError ?? "启动前会检查 Java、客户端文件与离线账户。"}</p>
          <div className="hero-actions">
            <button className="btn primary large" onClick={onLaunch} disabled={busy || selected.status === "installing" || selected.status === "not_installed"}><Play size={16} fill="currentColor" /> 开始游戏</button>
            <button className="btn ghost" onClick={onRepair} disabled={busy || selected.source !== "managed"}><Wrench size={15} /> 修复</button>
          </div>
        </article>
        <article className="stat-card"><div className="stat-icon"><Package size={17} /></div><span className="stat-label">游戏版本</span><strong className="stat-value local">{selected.mcVersion}</strong><p className="stat-hint">{selected.loader}{selected.loaderVersion ? ` ${selected.loaderVersion}` : ""}</p></article>
        <article className="stat-card"><div className="stat-icon"><HardDrive size={17} /></div><span className="stat-label">最大内存</span><strong className="stat-value">{selected.memoryMb}<small>MB</small></strong><p className="stat-hint">Java {selected.javaMajor}</p></article>
        <article className="stat-card"><div className="stat-icon"><Gamepad2 size={17} /></div><span className="stat-label">上次启动</span><strong className="stat-value local">{selected.lastPlayedAt ? formatTime(selected.lastPlayedAt).split(" ")[0] : "尚未"}</strong><p className="stat-hint">{selected.source === "imported" ? "引用现有安装" : "MC-Ops 托管实例"}</p></article>
      </div>
      <div className="overview-columns">
        <section className="panel"><div className="panel-heading"><h3>实例档案</h3><span className="provider-tag">{selected.loader}</span></div>
          <dl className="info-list">
            <div><dt><FolderOpen size={15} /> 游戏目录</dt><dd className="mono path-text" title={selected.gameDir}>{selected.gameDir}</dd></div>
            <div><dt><FileArchive size={15} /> 版本 ID</dt><dd className="mono">{selected.versionId}</dd></div>
            <div><dt><HardDrive size={15} /> 共享仓库</dt><dd className="mono path-text" title={selected.rootDir}>{selected.rootDir}</dd></div>
            <div><dt><Box size={15} /> 来源</dt><dd>{selected.source === "imported" ? "引用现有 .minecraft" : "MC-Ops 安装"}</dd></div>
          </dl>
        </section>
        <section className="panel"><div className="panel-heading"><h3>启动状态</h3></div>
          <div className="game-health">
            <div><span>账户</span><strong>离线模式</strong></div>
            <div><span>Java</span><strong>主版本 {selected.javaMajor}</strong></div>
            <div><span>窗口</span><strong>{selected.width}×{selected.height}{selected.fullscreen ? " · 全屏" : ""}</strong></div>
            <div><span>安装</span><strong>{selected.install ? "文件清单已记录" : "引用原安装"}</strong></div>
          </div>
          {progress && !progress.done && <div className="inline-alert neutral"><LoaderCircle size={15} className="spin" /> {progress.message}</div>}
          <button className="btn ghost small danger-text game-delete-btn" onClick={onDelete}><Trash2 size={14} /> 删除实例</button>
        </section>
      </div>
    </div>
  );
}

function ModsPanel({ selected, mods, setMods, onToast }: { selected: GameInstanceView; mods: ModEntry[]; setMods: (mods: ModEntry[]) => void; onToast: Props["onToast"] }) {
  const call = async (action: () => Promise<ModEntry[]>, success: string) => {
    try {
      setMods(await action());
      onToast(success, "success");
    } catch (error) {
      onToast(errorMessage(error), "error");
    }
  };
  const importLocal = async () => {
    const source = await bridge.selectJar();
    if (source) await call(() => rpc("games.mods.import", { id: selected.id, sourcePath: source }), "模组已导入");
  };
  return (
    <div className="tab-stack">
      <div className="section-head"><div><h3>本地 Mods</h3><p>启停只重命名文件；移除会先放入实例的 trash/mods 目录。</p></div><div className="head-actions"><button className="btn ghost small" onClick={() => void importLocal()}><Plus size={14} /> 导入 jar</button><button className="btn ghost small" onClick={() => void call(() => rpc("games.mods.list", { id: selected.id }), "已刷新")}><RefreshCw size={14} /> 刷新</button></div></div>
      {!mods.length ? <div className="backup-empty"><Package size={32} strokeWidth={1.3} /><h4>Mods 文件夹为空</h4><p>当前版本没有本地模组。把 jar 放入游戏目录的 mods 文件夹，或使用导入功能。</p></div> : (
        <div className="backup-list">
          {mods.map((mod) => (
            <article className="backup-row" key={mod.fileName}>
              <div className="backup-kind"><Package size={18} /></div>
              <div className="backup-main"><div className="backup-title"><strong>{mod.fileName.replace(/\.disabled$/i, "")}</strong>{!mod.enabled && <span className="kind-badge">已停用</span>}</div><div className="backup-meta"><span>{(mod.size / 1048576).toFixed(2)} MB</span><span>{mod.sha1.slice(0, 12)}…</span></div></div>
              <div className="backup-actions">
                <button className="btn ghost small" onClick={() => void call(() => rpc("games.mods.setEnabled", { id: selected.id, fileName: mod.fileName, enabled: !mod.enabled }), mod.enabled ? "已停用模组" : "已启用模组")}>{mod.enabled ? "停用" : "启用"}</button>
                <button className="btn ghost small danger-text" onClick={() => void call(() => rpc("games.mods.remove", { id: selected.id, fileName: mod.fileName }), "模组已移入回收目录")}><Trash2 size={14} /></button>
              </div>
            </article>
          ))}
        </div>
      )}
      <div className="inline-alert neutral">远程模组浏览与下载属于后续阶段；本页只管理已有 jar。</div>
    </div>
  );
}

function GameLogs({ logs, selected }: { logs: LogLine[]; selected: GameInstanceView }) {
  const exportLogs = () => {
    const url = URL.createObjectURL(new Blob([logs.map((line) => `${line.ts} [${line.stream}] ${line.text}`).join("\n")], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${selected.name}-game.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="tab-stack console-tab">
      <div className="console-toolbar"><span className="stat-label">{selected.name} · 启动日志</span><div className="toolbar-spacer" /><button className="btn ghost small" onClick={exportLogs} disabled={!logs.length}><Download size={14} /> 导出</button></div>
      <div className="console-window">
        {logs.length ? logs.map((line) => <div key={line.seq} className={`log-line ${line.stream}`}><span className="log-no">{String(line.seq).padStart(4, "0")}</span><span className="log-time">{new Date(line.ts).toLocaleTimeString("zh-CN", { hour12: false })}</span><span className="log-text">{line.text}</span></div>) : <div className="console-empty"><TerminalSquare size={30} strokeWidth={1.4} /><p>启动游戏后，日志会出现在这里。</p></div>}
      </div>
    </div>
  );
}

function GameSettings({ selected, onToast, onRepair, onDelete }: { selected: GameInstanceView; onToast: Props["onToast"]; onRepair: () => void; onDelete: () => void }) {
  const [name, setName] = useState(selected.name);
  const [memory, setMemory] = useState(String(selected.memoryMb));
  const [width, setWidth] = useState(String(selected.width));
  const [height, setHeight] = useState(String(selected.height));
  const [fullscreen, setFullscreen] = useState(selected.fullscreen);
  const [jvm, setJvm] = useState(selected.extraJvmArgs);
  const [javaPath, setJavaPath] = useState(selected.javaPath ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(selected.name);
    setMemory(String(selected.memoryMb));
    setWidth(String(selected.width));
    setHeight(String(selected.height));
    setFullscreen(selected.fullscreen);
    setJvm(selected.extraJvmArgs);
    setJavaPath(selected.javaPath ?? "");
  }, [selected.id]);
  const save = async () => {
    setBusy(true);
    try {
      await rpc("games.instances.update", { id: selected.id, patch: { name, memoryMb: Number(memory), width: Number(width), height: Number(height), fullscreen, extraJvmArgs: jvm, javaPath: javaPath.trim() } });
      onToast("游戏设置已保存", "success");
    } catch (error) {
      onToast(errorMessage(error), "error");
    } finally { setBusy(false); }
  };
  return (
    <div className="tab-stack">
      <div className="section-head"><div><h3>启动设置</h3><p>更改会写回本地实例记录；下次启动生效。</p></div><button className="btn primary small" onClick={() => void save()} disabled={busy}>{busy ? "正在保存…" : "保存设置"}</button></div>
      <section className="panel settings-panel">
        <div className="settings-grid"><div className="field-block span-2"><label className="field-label">实例名称</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div><div className="field-block"><label className="field-label">最大内存 MB</label><input className="input mono" value={memory} onChange={(e) => setMemory(e.target.value.replace(/\D/g, ""))} /></div><div className="field-block"><label className="field-label">窗口宽度</label><input className="input mono" value={width} onChange={(e) => setWidth(e.target.value.replace(/\D/g, ""))} /></div><div className="field-block"><label className="field-label">窗口高度</label><input className="input mono" value={height} onChange={(e) => setHeight(e.target.value.replace(/\D/g, ""))} /></div></div>
        <div className="setting-switches"><label className="setting-toggle"><span><strong>全屏启动</strong><small>启动时附加全屏参数。</small></span><button type="button" role="switch" aria-checked={fullscreen} className={`switch ${fullscreen ? "on" : ""}`} onClick={() => setFullscreen((v) => !v)}><span /></button></label></div>
        <div className="field-block"><label className="field-label">Java 可执行文件（留空自动选择主版本 {selected.javaMajor}）</label><input className="input mono" value={javaPath} onChange={(e) => setJavaPath(e.target.value)} placeholder="例如 C:\Program Files\Eclipse Adoptium\jre-21\bin\java.exe" /></div>
        <div className="field-block"><label className="field-label">额外 JVM 参数</label><textarea className="input mono jvm-textarea" value={jvm} onChange={(e) => setJvm(e.target.value)} placeholder="-XX:+UseG1GC" /></div>
      </section>
      <section className="panel">
        <div className="section-head"><div><h3>维护</h3><p>修复只对 MC-Ops 托管实例开放；引用型实例请维护原安装。</p></div><div className="head-actions"><button className="btn ghost small" onClick={onRepair} disabled={selected.source !== "managed"}><Wrench size={14} /> 修复文件</button><button className="btn ghost small danger-text" onClick={onDelete}><Trash2 size={14} /> 删除实例</button></div></div>
      </section>
    </div>
  );
}
