import { useEffect, useState } from "react";
import { Box, Check, LoaderCircle, X } from "lucide-react";
import type { ClientVersionInfo, GameLoader } from "@mcops/contracts";
import { errorMessage, rpc } from "../api";

interface Props {
  onClose: () => void;
  onError: (message: string) => void;
}

const LOADERS: Array<{ id: GameLoader; label: string; hint: string }> = [
  { id: "vanilla", label: "原版 Vanilla", hint: "官方客户端，不含模组加载器" },
  { id: "fabric", label: "Fabric", hint: "轻量、更新快的模组加载器" },
  { id: "quilt", label: "Quilt", hint: "Fabric 生态的兼容分支" },
  { id: "forge", label: "Forge", hint: "官方安装器 · 社区模组生态" },
  { id: "neoforge", label: "NeoForge", hint: "NeoForge 官方安装器" },
];

export default function GameWizard({ onClose, onError }: Props) {
  const [versions, setVersions] = useState<ClientVersionInfo[]>([]);
  const [version, setVersion] = useState("");
  const [loader, setLoader] = useState<GameLoader>("vanilla");
  const [loaderVersions, setLoaderVersions] = useState<Array<{ version: string; stable: boolean }>>([]);
  const [loaderVersion, setLoaderVersion] = useState("");
  const [name, setName] = useState("新的世界");
  const [memory, setMemory] = useState("4096");
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    rpc("games.catalog", {})
      .then((list) => {
        if (!active) return;
        setVersions(list);
        setVersion(list.find((item) => item.id === "1.21.1")?.id ?? list[0]?.id ?? "");
      })
      .catch((error) => active && setCatalogError(errorMessage(error)))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (loader === "vanilla" || !version) {
      setLoaderVersions([]);
      setLoaderVersion("");
      return;
    }
    let active = true;
    setLoaderVersions([]);
    setLoaderVersion("");
    rpc("games.loaders", { mcVersion: version, loader: loader as "fabric" | "quilt" | "forge" | "neoforge" })
      .then((list) => {
        if (!active) return;
        setLoaderVersions(list);
        setLoaderVersion((list.find((item) => item.stable) ?? list[0])?.version ?? "");
      })
      .catch((error) => active && onError(errorMessage(error)));
    return () => { active = false; };
  }, [loader, version]);

  const submit = () => {
    if (!version || submitting) return;
    setSubmitting(true);
    void rpc("games.install", {
      name: name.trim(),
      mcVersion: version,
      loader,
      ...(loader !== "vanilla" ? { loaderVersion } : {}),
      memoryMb: Number(memory),
    })
      .catch((error) => onError(errorMessage(error)))
      .finally(() => setSubmitting(false));
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section className="modal wizard game-wizard" role="dialog" aria-modal="true" aria-labelledby="game-wizard-title">
        <header className="modal-head">
          <div><span className="eyebrow">NEW GAME</span><h2 id="game-wizard-title">安装一个游戏版本</h2></div>
          <button className="icon-btn" onClick={onClose} disabled={submitting} aria-label="关闭"><X size={18} /></button>
        </header>
        <div className="wizard-body">
          <div className="field-block">
            <span className="field-label">游戏加载器</span>
            <div className="loader-grid">
              {LOADERS.map((item) => (
                <button key={item.id} type="button" className={`loader-card ${loader === item.id ? "selected" : ""}`} onClick={() => setLoader(item.id)}>
                  <strong>{item.label}</strong><small>{item.hint}</small>
                  {loader === item.id && <span className="check-dot"><Check size={11} /></span>}
                </button>
              ))}
            </div>
          </div>
          <div className="form-row two">
            <div className="field-block">
              <label className="field-label" htmlFor="game-version">Minecraft 版本</label>
              {loading ? <div className="input-fake"><LoaderCircle size={15} className="spin" /> 正在读取版本目录…</div> : (
                <select id="game-version" className="input" value={version} onChange={(e) => setVersion(e.target.value)} disabled={Boolean(catalogError)}>
                  {versions.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
                </select>
              )}
              {catalogError && <p className="field-error">{catalogError}</p>}
            </div>
            <div className="field-block">
              <label className="field-label" htmlFor="game-name">实例名称</label>
              <input id="game-name" className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
            </div>
          </div>
          {loader !== "vanilla" && (
            <div className="field-block">
              <label className="field-label" htmlFor="loader-version">加载器版本</label>
              <select id="loader-version" className="input" value={loaderVersion} onChange={(e) => setLoaderVersion(e.target.value)}>
                {loaderVersions.map((item) => <option key={item.version} value={item.version}>{item.version}{item.stable ? " · 稳定版" : ""}</option>)}
              </select>
              <p className="field-hint">加载器库会与父版本合并，安装后可在 Mods 页管理本地模组。</p>
            </div>
          )}
          <div className="field-block narrow-field">
            <label className="field-label" htmlFor="game-memory">最大内存 MB</label>
            <input id="game-memory" className="input mono" value={memory} onChange={(e) => setMemory(e.target.value.replace(/\D/g, ""))} />
          </div>
          <div className="inline-alert neutral"><Box size={15} /> 客户端文件会下载到 MC-Ops 共享仓库，实例存档放在独立目录；安装进度可以在主界面查看。</div>
        </div>
        <footer className="modal-foot">
          <p className="foot-note">安装会下载客户端 jar、库和资源文件，首次可能需要几分钟。当前使用离线账户。</p>
          <div className="foot-actions">
            <button className="btn ghost" onClick={onClose} disabled={submitting}>取消</button>
            <button className="btn primary" onClick={submit} disabled={!version || loading || Boolean(catalogError) || (loader !== "vanilla" && !loaderVersion)}><Box size={15} /> 安装并创建</button>
          </div>
        </footer>
      </section>
    </div>
  );
}
