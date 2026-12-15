import { useState } from "react";
import { AlertTriangle, ExternalLink, FileCheck2, X } from "lucide-react";
import { bridge } from "../api";

interface ConfirmProps {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children?: React.ReactNode;
}

export function ConfirmDialog({ title, message, confirmLabel = "确认", danger, busy, onCancel, onConfirm, children }: ConfirmProps) {
  return (
    <div className="modal-backdrop top" role="presentation">
      <section className="modal confirm" role="alertdialog" aria-modal="true" aria-label={title}>
        <div className={`confirm-icon ${danger ? "danger" : ""}`}><AlertTriangle size={22} /></div>
        <h3>{title}</h3>
        <p>{message}</p>
        {children}
        <div className="confirm-actions">
          <button className="btn ghost" onClick={onCancel} disabled={busy}>取消</button>
          <button className={`btn ${danger ? "danger" : "primary"}`} onClick={onConfirm} disabled={busy}>{busy ? "处理中…" : confirmLabel}</button>
        </div>
      </section>
    </div>
  );
}

export function EulaDialog({ instanceName, busy, onCancel, onAccept }: { instanceName: string; busy: boolean; onCancel: () => void; onAccept: () => void }) {
  const [checked, setChecked] = useState(false);
  return (
    <div className="modal-backdrop top" role="presentation">
      <section className="modal eula" role="dialog" aria-modal="true" aria-labelledby="eula-title">
        <header className="modal-head">
          <div>
            <span className="eyebrow">MOJANG EULA</span>
            <h2 id="eula-title">启动前确认最终用户许可协议</h2>
          </div>
          <button className="icon-btn" onClick={onCancel} disabled={busy} aria-label="关闭"><X size={18} /></button>
        </header>
        <div className="eula-body">
          <div className="eula-doc-icon"><FileCheck2 size={28} /></div>
          <p>Minecraft 服务端软件适用 <strong>Minecraft End User License Agreement</strong>。运行服务端前，需要你本人阅读并同意该协议。</p>
          <p className="muted">MC-Ops 不会替你自动接受协议。点击下方链接会在系统浏览器中打开官方协议全文。</p>
          <button className="btn ghost" onClick={() => void bridge.openEula()}><ExternalLink size={15} /> 在浏览器中阅读 Minecraft EULA</button>
          <label className="check-line eula-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} disabled={busy} />
            <span>我已阅读并同意 Minecraft EULA，允许为实例「{instanceName}」写入 <code>eula=true</code></span>
          </label>
        </div>
        <footer className="modal-foot">
          <p className="foot-note">接受协议后仍由你手动点击“启动服务器”。</p>
          <div className="foot-actions">
            <button className="btn ghost" onClick={onCancel} disabled={busy}>暂不接受</button>
            <button className="btn primary" onClick={onAccept} disabled={!checked || busy}>{busy ? "正在保存…" : "确认并保存"}</button>
          </div>
        </footer>
      </section>
    </div>
  );
}
