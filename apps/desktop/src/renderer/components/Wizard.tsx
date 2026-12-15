import { useEffect, useMemo, useState } from "react";
import { Box, Check, FolderOpen, LoaderCircle, RefreshCw, Server, X } from "lucide-react";
import type { CreateInstanceInput, InstanceView, ProviderId, VersionInfo } from "@mcops/contracts";
import { bridge, errorMessage, rpc } from "../api";

interface Props {
  dataDir: string;
  onClose: () => void;
  onCreated: (instance: InstanceView) => void;
  onError: (message: string) => void;
}

function sanitizeFolder(name: string): string {
  const cleaned = name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/\s+/g, "-").slice(0, 28);
  return cleaned || "server";
}

export default function Wizard({ dataDir, onClose, onCreated, onError }: Props) {
  const [provider, setProvider] = useState<ProviderId>("paper");
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [version, setVersion] = useState("");
  const [manualVersion, setManualVersion] = useState("");
  const [catalogState, setCatalogState] = useState<"loading" | "ready" | "error">("loading");
  const [catalogError, setCatalogError] = useState("");
  const [name, setName] = useState("我的生存服");
  const [directory, setDirectory] = useState(() => `${dataDir}\\servers\\survival-${crypto.randomUUID().slice(0, 6)}`);
  const [port, setPort] = useState("25565");
  const [memoryMb, setMemoryMb] = useState("2048");
  const [allowLan, setAllowLan] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setCatalogState("loading");
    setCatalogError("");
    rpc("catalog.versions", { provider })
      .then((list) => {
        if (!active) return;
        setVersions(list);
        setVersion(list.find((v) => v.version === "1.21.1")?.version ?? list[0]?.version ?? "");
        setCatalogState("ready");
      })
      .catch((error) => {
        if (!active) return;
        setCatalogError(errorMessage(error));
        setCatalogState("error");
      });
    return () => {
      active = false;
    };
  }, [provider, reloadKey]);

  const effectiveVersion = catalogState === "error" ? manualVersion.trim() : version;
  const portNumber = Number(port);
  const memoryNumber = Number(memoryMb);
  const canSubmit = useMemo(
    () =>
      !submitting &&
      name.trim().length > 0 &&
      name.trim().length <= 40 &&
      directory.trim().length > 2 &&
      /^\d+(\.\d+){1,3}$/.test(effectiveVersion) &&
      Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535 &&
      Number.isInteger(memoryNumber) && memoryNumber >= 512 && memoryNumber <= 131072,
    [submitting, name, directory, effectiveVersion, portNumber, memoryNumber],
  );

  const pickDirectory = async () => {
    const selected = await bridge.selectDirectory();
    if (selected) setDirectory(selected);
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setFormError("");
    try {
      const input: CreateInstanceInput = {
        name: name.trim(),
        provider,
        mcVersion: effectiveVersion,
        directory: directory.trim(),
        port: portNumber,
        memoryMb: memoryNumber,
        allowLan,
      };
      const created = await rpc("instances.create", input);
      onCreated(created);
    } catch (error) {
      const message = errorMessage(error);
      setFormError(message);
      onError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !submitting) onClose(); }}>
      <section className="modal wizard" role="dialog" aria-modal="true" aria-labelledby="wizard-title">
        <header className="modal-head">
          <div>
            <span className="eyebrow">NEW INSTANCE</span>
            <h2 id="wizard-title">开一台新服务器</h2>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={submitting} aria-label="关闭"><X size={18} /></button>
        </header>
        <div className="wizard-body">
          <div className="field-block">
            <label className="field-label">服务端内核</label>
            <div className="provider-grid">
              <button type="button" className={`provider-card ${provider === "paper" ? "selected" : ""}`} onClick={() => setProvider("paper")}>
                <span className="provider-icon paper"><Box size={21} /></span>
                <span><strong>Paper</strong><small>性能优化 · 适合常规生存与插件服</small></span>
                {provider === "paper" && <span className="check-dot"><Check size={12} /></span>}
              </button>
              <button type="button" className={`provider-card ${provider === "vanilla" ? "selected" : ""}`} onClick={() => setProvider("vanilla")}>
                <span className="provider-icon vanilla"><Server size={21} /></span>
                <span><strong>原版 Vanilla</strong><small>Mojang 官方服务端 · 保持原汁原味</small></span>
                {provider === "vanilla" && <span className="check-dot"><Check size={12} /></span>}
              </button>
            </div>
          </div>

          <div className="form-row two">
            <div className="field-block">
              <label className="field-label" htmlFor="wizard-version">Minecraft 版本</label>
              {catalogState === "loading" && <div className="input-fake"><LoaderCircle size={15} className="spin" /> 正在读取版本目录…</div>}
              {catalogState === "ready" && (
                <select id="wizard-version" className="input" value={version} onChange={(e) => setVersion(e.target.value)}>
                  {versions.map((v) => <option key={v.version} value={v.version}>{v.version} · Java {v.javaMajor}</option>)}
                </select>
              )}
              {catalogState === "error" && (
                <div className="catalog-fallback">
                  <input className="input" value={manualVersion} onChange={(e) => setManualVersion(e.target.value)} placeholder="手动输入，例如 1.21.1" aria-label="手动输入版本号" />
                  <button className="btn ghost small" onClick={() => setReloadKey((k) => k + 1)}><RefreshCw size={13} /> 重试</button>
                  <p className="field-error">版本目录暂时取不到：{catalogError}</p>
                </div>
              )}
              <p className="field-hint">基线支持 1.20.6 及以上的原版 / Paper 稳定版，自动准备 Java 21。</p>
            </div>
            <div className="field-block">
              <label className="field-label" htmlFor="wizard-name">实例名称</label>
              <input id="wizard-name" className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
              <p className="field-hint">只显示在 MC-Ops 中，可以随时修改。</p>
            </div>
          </div>

          <div className="field-block">
            <label className="field-label" htmlFor="wizard-directory">实例目录</label>
            <div className="input-with-button">
              <input id="wizard-directory" className="input mono" value={directory} onChange={(e) => setDirectory(e.target.value)} spellCheck={false} />
              <button type="button" className="btn ghost" onClick={pickDirectory}><FolderOpen size={15} /> 选择空目录</button>
            </div>
            <p className="field-hint">世界、配置和服务端 jar 都放在这里；备份存放在 MC-Ops 数据目录。</p>
          </div>

          <div className="form-row three">
            <div className="field-block">
              <label className="field-label" htmlFor="wizard-port">服务器端口</label>
              <input id="wizard-port" className="input mono" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="field-block">
              <label className="field-label" htmlFor="wizard-memory">最大内存 <span className="unit">MB</span></label>
              <input id="wizard-memory" className="input mono" inputMode="numeric" value={memoryMb} onChange={(e) => setMemoryMb(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="field-block">
              <span className="field-label">网络范围</span>
              <label className="check-line">
                <input type="checkbox" checked={allowLan} onChange={(e) => setAllowLan(e.target.checked)} />
                <span>允许局域网玩家连接</span>
              </label>
              <p className="field-hint">默认只监听本机 127.0.0.1。</p>
            </div>
          </div>
          {(portNumber < 1 || portNumber > 65535) && <div className="inline-alert danger">端口需要是 1–65535 的整数。</div>}
          {(memoryNumber < 512 || memoryNumber > 131072) && <div className="inline-alert danger">最大内存需要至少 512 MB，建议生存服预留 2048 MB 以上。</div>}
          {formError && <div className="inline-alert danger">{formError}</div>}
        </div>
        <footer className="modal-foot">
          <p className="foot-note">下一步将下载并校验服务端与 Java 运行时；同意 Mojang EULA 的步骤单独确认，不会代你勾选。</p>
          <div className="foot-actions">
            <button className="btn ghost" onClick={onClose} disabled={submitting}>取消</button>
            <button className="btn primary" onClick={() => void submit()} disabled={!canSubmit}>
              {submitting ? <LoaderCircle size={16} className="spin" /> : <Box size={16} />}
              {submitting ? "正在创建…" : "创建并安装"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
