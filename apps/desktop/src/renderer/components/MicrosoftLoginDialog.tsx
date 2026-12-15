import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, LoaderCircle, ShieldCheck, X } from "lucide-react";
import { bridge, errorMessage, rpc } from "../api";

interface AuthStatus {
  clientIdConfigured: boolean;
  clientId: string;
  secureStorage: boolean;
  account: { profile: { id: string; name: string }; expiresAt: number } | null;
}
interface DeviceCode { userCode: string; verificationUri: string; interval: number; message: string }

export default function MicrosoftLoginDialog({ onClose, onChanged, onError }: { onClose: () => void; onChanged: () => void; onError: (message: string) => void }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [clientId, setClientId] = useState("");
  const [device, setDevice] = useState<DeviceCode | null>(null);
  const [polling, setPolling] = useState(false);
  const [browserBusy, setBrowserBusy] = useState(false);
  const [message, setMessage] = useState("");
  const timer = useRef<number | null>(null);

  const load = async () => {
    try {
      const next = await rpc("auth.status", {}) as AuthStatus;
      setStatus(next);
      if (!clientId) setClientId(next.clientId);
    } catch (error) { onError(errorMessage(error)); }
  };
  useEffect(() => { void load(); return () => { if (timer.current) window.clearInterval(timer.current); }; }, []);

  const stopPolling = () => { if (timer.current) window.clearInterval(timer.current); timer.current = null; setPolling(false); };
  const poll = async () => {
    try {
      const result = await rpc("auth.poll", {}) as { status: string; interval?: number };
      if (result.status === "authorized") {
        stopPolling(); setDevice(null); setMessage("微软账户已连接"); await load(); onChanged();
      } else if (result.status === "slow_down" && result.interval) {
        setDevice((current) => current ? { ...current, interval: result.interval! } : current);
      } else if (result.status === "expired") {
        stopPolling(); setMessage("设备码已过期，请重新开始");
      }
    } catch (error) { stopPolling(); onError(errorMessage(error)); }
  };
  const begin = async () => {
    try {
      setMessage("");
      const code = await rpc("auth.begin", {}) as DeviceCode;
      setDevice(code);
      await bridge.openExternal(code.verificationUri);
      setPolling(true);
      timer.current = window.setInterval(() => void poll(), Math.max(5, code.interval) * 1000);
    } catch (error) { onError(errorMessage(error)); }
  };
  const browserLogin = async () => {
    setBrowserBusy(true); setMessage("");
    try {
      await rpc("auth.beginBrowser", {});
      setMessage("微软账户已连接"); await load(); onChanged();
    } catch (error) { onError(errorMessage(error)); }
    finally { setBrowserBusy(false); }
  };
  const save = async () => {
    try {
      await rpc("auth.setClientId", { clientId: clientId.trim() });
      setMessage("客户端 ID 已保存"); await load();
    } catch (error) { onError(errorMessage(error)); }
  };
  const logout = async () => {
    await rpc("auth.logout", {}); setMessage("已退出微软账户"); await load(); onChanged();
  };

  return (
    <div className="modal-backdrop top" role="presentation">
      <section className="modal microsoft-dialog" role="dialog" aria-modal="true" aria-labelledby="ms-login-title">
        <header className="modal-head"><div><span className="eyebrow">MICROSOFT</span><h2 id="ms-login-title">微软正版账户</h2></div><button className="icon-btn" onClick={() => { stopPolling(); onClose(); }} aria-label="关闭"><X size={18} /></button></header>
        <div className="microsoft-body">
          {status?.account ? (
            <div className="ms-account-card"><span className="ms-avatar"><ShieldCheck size={22} /></span><div><strong>{status.account.profile.name}</strong><small>{status.account.profile.id} · 正版会话有效</small></div><button className="btn ghost small" onClick={() => void logout()}>退出登录</button></div>
          ) : (
            <>
              <div className="offline-notice ms-notice"><ShieldCheck size={17} /><div><strong>需要你自己的 Azure 公共客户端 ID</strong><p>PCL2 开源版同样不内置登录凭据。注册公共客户端并启用设备码后填入；令牌只保存在本机系统安全存储中。</p></div></div>
              <div className="field-block"><label className="field-label">Azure Client ID</label><div className="input-with-button"><input className="input mono" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" /><button className="btn ghost" onClick={() => void save()}>保存</button></div><p className="field-hint">Azure 门户 → 应用注册 → 公共客户端 → 允许设备码流。</p></div>
              {status && !status.secureStorage && <p className="field-error">当前系统安全存储不可用，登录令牌不会被保存。</p>}
              {device ? (
                <div className="device-code-card"><span className="eyebrow">DEVICE CODE</span><strong>{device.userCode}</strong><p>浏览器已打开；没有自动打开时访问 <button className="link-btn" onClick={() => void bridge.openExternal(device.verificationUri)}>{device.verificationUri} <ExternalLink size={12} /></button></p><div className="device-actions"><button className="btn ghost small" onClick={() => void navigator.clipboard.writeText(device.userCode)}><Copy size={14} /> 复制代码</button><button className="btn primary small" onClick={() => void poll()} disabled={polling}><LoaderCircle size={14} className={polling ? "spin" : ""} /> 我已授权，检查</button></div></div>
              ) : (<div className="ms-login-options"><button className="btn primary ms-login-btn" onClick={() => void browserLogin()} disabled={!status?.clientIdConfigured || browserBusy}>{browserBusy ? <LoaderCircle size={15} className="spin" /> : <ShieldCheck size={15} />} 内嵌浏览器登录（PCL2 模式）</button><button className="btn ghost small" onClick={() => void begin()} disabled={!status?.clientIdConfigured || browserBusy}>改用设备码登录</button></div>)}
            </>
          )}
          {message && <div className="inline-alert neutral"><Check size={14} /> {message}</div>}
        </div>
      </section>
    </div>
  );
}
