import { useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, CircleStop, Clock3, Cpu, FileSignature, FolderOpen, Globe2, HardDrive, LoaderCircle, MemoryStick, Play, RefreshCw, RotateCw, Settings2, ShieldAlert, Trash2 } from "lucide-react";
import type { InstanceRecord, InstanceView, OperationProgress } from "@mcops/contracts";
import { ConfirmDialog } from "./Dialogs";

interface Props {
  instance: InstanceView;
  progress?: OperationProgress;
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onInstall: () => void;
  onCancelInstall: () => void;
  onOpenEula: () => void;
  onUpdate: (patch: Partial<Pick<InstanceRecord, "name" | "autoRestart" | "allowLan" | "port" | "memoryMb" | "backupIntervalHours">>) => Promise<void>;
  onDelete: (deleteFiles: boolean, deleteBackups: boolean) => Promise<void>;
}

const STATUS_COPY: Record<InstanceView["status"], { title: string; hint: string }> = {
  stopped: { title: "已停止", hint: "进程未运行，随时可以启动。" },
  starting: { title: "正在启动", hint: "Java 进程已创建，等待服务端输出就绪日志。" },
  running: { title: "运行中", hint: "服务端已完成启动，可以连接和发送命令。" },
  stopping: { title: "正在停止", hint: "已发送 stop，等待世界保存并退出。" },
  crashed: { title: "异常退出", hint: "服务端没有正常退出，请查看控制台末尾的错误信息。" },
};

function formatUptime(startedAt?: string): string {
  if (!startedAt) return "—";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`;
}

export default function OverviewTab({ instance, progress, busy, onStart, onStop, onRestart, onInstall, onCancelInstall, onOpenEula, onUpdate, onDelete }: Props) {
  const [port, setPort] = useState(String(instance.port));
  const [memory, setMemory] = useState(String(instance.memoryMb));
  const [name, setName] = useState(instance.name);
  const [allowLan, setAllowLan] = useState(instance.allowLan);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(true);
  const [deleteBackups, setDeleteBackups] = useState(true);
  const [, setTick] = useState(0);
  const active = ["starting", "running", "stopping"].includes(instance.status);

  useEffect(() => {
    setPort(String(instance.port));
    setMemory(String(instance.memoryMb));
    setName(instance.name);
    setAllowLan(instance.allowLan);
  }, [instance.id, instance.port, instance.memoryMb, instance.name, instance.allowLan]);
  useEffect(() => {
    if (!instance.startedAt || instance.status !== "running") return;
    const timer = setInterval(() => setTick((t) => t + 1), 5000);
    return () => clearInterval(timer);
  }, [instance.startedAt, instance.status]);

  const copy = STATUS_COPY[instance.status];
  const dirty = name !== instance.name || port !== String(instance.port) || memory !== String(instance.memoryMb) || allowLan !== instance.allowLan;
  const runtimeFieldsChanged = port !== String(instance.port) || memory !== String(instance.memoryMb) || allowLan !== instance.allowLan;
  const saveSettings = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await onUpdate({
        ...(name !== instance.name ? { name: name.trim() } : {}),
        ...(runtimeFieldsChanged ? { port: Number(port), memoryMb: Number(memory), allowLan } : {}),
      });
    } finally {
      setSaving(false);
    }
  };
  const installFailed = !instance.install && !instance.installing && (Boolean(progress?.done && progress.error) || Boolean(instance.lastError) || Boolean(progress === undefined));
  const installing = !instance.install && !installFailed;

  return (
    <div className="tab-stack overview-tab">
      {!instance.install && (
        <section className={`install-card ${installFailed ? "failed" : ""}`}>
          <div className="install-copy">
            <span className="install-icon">{installFailed ? <AlertTriangle size={22} /> : <LoaderCircle size={22} className={installing ? "spin" : ""} />}</span>
            <div>
              <h3>{installFailed ? "安装没有完成" : "正在准备服务端"}</h3>
              <p>{installFailed ? (progress?.error || instance.lastError || "上次安装没有完成。可以重新尝试，已经下载并通过校验的运行时会被复用。") : progress?.message ?? "正在开始安装，即将检查 Java 21 并获取服务端文件。"}</p>
            </div>
          </div>
          {!installFailed ? (
            <div className="install-progress"><div className="progress-track"><span style={{ width: `${progress?.percent ?? 2}%` }} /></div><strong>{progress?.percent ?? 0}%</strong><button className="btn ghost small" onClick={onCancelInstall}>取消</button></div>
          ) : (
            <button className="btn primary" onClick={onInstall}><RefreshCw size={15} /> 重试安装</button>
          )}
        </section>
      )}

      {instance.install && !instance.eulaAccepted && (
        <section className="eula-banner">
          <div className="eula-banner-icon"><FileSignature size={23} /></div>
          <div><h3>还差一步：确认 Minecraft EULA</h3><p>服务端文件已经校验并安装完成。启动之前，需要你本人阅读并同意 Mojang 的最终用户许可协议。</p></div>
          <button className="btn primary" onClick={onOpenEula}><FileSignature size={15} /> 阅读并确认</button>
        </section>
      )}

      {instance.status === "crashed" && (
        <section className="crash-banner">
          <ShieldAlert size={22} />
          <div><h3>{instance.lastError || "服务器异常退出"}</h3><p>{instance.exitReason || "请到控制台查看最后几行日志。修复问题后可重新启动；自动重启默认关闭。"}</p></div>
        </section>
      )}

      <div className="stat-grid">
        <article className="stat-card feature">
          <div className="stat-top"><span className={`status-orb ${instance.status}`} /><span className="stat-label">{copy.title}</span>
            {instance.pid && <span className="pid-pill">PID {instance.pid}</span>}</div>
          <p className="stat-hint">{copy.hint}</p>
          <div className="hero-actions">
            {instance.status === "stopped" || instance.status === "crashed" ? (
              <button className="btn primary large" disabled={!instance.install || !instance.eulaAccepted || busy} onClick={onStart}><Play size={17} fill="currentColor" /> 启动服务器</button>
            ) : instance.status === "running" || instance.status === "starting" ? (
              <button className="btn danger large" disabled={busy} onClick={onStop}><CircleStop size={17} /> 停止服务器</button>
            ) : (
              <button className="btn large" disabled><LoaderCircle size={17} className="spin" /> 正在停止…</button>
            )}
            <button className="btn ghost large" disabled={!["running", "stopped", "crashed"].includes(instance.status) || !instance.install || !instance.eulaAccepted || busy} onClick={onRestart}><RotateCw size={16} /> 重启</button>
          </div>
        </article>
        <article className="stat-card">
          <div className="stat-icon"><Activity size={17} /></div><span className="stat-label">在线玩家</span>
          <strong className="stat-value">{instance.status === "running" ? `${instance.playersOnline ?? 0}` : "—"}<small>{instance.playersMax ? ` / ${instance.playersMax}` : " 人"}</small></strong>
          <p className="stat-hint">在“玩家”页刷新与管理人员。</p>
        </article>
        <article className="stat-card">
          <div className="stat-icon"><MemoryStick size={17} /></div><span className="stat-label">最大内存</span>
          <strong className="stat-value">{instance.memoryMb >= 1024 ? `${(instance.memoryMb / 1024).toFixed(instance.memoryMb % 1024 === 0 ? 0 : 1)}` : instance.memoryMb}<small>{instance.memoryMb >= 1024 ? " GB" : " MB"}</small></strong>
          <p className="stat-hint">初始 {instance.minMemoryMb} MB · Java 21</p>
        </article>
        <article className="stat-card">
          <div className="stat-icon"><Globe2 size={17} /></div><span className="stat-label">连接范围</span>
          <strong className="stat-value local">{instance.allowLan ? "局域网" : "仅本机"}</strong>
          <p className="stat-hint mono">{instance.allowLan ? `0.0.0.0:${instance.port}` : `127.0.0.1:${instance.port}`}</p>
        </article>
      </div>

      <div className="overview-columns">
        <section className="panel instance-info">
          <div className="panel-heading"><h3>实例档案</h3><span className="provider-tag">{instance.provider === "paper" ? "Paper" : "Vanilla"} · {instance.mcVersion}</span></div>
          <dl className="info-list">
            <div><dt><HardDrive size={15} /> 安装目录</dt><dd className="mono path-text" title={instance.directory}>{instance.directory}</dd></div>
            <div><dt><Cpu size={15} /> Java 运行时</dt><dd>{instance.java ? <><span className="ok-text"><CheckCircle2 size={13} /> Java {instance.java.major}</span><small>{instance.java.source === "managed" ? "MC-Ops 自动准备" : "使用本机已有运行时"}</small></> : <span className="muted">安装时自动准备</span>}</dd></div>
            {instance.java && <div><dt><FolderOpen size={15} /> 可执行文件</dt><dd className="mono path-text" title={instance.java.path}>{instance.java.path}</dd></div>}
            <div><dt><Clock3 size={15} /> 运行时长</dt><dd>{instance.status === "running" ? formatUptime(instance.startedAt) : "—"}</dd></div>
            {instance.install && <div><dt><CheckCircle2 size={15} /> 服务端校验</dt><dd className="mono path-text" title={instance.install.jarSha256}>sha256 {instance.install.jarSha256.slice(0, 24)}…</dd></div>}
          </dl>
        </section>

        <section className="panel settings-panel">
          <div className="panel-heading"><h3><Settings2 size={17} /> 启动设置</h3></div>
          <div className="settings-grid">
            <div className="field-block span-2"><label className="field-label" htmlFor="ov-name">实例名称</label><input id="ov-name" className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></div>
            <div className="field-block"><label className="field-label" htmlFor="ov-port">端口</label><input id="ov-port" className="input mono" value={port} disabled={active} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} /></div>
            <div className="field-block"><label className="field-label" htmlFor="ov-mem">最大内存 MB</label><input id="ov-mem" className="input mono" value={memory} disabled={active} onChange={(e) => setMemory(e.target.value.replace(/\D/g, ""))} /></div>
          </div>
          <div className="setting-switches">
            <label className="setting-toggle"><span><strong>异常退出后自动重启</strong><small>仅在崩溃时生效；5 分钟内最多尝试 3 次，手动停止不会触发。</small></span>
              <button type="button" role="switch" aria-checked={instance.autoRestart} className={`switch ${instance.autoRestart ? "on" : ""}`} onClick={() => void onUpdate({ autoRestart: !instance.autoRestart })}><span /></button>
            </label>
            <label className="setting-toggle"><span><strong>允许局域网连接</strong><small>关闭时 server-ip 固定为 127.0.0.1；开启后监听所有网卡。公网穿透不在本工具范围内。</small></span>
              <button type="button" role="switch" aria-checked={allowLan} disabled={active} className={`switch ${allowLan ? "on" : ""}`} onClick={() => setAllowLan((v) => !v)}><span /></button>
            </label>
            <label className="setting-toggle"><span><strong>自动备份</strong><small>服务器运行期间按间隔创建一致快照，默认保留最近 10 份未固定备份。</small></span>
              <select className="input compact-select" value={instance.backupIntervalHours ?? 0} onChange={(e) => void onUpdate({ backupIntervalHours: Number(e.target.value) })}>
                <option value={0}>关闭</option>
                <option value={6}>每 6 小时</option>
                <option value={12}>每 12 小时</option>
                <option value={24}>每天</option>
                <option value={48}>每 2 天</option>
                <option value={168}>每周</option>
              </select>
            </label>
          </div>
          {active && <p className="field-hint settings-note">端口、内存和监听范围需要在服务器停止后修改。</p>}
          <div className="settings-footer">
            <button className="btn ghost small danger-text" onClick={() => setDeleteOpen(true)} disabled={active || busy}><Trash2 size={14} /> 删除实例</button>
            <button className="btn primary small" onClick={() => void saveSettings()} disabled={!dirty || saving || (active && runtimeFieldsChanged) || !name.trim()}>{saving ? "正在保存…" : "保存设置"}</button>
          </div>
        </section>
      </div>
      {deleteOpen && (
        <ConfirmDialog
          title={`删除实例「${instance.name}」？`}
          message="实例会从 MC-Ops 列表移除。请选择如何处理磁盘文件；未勾选的磁盘内容会留在原处，之后需要手动管理。"
          confirmLabel="删除实例"
          danger
          busy={busy}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void onDelete(deleteFiles, deleteBackups)}
        >
          <div className="delete-options">
            <label className="check-line"><input type="checkbox" checked={deleteFiles} onChange={(e) => setDeleteFiles(e.target.checked)} /><span>同时删除实例目录（世界、配置和 jar）</span></label>
            <label className="check-line"><input type="checkbox" checked={deleteBackups} onChange={(e) => setDeleteBackups(e.target.checked)} /><span>同时删除该实例的全部备份归档</span></label>
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}
