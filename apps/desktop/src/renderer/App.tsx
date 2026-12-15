import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Archive, Blocks, ChevronRight, CircleStop, FileCog, Gamepad2, Gauge, HardDriveDownload, LoaderCircle, Play, Plus, Power, RefreshCw, RotateCw, Server, TerminalSquare, Users, X } from "lucide-react";
import type { DaemonInfo, DaemonMessage, GameAccount, GameInstanceView, GameProgress, InstanceRecord, InstanceView, LogLine, OperationProgress } from "@mcops/contracts";
import { bridge, errorMessage, rpc } from "./api";
import Wizard from "./components/Wizard";
import OverviewTab from "./components/OverviewTab";
import ConsoleTab from "./components/ConsoleTab";
import PlayersTab from "./components/PlayersTab";
import PropertiesTab from "./components/PropertiesTab";
import BackupsTab from "./components/BackupsTab";
import { EulaDialog } from "./components/Dialogs";
import GameWorkspace from "./components/GameWorkspace";
import GameWizard from "./components/GameWizard";
import ImportGameDialog from "./components/ImportGameDialog";
import AccountDialog from "./components/AccountDialog";

type TabId = "overview" | "console" | "players" | "properties" | "backups";
type ToastKind = "info" | "success" | "error";
interface Toast { id: number; message: string; kind: ToastKind }

const TABS: Array<{ id: TabId; label: string; icon: React.ComponentType<{ size?: number }> }> = [
  { id: "overview", label: "概览", icon: Gauge },
  { id: "console", label: "控制台", icon: TerminalSquare },
  { id: "players", label: "玩家", icon: Users },
  { id: "properties", label: "配置", icon: FileCog },
  { id: "backups", label: "备份", icon: HardDriveDownload },
];

const STATUS_LABEL: Record<InstanceView["status"], string> = {
  stopped: "已停止",
  starting: "启动中",
  running: "运行中",
  stopping: "停止中",
  crashed: "异常退出",
};

function mergeLogs(existing: LogLine[], incoming: LogLine[]): LogLine[] {
  if (!existing.length) return incoming.slice(-5000);
  const map = new Map<number, LogLine>();
  for (const line of existing) map.set(line.seq, line);
  for (const line of incoming) map.set(line.seq, line);
  return [...map.values()].sort((a, b) => a.seq - b.seq).slice(-5000);
}

function replaceInstance(list: InstanceView[], next: InstanceView): InstanceView[] {
  const index = list.findIndex((i) => i.id === next.id);
  if (index < 0) return [...list, next];
  const copy = [...list];
  copy[index] = next;
  return copy;
}

function replaceGame(list: GameInstanceView[], next: GameInstanceView): GameInstanceView[] {
  const index = list.findIndex((item) => item.id === next.id);
  if (index < 0) return [...list, next];
  const copy = [...list];
  copy[index] = next;
  return copy;
}

export default function App() {
  const [daemon, setDaemon] = useState<DaemonInfo | null>(null);
  const [bootError, setBootError] = useState("");
  const [instances, setInstances] = useState<InstanceView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("overview");
  const [logs, setLogs] = useState<Record<string, LogLine[]>>({});
  const [progress, setProgress] = useState<Record<string, OperationProgress>>({});
  const [wizardOpen, setWizardOpen] = useState(false);
  const [eulaOpen, setEulaOpen] = useState(false);
  const [eulaBusy, setEulaBusy] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [mode, setMode] = useState<"games" | "servers">("games");
  const [games, setGames] = useState<GameInstanceView[]>([]);
  const [accounts, setAccounts] = useState<GameAccount[]>([]);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);
  const [gameLogs, setGameLogs] = useState<Record<string, LogLine[]>>({});
  const [gameProgress, setGameProgress] = useState<Record<string, GameProgress>>({});
  const [activeAccountId, setActiveAccountId] = useState(() => localStorage.getItem("mcops.activeAccount") ?? "");
  const [gameWizardOpen, setGameWizardOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [msAccount, setMsAccount] = useState<{ profile: { id: string; name: string } } | null>(null);
  const toastSeq = useRef(1);

  const notify = useCallback((message: string, kind: ToastKind = "info") => {
    const id = toastSeq.current++;
    setToasts((list) => [...list.slice(-4), { id, message, kind }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === "error" ? 7000 : 4200);
  }, []);

  useEffect(() => {
    let active = true;
    const off = bridge.onEvent((message: DaemonMessage) => {
      if (!active) return;
      if (!("event" in message)) return;
      if (message.event === "instance") {
        setInstances((list) => replaceInstance(list, message.data.instance));
      } else if (message.event === "log") {
        const { id, lines } = message.data;
        setLogs((current) => ({ ...current, [id]: mergeLogs(current[id] ?? [], lines) }));
      } else if (message.event === "progress") {
        setProgress((current) => ({ ...current, [message.data.instanceId]: message.data }));
      } else if (message.event === "game.instance") {
        setGames((list) => {
          if (!list.some((item) => item.id === message.data.instance.id) && message.data.instance.status === "installing") {
            setSelectedGameId(message.data.instance.id);
          }
          return replaceGame(list, message.data.instance);
        });
      } else if (message.event === "game.log") {
        const { id, lines } = message.data;
        setGameLogs((current) => ({ ...current, [id]: mergeLogs(current[id] ?? [], lines) }));
      } else if (message.event === "game.progress") {
        setGameProgress((current) => ({ ...current, [message.data.instanceId]: message.data }));
      } else if (message.event === "game.session" && message.data.session.status === "crashed") {
        notify(message.data.session.lastError ?? "游戏异常退出，请查看日志", "error");
      }
    });
    (async () => {
      try {
        const info = await rpc("system.hello", {});
        const [list, gameList, accountList, authInfo] = await Promise.all([
          rpc("instances.list", {}),
          rpc("games.instances.list", {}),
          rpc("games.accounts.list", {}),
          rpc("auth.status", {}),
        ]);
        if (!active) return;
        setDaemon(info);
        setInstances(list);
        setSelectedId((current) => current && list.some((i) => i.id === current) ? current : list[0]?.id ?? null);
        setGames(gameList);
        setAccounts(accountList);
        setMsAccount(authInfo.account ? { profile: authInfo.account.profile } : null);
        setSelectedGameId((current) => current && gameList.some((i) => i.id === current) ? current : gameList[0]?.id ?? null);
        setActiveAccountId((current) => current && accountList.some((a) => a.id === current) ? current : accountList[0]?.id ?? "");
      } catch (error) {
        if (active) setBootError(errorMessage(error));
      }
    })();
    return () => {
      active = false;
      off();
    };
  }, []);

  const selected = useMemo(() => instances.find((i) => i.id === selectedId) ?? null, [instances, selectedId]);
  useEffect(() => {
    if (activeAccountId) localStorage.setItem("mcops.activeAccount", activeAccountId);
  }, [activeAccountId]);

  const refreshAuthStatus = async () => {
    try {
      const info = await rpc("auth.status", {});
      setMsAccount(info.account ? { profile: info.account.profile } : null);
    } catch { setMsAccount(null); }
  };

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    rpc("logs.history", { id: selectedId, limit: 5000 })
      .then((history) => {
        if (!active) return;
        setLogs((current) => ({ ...current, [selectedId]: mergeLogs(current[selectedId] ?? [], history) }));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selectedId]);

  useEffect(() => {
    if (!selectedGameId) return;
    let active = true;
    rpc("games.logs.history", { id: selectedGameId, limit: 2000 })
      .then((history) => {
        if (active) setGameLogs((current) => ({ ...current, [selectedGameId]: mergeLogs(current[selectedGameId] ?? [], history) }));
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [selectedGameId]);

  useEffect(() => {
    if (selected && ["starting", "stopping"].includes(selected.status)) {
      // 状态由后台事件推动，不在此处轮询。
      setTab((current) => current === "overview" ? current : current);
    }
  }, [selected?.status, selected?.id]);

  const perform = async (id: string, action: () => Promise<unknown>) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await action();
    } catch (error) {
      notify(errorMessage(error), "error");
    } finally {
      setBusyId("");
    }
  };

  const start = (id: string) => perform(id, async () => {
    const next = await rpc("server.start", { id });
    setInstances((list) => replaceInstance(list, next));
    setTab("console");
  });
  const stop = (id: string) => perform(id, async () => {
    const next = await rpc("server.stop", { id });
    setInstances((list) => replaceInstance(list, next));
  });
  const restart = (id: string) => perform(id, async () => {
    const next = await rpc("server.restart", { id });
    setInstances((list) => replaceInstance(list, next));
    setTab("console");
  });

  const install = (id: string) => {
    void rpc("instances.install", { id })
      .then((next) => setInstances((list) => replaceInstance(list, next)))
      .catch((error) => notify(errorMessage(error), "error"));
  };

  const launchGameWithServer = async () => {
    if (!selected) return;
    const game = games.find((item) => item.status === "ready" || item.status === "running");
    const account = accounts.find((item) => item.id === activeAccountId) ?? accounts[0];
    if (!game) {
      notify("先在游戏库安装或导入一个客户端版本", "error");
      setMode("games");
      return;
    }
    if (!msAccount && !account) {
      setAccountOpen(true);
      notify("先添加一个离线账户", "error");
      return;
    }
    try {
      if (msAccount) await rpc("games.launchMicrosoft", { id: game.id, server: { host: "127.0.0.1", port: selected.port } });
      else await rpc("games.launch", { id: game.id, accountId: account!.id, server: { host: "127.0.0.1", port: selected.port } });
      notify(`正在启动 ${game.name} 并加入 ${selected.name}`, "success");
    } catch (error) {
      notify(errorMessage(error), "error");
    }
  };

  const handleCreated = (created: InstanceView) => {
    setInstances((list) => replaceInstance(list, created));
    setSelectedId(created.id);
    setTab("overview");
    setWizardOpen(false);
    setProgress((current) => ({ ...current, [created.id]: { instanceId: created.id, kind: "install", phase: "准备", message: "正在开始安装…" } }));
    install(created.id);
  };

  const updateInstance = async (id: string, patch: Partial<Pick<InstanceRecord, "name" | "autoRestart" | "allowLan" | "port" | "memoryMb" | "backupIntervalHours">>) => {
    try {
      const next = await rpc("instances.update", { id, patch });
      setInstances((list) => replaceInstance(list, next));
      notify("实例设置已保存", "success");
    } catch (error) {
      notify(errorMessage(error), "error");
    }
  };

  const deleteInstance = async (deleteFiles: boolean, deleteBackups: boolean) => {
    if (!selected) return;
    const id = selected.id;
    setBusyId(id);
    try {
      await rpc("instances.delete", { id, deleteFiles, deleteBackups });
      setInstances((list) => {
        const next = list.filter((i) => i.id !== id);
        setSelectedId(next[0]?.id ?? null);
        return next;
      });
      setLogs((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      setTab("overview");
      notify("实例已删除", "success");
    } catch (error) {
      notify(errorMessage(error), "error");
    } finally {
      setBusyId("");
    }
  };

  const acceptEula = async () => {
    if (!selected) return;
    setEulaBusy(true);
    try {
      const next = await rpc("instances.acceptEula", { id: selected.id });
      setInstances((list) => replaceInstance(list, next));
      setEulaOpen(false);
      notify("已记录你的 EULA 确认，可以启动服务器了", "success");
    } catch (error) {
      notify(errorMessage(error), "error");
    } finally {
      setEulaBusy(false);
    }
  };

  if (!daemon) {
    return (
      <div className="boot-screen">
        {bootError ? <><AlertMark /><h1>无法连接 MC-Ops 后台服务</h1><p>{bootError}</p><button className="btn primary" onClick={() => location.reload()}><RefreshCw size={16} /> 重新连接</button></> : <><LoaderCircle className="spin" size={30} /><h1>正在连接本地后台服务…</h1><p>服务器进程与界面分离管理，请稍候。</p></>}
      </div>
    );
  }

  const active = selected && ["starting", "running", "stopping"].includes(selected.status);
  const canStart = selected?.install && selected.eulaAccepted && selected.status !== "stopping";
  const currentProgress = selected ? progress[selected.id] : undefined;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark"><Blocks size={24} strokeWidth={1.8} /></span>
          <div><strong>MC<span>·</span>OPS</strong><small>PLAY & SERVE</small></div>
        </div>
        <div className="mode-switch">
          <button className={mode === "games" ? "active" : ""} onClick={() => setMode("games")}><Gamepad2 size={15} /> 游戏</button>
          <button className={mode === "servers" ? "active" : ""} onClick={() => setMode("servers")}><Server size={15} /> 服务器</button>
        </div>
        {mode === "games" ? (
          <button className="new-instance-btn" onClick={() => setGameWizardOpen(true)}><span><Plus size={17} /></span> 安装游戏</button>
        ) : (
          <button className="new-instance-btn" onClick={() => setWizardOpen(true)}><span><Plus size={17} /></span> 开一台新服务器</button>
        )}
        <div className="sidebar-label"><span>{mode === "games" ? "我的游戏" : "我的服务器"}</span><span className="instance-count">{(mode === "games" ? games : instances).length}</span></div>
        <nav className="instance-list" aria-label="实例列表">
          {mode === "games" && games.length === 0 && <div className="sidebar-empty"><Gamepad2 size={22} strokeWidth={1.4} /><p>游戏库为空。<br />安装或导入一个版本。</p></div>}
          {mode === "games" && games.map((game) => (
            <button key={game.id} className={`instance-item ${game.id === selectedGameId ? "selected" : ""}`} onClick={() => setSelectedGameId(game.id)}>
              <span className={`status-dot ${game.status === "running" ? "running" : game.status === "error" ? "crashed" : game.status === "installing" ? "starting" : ""}`} />
              <span className="instance-item-copy"><strong>{game.name}</strong><small>{game.loader} {game.mcVersion} · {game.status === "ready" ? "可启动" : game.status === "running" ? "游戏中" : game.status === "installing" ? "安装中" : game.status === "error" ? "需要处理" : "待安装"}</small></span>
              <ChevronRight size={15} className="chevron" />
            </button>
          ))}
          {mode === "servers" && instances.length === 0 && <div className="sidebar-empty"><Server size={22} strokeWidth={1.4} /><p>这里还没有服务器。<br />从上方创建第一台。</p></div>}
          {mode === "servers" && instances.map((instance) => (
            <button key={instance.id} className={`instance-item ${instance.id === selectedId ? "selected" : ""}`} onClick={() => { setSelectedId(instance.id); setTab("overview"); }}>
              <span className={`status-dot ${instance.status}`} />
              <span className="instance-item-copy"><strong>{instance.name}</strong><small>{instance.provider === "paper" ? "Paper" : "Vanilla"} {instance.mcVersion} · {!instance.install ? (instance.installing ? "安装中" : "待安装") : STATUS_LABEL[instance.status]}</small></span>
              <ChevronRight size={15} className="chevron" />
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="daemon-chip"><span className="pulse-dot" /><div><strong>后台服务在线</strong><small title={daemon.dataDir}>数据目录 · {daemon.dataDir.length > 26 ? `…${daemon.dataDir.slice(-25)}` : daemon.dataDir}</small></div></div>
          <button className="quit-btn" onClick={() => void bridge.quit()} title="正常停止运行中的服务器并退出"><Power size={14} /> 退出 MC-Ops</button>
        </div>
      </aside>

      <main className="workspace">
        {mode === "games" ? (
          <GameWorkspace
            instances={games}
            accounts={accounts}
            activeAccountId={activeAccountId}
            onlineAccountName={msAccount?.profile.name ?? null}
            selectedId={selectedGameId}
            logs={gameLogs}
            progress={gameProgress}
            onSelect={setSelectedGameId}
            onNew={() => setGameWizardOpen(true)}
            onImport={() => setImportOpen(true)}
            onAccounts={() => setAccountOpen(true)}
            onAccountsChanged={setAccounts}
            onActiveAccount={setActiveAccountId}
            onToast={notify}
          />
        ) : !selected ? (
          <Welcome onNew={() => setWizardOpen(true)} />
        ) : (
          <>
            <header className="workspace-head">
              <div className="instance-heading">
                <div className="heading-top"><span className={`status-pill ${selected.status}`}><span /> {STATUS_LABEL[selected.status]}</span><span className="provider-chip">{selected.provider === "paper" ? "Paper" : "Vanilla"} · {selected.mcVersion}</span></div>
                <h1>{selected.name}</h1>
              </div>
              <div className="head-controls">
                {selected.status === "stopped" || selected.status === "crashed" ? (
                  <button className="btn primary" disabled={!canStart || busyId === selected.id || !selected.install} onClick={() => void start(selected.id)} title={!selected.install ? "请先完成安装" : !selected.eulaAccepted ? "需要先确认 EULA" : "启动服务器"}><Play size={15} fill="currentColor" /> 启动</button>
                ) : selected.status === "starting" || selected.status === "running" ? (
                  <button className="btn danger" disabled={busyId === selected.id} onClick={() => void stop(selected.id)}><CircleStop size={15} /> 停止</button>
                ) : <button className="btn" disabled><LoaderCircle size={15} className="spin" /> 停止中</button>}
                {["running", "stopped", "crashed"].includes(selected.status) && (
                  <button className="btn ghost" disabled={!canStart || busyId === selected.id} onClick={() => void restart(selected.id)}><RotateCw size={15} /> 重启</button>
                )}
                {selected.status === "running" && (
                  <button className="btn ghost" onClick={() => void launchGameWithServer()}><Gamepad2 size={15} /> 启动游戏并加入</button>
                )}
              </div>
            </header>
            <nav className="tabs" aria-label="实例功能">
              {TABS.map(({ id, label, icon: Icon }) => (
                <button key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}><Icon size={16} /> {label}{id === "players" && selected.status === "running" && (selected.playersOnline ?? 0) > 0 && <span className="tab-badge">{selected.playersOnline}</span>}</button>
              ))}
            </nav>
            {currentProgress && !currentProgress.done && (currentProgress.kind === "backup" || currentProgress.kind === "restore") && (
              <div className="operation-strip"><LoaderCircle size={15} className="spin" /><span>{currentProgress.phase} · {currentProgress.message}</span><div className="progress-track"><span style={{ width: `${currentProgress.percent ?? 8}%` }} /></div><strong>{currentProgress.percent ?? 0}%</strong></div>
            )}
            <div className="workspace-scroll">
              {tab === "overview" && (
                <OverviewTab
                  instance={selected}
                  progress={currentProgress}
                  busy={busyId === selected.id}
                  onStart={() => void start(selected.id)}
                  onStop={() => void stop(selected.id)}
                  onRestart={() => void restart(selected.id)}
                  onInstall={() => install(selected.id)}
                  onCancelInstall={() => { void rpc("instances.cancelInstall", { id: selected.id }).catch((error) => notify(errorMessage(error), "error")); }}
                  onOpenEula={() => setEulaOpen(true)}
                  onUpdate={(patch) => updateInstance(selected.id, patch)}
                  onDelete={deleteInstance}
                />
              )}
              {tab === "console" && <ConsoleTab instance={selected} logs={logs[selected.id] ?? []} onToast={notify} onCleared={() => setLogs((current) => ({ ...current, [selected.id]: [] }))} />}
              {tab === "players" && <PlayersTab instance={selected} onToast={notify} />}
              {tab === "properties" && <PropertiesTab instance={selected} onToast={notify} onInstanceChanged={() => undefined} />}
              {tab === "backups" && <BackupsTab instance={selected} onToast={notify} />}
            </div>
          </>
        )}
      </main>

      {wizardOpen && <Wizard dataDir={daemon.dataDir} onClose={() => setWizardOpen(false)} onCreated={handleCreated} onError={(message) => notify(message, "error")} />}
      {eulaOpen && selected && <EulaDialog instanceName={selected.name} busy={eulaBusy} onCancel={() => { if (!eulaBusy) setEulaOpen(false); }} onAccept={() => void acceptEula()} />}
      {gameWizardOpen && <GameWizard onClose={() => setGameWizardOpen(false)} onError={(message) => notify(message, "error")} />}
      {importOpen && <ImportGameDialog onClose={() => setImportOpen(false)} onImported={() => { setImportOpen(false); notify("版本已导入游戏库", "success"); }} onError={(message) => notify(message, "error")} />}
      {accountOpen && <AccountDialog accounts={accounts} activeId={activeAccountId} onActive={setActiveAccountId} onAccounts={setAccounts} onClose={() => setAccountOpen(false)} onMicrosoftChanged={() => void refreshAuthStatus()} onError={(message) => notify(message, "error")} />}
      <div className="toast-stack" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.kind}`}><span>{toast.message}</span><button onClick={() => setToasts((list) => list.filter((t) => t.id !== toast.id))} aria-label="关闭通知"><X size={14} /></button></div>
        ))}
      </div>
    </div>
  );
}

function AlertMark() {
  return <div className="boot-alert"><Activity size={28} /></div>;
}

function Welcome({ onNew }: { onNew: () => void }) {
  return (
    <div className="welcome">
      <div className="welcome-glow" />
      <span className="eyebrow">MINECRAFT JAVA · LOCAL CONTROL ROOM</span>
      <h1>把开服这件事，<br /><em>收回自己手里。</em></h1>
      <p className="welcome-lead">选择版本，剩下的交给 MC-Ops：准备 Java、校验服务端、管理世界与玩家。所有数据都留在你的电脑上，关掉窗口服务器也继续运行。</p>
      <button className="btn primary welcome-cta" onClick={onNew}><Plus size={18} /> 创建第一个实例 <ChevronRight size={17} /></button>
      <div className="welcome-grid">
        <article><span className="welcome-num">01</span><Server size={20} /><h3>一键领养服务端</h3><p>原版与 Paper，下载即校验；没有 Java 21 时自动准备经过核对的本机运行时。</p></article>
        <article><span className="welcome-num">02</span><TerminalSquare size={20} /><h3>看得见，也管得住</h3><p>实时控制台、崩溃退出码、玩家权限与白名单、保留注释的配置编辑都在同一个工作台。</p></article>
        <article><span className="welcome-num">03</span><Archive size={20} /><h3>世界有退路</h3><p>运行中也能制作一致的世界快照；恢复前自动留存当前状态，替换失败时回滚。</p></article>
      </div>
    </div>
  );
}
