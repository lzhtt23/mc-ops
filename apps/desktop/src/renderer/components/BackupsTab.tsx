import { useEffect, useState } from "react";
import { Archive, ArchiveRestore, CalendarClock, HardDriveDownload, Pin, PinOff, RefreshCw, Trash2 } from "lucide-react";
import type { BackupInfo, InstanceView } from "@mcops/contracts";
import { errorMessage, rpc } from "../api";
import { ConfirmDialog } from "./Dialogs";

interface Props {
  instance: InstanceView;
  onToast: (message: string, kind?: "info" | "success" | "error") => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

const KIND_LABEL: Record<BackupInfo["kind"], string> = { manual: "手动", scheduled: "定时", "pre-restore": "恢复前自动" };

export default function BackupsTab({ instance, onToast }: Props) {
  const [items, setItems] = useState<BackupInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [label, setLabel] = useState("");
  const [pinned, setPinned] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<BackupInfo | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupInfo | null>(null);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      setItems(await rpc("backups.list", { id: instance.id }));
      setError("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setItems([]);
    setLabel("");
    void load();
  }, [instance.id]);

  const create = async () => {
    if (creating) return;
    setCreating(true);
    setError("");
    try {
      const created = await rpc("backups.create", { id: instance.id, label: label.trim() || undefined, pinned });
      setItems((list) => [created, ...list]);
      setLabel("");
      setPinned(false);
      onToast(`备份完成：${created.label}`, "success");
      await load();
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      onToast(message, "error");
    } finally {
      setCreating(false);
    }
  };

  const restore = async () => {
    if (!restoreTarget) return;
    const target = restoreTarget;
    setBusyId(target.id);
    try {
      await rpc("backups.restore", { id: instance.id, backupId: target.id });
      setRestoreTarget(null);
      onToast("世界与配置已恢复到所选备份", "success");
      await load();
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      onToast(message, "error");
      setRestoreTarget(null);
    } finally {
      setBusyId("");
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setBusyId(target.id);
    try {
      await rpc("backups.delete", { id: instance.id, backupId: target.id });
      setDeleteTarget(null);
      onToast("备份已删除", "success");
      await load();
    } catch (err) {
      onToast(errorMessage(err), "error");
      setDeleteTarget(null);
    } finally {
      setBusyId("");
    }
  };

  const togglePin = async (item: BackupInfo) => {
    setBusyId(item.id);
    try {
      const updated = await rpc("backups.pin", { id: instance.id, backupId: item.id, pinned: !item.pinned });
      setItems((list) => list.map((b) => (b.id === updated.id ? updated : b)));
      onToast(updated.pinned ? "已固定：自动保留策略不会再清理它" : "已取消固定", "info");
    } catch (err) {
      onToast(errorMessage(err), "error");
    } finally {
      setBusyId("");
    }
  };

  const running = ["starting", "running", "stopping"].includes(instance.status);
  return (
    <div className="tab-stack backups-tab">
      <div className="section-head">
        <div><h3>世界备份</h3><p>备份世界与必要配置，不重复保存可重新下载的服务端 jar 和 Java。默认保留最近 10 份未固定的普通备份。</p></div>
        <button className="btn ghost small" onClick={() => void load()} disabled={loading || creating}><RefreshCw size={14} className={loading ? "spin" : ""} /> 刷新列表</button>
      </div>
      {error && <div className="inline-alert danger">{error}</div>}
      {instance.status === "running" && <div className="inline-alert neutral">服务器正在运行：创建备份时会先暂停自动保存、刷新世界到磁盘，完成后自动恢复自动保存。期间世界写入会短暂停顿。</div>}
      <div className="backup-create">
        <div className="backup-create-icon"><HardDriveDownload size={22} /></div>
        <div className="field-block grow">
          <label className="field-label" htmlFor="backup-label">备份说明（可选）</label>
          <input id="backup-label" className="input" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="例如：打完末影龙之后" disabled={creating} />
        </div>
        <label className="check-line pin-check"><input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} disabled={creating} /><Pin size={13} /> 固定，不自动清理</label>
        <button className="btn primary" onClick={() => void create()} disabled={creating || !instance.install}>{creating ? <RefreshCw size={15} className="spin" /> : <Archive size={15} />}{creating ? "正在备份…" : "立即备份"}</button>
      </div>
      {items.length === 0 && !loading ? (
        <div className="backup-empty"><Archive size={34} strokeWidth={1.3} /><h4>还没有备份</h4><p>第一次启动并生成世界后，就可以在这里创建快照。恢复之前也会自动留存一份当前状态。</p></div>
      ) : (
        <div className="backup-list">
          {items.map((item) => (
            <article className="backup-row" key={item.id}>
              <div className={`backup-kind ${item.kind}`}><Archive size={19} /></div>
              <div className="backup-main">
                <div className="backup-title"><strong>{item.label}</strong>{item.pinned && <span className="pin-badge"><Pin size={11} /> 已固定</span>}{item.kind !== "manual" && <span className="kind-badge">{KIND_LABEL[item.kind]}</span>}</div>
                <div className="backup-meta"><span><CalendarClock size={13} /> {formatTime(item.createdAt)}</span><span>{formatBytes(item.size)}</span><span>{item.worldNames.join(" · ")}</span></div>
                <code className="backup-hash" title="SHA-256 校验值">sha256 {item.sha256.slice(0, 16)}…</code>
              </div>
              <div className="backup-actions">
                <button className="btn ghost small" onClick={() => void togglePin(item)} disabled={Boolean(busyId) || creating} title={item.pinned ? "取消固定" : "固定备份"}>{item.pinned ? <PinOff size={14} /> : <Pin size={14} />}{item.pinned ? "取消固定" : "固定"}</button>
                <button className="btn ghost small" onClick={() => setRestoreTarget(item)} disabled={Boolean(busyId) || creating || running} title={running ? "先停止服务器才能恢复" : "恢复这个备份"}><ArchiveRestore size={14} /> 恢复</button>
                <button className="btn ghost small danger-text" onClick={() => setDeleteTarget(item)} disabled={Boolean(busyId) || creating}><Trash2 size={14} /></button>
              </div>
            </article>
          ))}
        </div>
      )}
      {restoreTarget && (
        <ConfirmDialog
          title="恢复这份备份？"
          message={`「${restoreTarget.label}」中的世界与配置会替换实例当前文件。恢复前会先自动备份当前世界；如果解压或替换失败，会回滚到原状态。`}
          confirmLabel="备份当前状态并恢复"
          busy={busyId === restoreTarget.id}
          onCancel={() => { if (!busyId) setRestoreTarget(null); }}
          onConfirm={() => void restore()}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="删除这份备份？"
          message={`归档「${deleteTarget.label}」会从磁盘移除，无法通过 MC-Ops 撤销。`}
          confirmLabel="删除备份"
          danger
          busy={busyId === deleteTarget.id}
          onCancel={() => { if (!busyId) setDeleteTarget(null); }}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}
