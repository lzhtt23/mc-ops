import { useEffect, useState } from "react";
import { Ban, Crown, RefreshCw, Shield, ShieldOff, UserMinus, UserPlus, Users } from "lucide-react";
import type { InstanceView, PlayerAction, PlayersView } from "@mcops/contracts";
import { errorMessage, rpc } from "../api";

interface Props {
  instance: InstanceView;
  onToast: (message: string, kind?: "info" | "success" | "error") => void;
}

const ACTION_LABELS: Record<Exclude<PlayerAction, "list" | "kick">, string> = {
  whitelistAdd: "加入白名单",
  whitelistRemove: "移出白名单",
  op: "设为管理员 (OP)",
  deop: "取消管理员",
  ban: "封禁玩家",
  pardon: "解除封禁",
};

export default function PlayersTab({ instance, onToast }: Props) {
  const [data, setData] = useState<PlayersView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [player, setPlayer] = useState("");
  const [action, setAction] = useState<Exclude<PlayerAction, "list" | "kick">>("whitelistAdd");
  const running = instance.status === "running";

  const load = async (refresh: boolean) => {
    setLoading(true);
    try {
      const result = await rpc("players.get", { id: instance.id, refresh });
      setData(result);
    } catch (error) {
      onToast(errorMessage(error), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setData(null);
    void load(false);
  }, [instance.id]);
  useEffect(() => {
    if (instance.status === "running") void load(true);
  }, [instance.status]);

  const perform = async (nextAction: PlayerAction, name?: string) => {
    if (busyKey) return;
    const target = name ?? player.trim();
    if (!target) {
      onToast("先输入玩家名", "error");
      return;
    }
    setBusyKey(`${nextAction}:${target}`);
    try {
      const result = await rpc("players.action", { id: instance.id, action: nextAction, player: target });
      setData(result);
      if (result.warning) onToast(result.warning, "error");
      else {
        onToast(`已执行：${nextAction === "kick" || nextAction === "list" ? nextAction : ACTION_LABELS[nextAction]} · ${target}`, "success");
        if (!name) setPlayer("");
      }
    } catch (error) {
      onToast(errorMessage(error), "error");
    } finally {
      setBusyKey("");
    }
  };

  if (!data) {
    return <div className="tab-empty"><RefreshCw size={22} className="spin" /><p>正在读取玩家名单…</p></div>;
  }

  return (
    <div className="tab-stack players-tab">
      {data.warning && <div className="inline-alert warning">{data.warning}</div>}
      {!running && (
        <div className="inline-alert neutral">服务器未运行。下方显示磁盘中保存的名单；在线状态、踢出和管理操作需要服务端处于运行状态。</div>
      )}
      <div className="section-head">
        <div>
          <h3>玩家与权限</h3>
          <p>操作通过服务器控制台执行，再读回名单文件确认结果。</p>
        </div>
        <button className="btn ghost small" onClick={() => void load(true)} disabled={loading}><RefreshCw size={14} className={loading ? "spin" : ""} /> 刷新在线名单</button>
      </div>
      <div className="player-command-card">
        <div className="field-block grow">
          <label className="field-label" htmlFor="player-name">玩家名</label>
          <input id="player-name" className="input mono" value={player} maxLength={16} onChange={(e) => setPlayer(e.target.value.replace(/[^A-Za-z0-9_]/g, ""))} placeholder="例如 Steve_01" />
        </div>
        <div className="field-block">
          <label className="field-label" htmlFor="player-action">操作</label>
          <select id="player-action" className="input" value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
            {Object.entries(ACTION_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <button className="btn primary" disabled={!running || !player.trim() || Boolean(busyKey)} onClick={() => void perform(action)}>
          <UserPlus size={15} /> 执行操作
        </button>
      </div>

      <div className="player-grid">
        <section className="panel online-panel">
          <div className="panel-title"><span className="title-icon green"><Users size={16} /></span><h4>当前在线</h4><span className="count-pill">{data.online.length}{data.max !== undefined ? ` / ${data.max}` : ""}</span></div>
          {data.online.length === 0 ? <p className="empty-line">目前没有玩家在线。</p> : (
            <ul className="player-list">
              {data.online.map((name) => (
                <li key={name}><span className="avatar">{name.slice(0, 1).toUpperCase()}</span><span className="player-name">{name}</span>
                  <button className="icon-text danger" disabled={!running || Boolean(busyKey)} onClick={() => void perform("kick", name)}><UserMinus size={14} /> 踢出</button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="panel">
          <div className="panel-title"><span className="title-icon amber"><Crown size={16} /></span><h4>管理员 OP</h4><span className="count-pill">{data.ops.length}</span></div>
          {data.ops.length === 0 ? <p className="empty-line">还没有管理员。服主可在上方输入名字后设为 OP。</p> : (
            <ul className="player-list compact">{data.ops.map((p) => (
              <li key={p.uuid ?? p.name}><span className="player-name">{p.name}</span><span className="muted small-text">等级 {p.level ?? 4}</span>
                <button className="icon-text" disabled={!running || Boolean(busyKey)} onClick={() => void perform("deop", p.name)}><ShieldOff size={14} /> 撤销</button>
              </li>
            ))}</ul>
          )}
        </section>
        <section className="panel">
          <div className="panel-title"><span className="title-icon blue"><Shield size={16} /></span><h4>白名单</h4><span className="count-pill">{data.whitelist.length}</span></div>
          {data.whitelist.length === 0 ? <p className="empty-line">白名单为空。只有在配置中启用白名单后，它才会限制进入。</p> : (
            <ul className="player-list compact">{data.whitelist.map((p) => (
              <li key={p.uuid ?? p.name}><span className="player-name">{p.name}</span>
                <button className="icon-text danger" disabled={!running || Boolean(busyKey)} onClick={() => void perform("whitelistRemove", p.name)}><UserMinus size={14} /> 移除</button>
              </li>
            ))}</ul>
          )}
        </section>
        <section className="panel">
          <div className="panel-title"><span className="title-icon red"><Ban size={16} /></span><h4>封禁名单</h4><span className="count-pill">{data.banned.length}</span></div>
          {data.banned.length === 0 ? <p className="empty-line">没有被封禁的玩家。</p> : (
            <ul className="player-list compact">{data.banned.map((p) => (
              <li key={p.uuid ?? p.name}><span className="player-name">{p.name}</span>
                <button className="icon-text" disabled={!running || Boolean(busyKey)} onClick={() => void perform("pardon", p.name)}>解除封禁</button>
              </li>
            ))}</ul>
          )}
        </section>
      </div>
    </div>
  );
}
