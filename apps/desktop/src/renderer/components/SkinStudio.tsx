import { useEffect, useRef, useState } from "react";
import { Download, Eraser, RotateCcw, Search, ShieldCheck, Upload, X } from "lucide-react";
import type { TextureView } from "@mcops/contracts";
import { errorMessage, rpc } from "../api";

type Cape = { id: string; state: string; url: string; alias?: string };
interface AuthStatus {
  account: { profile: { id: string; name: string; capes?: Cape[] } } | null;
}

export default function SkinStudio({ onClose, onError }: { onClose: () => void; onError: (message: string) => void }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [query, setQuery] = useState("");
  const [texture, setTexture] = useState<TextureView | null>(null);
  const [message, setMessage] = useState("");
  const [color, setColor] = useState("#8b5cf6");
  const [history, setHistory] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreen = useRef<HTMLCanvasElement | null>(null);
  const painting = useRef(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const render = () => {
    const canvas = canvasRef.current;
    const source = offscreen.current;
    if (!canvas || !source) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
  };
  const ensureOffscreen = () => {
    if (!offscreen.current) {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      offscreen.current = canvas;
    }
    return offscreen.current;
  };
  const loadIntoEditor = (dataUrl: string) => new Promise<void>((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      if (image.naturalWidth !== 64 || ![64, 32].includes(image.naturalHeight)) { reject(new Error("皮肤图片需要为 64×64 或 64×32 PNG")); return; }
      const canvas = ensureOffscreen();
      const context = canvas.getContext("2d")!;
      context.clearRect(0, 0, 64, 64);
      context.imageSmoothingEnabled = false;
      context.drawImage(image, 0, 0);
      render();
      resolve();
    };
    image.onerror = () => reject(new Error("无法读取这张皮肤图片"));
    image.src = dataUrl;
  });
  const loadStatus = async () => {
    const next = await rpc("auth.status", {}) as AuthStatus;
    setStatus(next);
    if (next.account) { setQuery(next.account.profile.name); await lookup(next.account.profile.id); }
  };
  const lookup = async (value = query) => {
    if (!value.trim()) return;
    setBusy(true);
    try {
      const result = await rpc("auth.textures.lookup", { query: value.trim() });
      setTexture(result);
      if (result.skin) await loadIntoEditor(result.skin.dataUrl).catch((error) => setMessage(errorMessage(error)));
      else setMessage("该玩家当前没有自定义皮肤");
    } catch (error) { onError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void loadStatus().catch((error) => onError(errorMessage(error))); }, []);

  const snapshot = () => {
    const data = ensureOffscreen().toDataURL("image/png");
    setHistory((current) => [...current, data].slice(-20));
  };
  const pixel = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(63, Math.max(0, Math.floor((event.clientX - rect.left) / rect.width * 64))),
      y: Math.min(63, Math.max(0, Math.floor((event.clientY - rect.top) / rect.height * 64))),
    };
  };
  const paintAt = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const context = ensureOffscreen().getContext("2d")!;
    const point = pixel(event);
    context.fillStyle = color;
    context.fillRect(point.x, point.y, 1, 1);
    render();
  };
  const undo = async () => {
    const previous = history.at(-1);
    if (!previous) return;
    setHistory((current) => current.slice(0, -1));
    await loadIntoEditor(previous).catch((error) => setMessage(errorMessage(error)));
  };
  const clear = () => { snapshot(); ensureOffscreen().getContext("2d")!.clearRect(0, 0, 64, 64); render(); };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      snapshot();
      await loadIntoEditor(await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
      }));
      setMessage("已载入本地皮肤，可以继续编辑");
    } catch (error) { setMessage(errorMessage(error)); }
  };
  const exportPng = () => {
    const anchor = document.createElement("a");
    anchor.href = ensureOffscreen().toDataURL("image/png");
    anchor.download = `skin-${texture?.name ?? "custom"}.png`;
    anchor.click();
  };
  const upload = async (variant: "classic" | "slim") => {
    setBusy(true);
    try {
      await rpc("auth.skin.upload", { dataUrl: ensureOffscreen().toDataURL("image/png"), variant });
      setMessage(`已上传为${variant === "slim" ? "纤细" : "经典"}模型`);
      await loadStatus();
    } catch (error) { onError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const setCape = async (capeId: string | null) => {
    setBusy(true);
    try {
      await rpc("auth.cape.set", { capeId });
      setMessage(capeId ? "披风已切换" : "已隐藏披风");
      await loadStatus();
    } catch (error) { onError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const resetSkin = async () => {
    setBusy(true);
    try { await rpc("auth.skin.reset", {}); setMessage("已恢复默认皮肤"); await loadStatus(); }
    catch (error) { onError(errorMessage(error)); }
    finally { setBusy(false); }
  };

  const capes = status?.account?.profile.capes ?? [];
  return (
    <div className="modal-backdrop top" role="presentation">
      <section className="modal skin-studio" role="dialog" aria-modal="true" aria-labelledby="skin-studio-title">
        <header className="modal-head"><div><span className="eyebrow">SKIN & CAPE STUDIO</span><h2 id="skin-studio-title">皮肤与披风</h2></div><button className="icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button></header>
        <div className="skin-studio-body">
          <div className="skin-top">
            <div className="field-block grow"><label className="field-label">查询正版玩家皮肤</label><div className="input-with-button"><input className="input" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void lookup()} placeholder="玩家名或 UUID" /><button className="btn ghost" onClick={() => void lookup()} disabled={busy}><Search size={14} /> 查询</button></div></div>
            <div className="skin-preview-card">
              {texture?.skin ? <img src={texture.skin.dataUrl} alt="皮肤" /> : <div className="skin-placeholder">无皮肤</div>}
              <div><strong>{texture?.name ?? "等待查询"}</strong><small>{texture?.skin ? `${texture.skin.variant === "slim" ? "纤细" : "经典"}模型` : "公开档案"}</small>{texture?.skin && <a className="btn ghost small" href={texture.skin.dataUrl} download={`skin-${texture.name}.png`}><Download size={13} /> 下载皮肤</a>}</div>
              {texture?.cape && <div className="cape-preview"><img src={texture.cape.dataUrl} alt="披风" /><a className="btn ghost small" href={texture.cape.dataUrl} download={`cape-${texture.name}.png`}><Download size={13} /> 下载披风</a></div>}
            </div>
          </div>
          <div className="skin-main">
            <div className="skin-editor">
              <div className="skin-editor-head"><div><strong>64×64 像素编辑器</strong><small>点击或拖动绘制像素；透明区域会显示棋盘底</small></div><div className="skin-tools"><input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="画笔颜色" /><button className="btn ghost small" onClick={() => void undo()} disabled={!history.length}><RotateCcw size={13} /> 撤销</button><button className="btn ghost small" onClick={clear}><Eraser size={13} /> 清空</button></div></div>
              <div className="skin-canvas-wrap"><canvas ref={canvasRef} width={512} height={512} onPointerDown={(e) => { painting.current = true; e.currentTarget.setPointerCapture(e.pointerId); snapshot(); paintAt(e); }} onPointerMove={(e) => { if (painting.current && e.buttons === 1) paintAt(e); }} onPointerUp={() => { painting.current = false; }} onPointerCancel={() => { painting.current = false; }} /></div>
              <div className="skin-editor-actions"><input ref={fileInput} type="file" accept="image/png" hidden onChange={(e) => void importFile(e.target.files?.[0])} /><button className="btn ghost small" onClick={() => fileInput.current?.click()}><Upload size={13} /> 导入 PNG</button><button className="btn ghost small" onClick={exportPng}><Download size={13} /> 导出 PNG</button></div>
            </div>
            <div className="skin-account-panel">
              {status?.account ? (
                <>
                  <div className="skin-account-name"><ShieldCheck size={17} /><div><strong>{status.account.profile.name}</strong><small>已连接微软正版账户</small></div></div>
                  <div className="skin-upload-actions"><button className="btn primary small" onClick={() => void upload("classic")} disabled={busy}><Upload size={13} /> 上传经典模型</button><button className="btn primary small" onClick={() => void upload("slim")} disabled={busy}><Upload size={13} /> 上传纤细模型</button><button className="btn ghost small" onClick={() => void resetSkin()} disabled={busy}>恢复默认皮肤</button></div>
                  <div className="cape-list"><h4>我的披风</h4>{capes.length === 0 && <p className="field-hint">当前账户没有可用官方披风。</p>}{capes.map((cape) => <button key={cape.id} className="cape-row" onClick={() => void setCape(cape.id)} disabled={busy}><span>{cape.alias ?? cape.id}</span><small>{cape.state.toLowerCase().includes("active") ? "使用中" : "切换"}</small></button>)}<button className="btn ghost small" onClick={() => void setCape(null)} disabled={busy || capes.length === 0}>隐藏披风</button></div>
                </>
              ) : <div className="inline-alert neutral"><ShieldCheck size={14} /> 查看与下载公开皮肤无需登录；上传皮肤和切换披风需要先在账户中连接微软正版。</div>}
            </div>
          </div>
          {message && <div className="inline-alert neutral"><CheckMark /> {message}</div>}
        </div>
      </section>
    </div>
  );
}

function CheckMark() { return <span aria-hidden="true">✓</span>; }
