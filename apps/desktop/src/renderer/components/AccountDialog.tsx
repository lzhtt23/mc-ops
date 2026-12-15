import { useState } from "react";
import { Check, LoaderCircle, Plus, ShieldCheck, Trash2, UserRound, X } from "lucide-react";
import type { GameAccount } from "@mcops/contracts";
import { errorMessage, rpc } from "../api";
import MicrosoftLoginDialog from "./MicrosoftLoginDialog";
import SkinStudio from "./SkinStudio";

interface Props {
  accounts: GameAccount[];
  activeId: string;
  onActive: (id: string) => void;
  onAccounts: (accounts: GameAccount[]) => void;
  onClose: () => void;
  onMicrosoftChanged?: () => void;
  onError: (message: string) => void;
}

export default function AccountDialog({ accounts, activeId, onActive, onAccounts, onClose, onMicrosoftChanged, onError }: Props) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msOpen, setMsOpen] = useState(false);
  const [skinOpen, setSkinOpen] = useState(false);
  const add = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const account = await rpc("games.accounts.addOffline", { name: name.trim() });
      const next = [...accounts, account];
      onAccounts(next);
      onActive(account.id);
      setName("");
    } catch (error) {
      onError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (account: GameAccount) => {
    try {
      await rpc("games.accounts.remove", { id: account.id });
      const next = accounts.filter((item) => item.id !== account.id);
      onAccounts(next);
      if (activeId === account.id) onActive(next[0]?.id ?? "");
    } catch (error) {
      onError(errorMessage(error));
    }
  };
  return (
    <div className="modal-backdrop top" role="presentation">
      <section className="modal account-dialog" role="dialog" aria-modal="true" aria-labelledby="account-title">
        <header className="modal-head">
          <div><span className="eyebrow">OFFLINE ACCOUNT</span><h2 id="account-title">账户</h2></div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
        </header>
        <div className="account-body">
          <div className="offline-notice"><UserRound size={17} /><div><strong>离线账户</strong><p>离线名称只用于本地游戏和离线服务器。正版登录在下方“微软正版账户”中单独配置。</p></div></div>
          <button className="ms-entry" onClick={() => setMsOpen(true)}><span className="ms-avatar"><ShieldCheck size={19} /></span><span><strong>微软正版账户</strong><small>设备码登录 · 在线服务器 · 皮肤与披风</small></span><span className="ms-entry-arrow">→</span></button>
          <button className="ms-entry" onClick={() => setSkinOpen(true)}><span className="ms-avatar"><ShieldCheck size={19} /></span><span><strong>皮肤与披风工作室</strong><small>查询下载 · 64×64 像素编辑 · 上传与切换</small></span><span className="ms-entry-arrow">→</span></button>
          <div className="account-list">
            {accounts.map((account) => (
              <div key={account.id} className={`account-row ${activeId === account.id ? "active" : ""}`}>
                <button className="account-pick" onClick={() => onActive(account.id)}>
                  <span className="avatar">{account.name.slice(0, 1).toUpperCase()}</span>
                  <span><strong>{account.name}</strong><small>{account.uuid.slice(0, 8)}… · 离线</small></span>
                  {activeId === account.id && <Check size={16} />}
                </button>
                <button className="icon-btn" onClick={() => void remove(account)} aria-label={`删除 ${account.name}`}><Trash2 size={14} /></button>
              </div>
            ))}
            {!accounts.length && <p className="empty-line">还没有账户。添加一个 3–16 位离线名称。</p>}
          </div>
          <div className="account-add">
            <input className="input" value={name} maxLength={16} onChange={(e) => setName(e.target.value.replace(/[^A-Za-z0-9_]/g, ""))} placeholder="新的离线名称" onKeyDown={(e) => e.key === "Enter" && void add()} />
            <button className="btn primary" onClick={() => void add()} disabled={!name.trim() || busy}>{busy ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />} 添加</button>
          </div>
        </div>
        {msOpen && <MicrosoftLoginDialog onClose={() => setMsOpen(false)} onChanged={() => onMicrosoftChanged?.()} onError={onError} />}
        {skinOpen && <SkinStudio onClose={() => setSkinOpen(false)} onError={onError} />}
      </section>
    </div>
  );
}
