import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FileCog, RefreshCw, RotateCcw, Save } from "lucide-react";
import type { InstanceView, PropertiesDocument } from "@mcops/contracts";
import { errorMessage, McopsError, rpc } from "../api";

interface Props {
  instance: InstanceView;
  onToast: (message: string, kind?: "info" | "success" | "error") => void;
  onInstanceChanged: () => void;
}

export default function PropertiesTab({ instance, onToast, onInstanceChanged }: Props) {
  const [doc, setDoc] = useState<PropertiesDocument | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const load = async (quiet = false) => {
    setLoading(true);
    setError("");
    try {
      const result = await rpc("properties.get", { id: instance.id });
      setDoc(result);
      setDraft(Object.fromEntries(result.entries.map((e) => [e.key, e.value])));
      if (!quiet) onToast("已从磁盘重新载入 server.properties", "info");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setDoc(null);
    void load(true);
  }, [instance.id]);

  const dirtyKeys = useMemo(() => {
    if (!doc) return [];
    return doc.entries.filter((e) => draft[e.key] !== e.value).map((e) => e.key);
  }, [doc, draft]);
  const dirty = dirtyKeys.length > 0;

  const save = async () => {
    if (!doc || !dirty || saving) return;
    setSaving(true);
    setError("");
    try {
      const values: Record<string, string> = {};
      for (const key of dirtyKeys) values[key] = draft[key] ?? "";
      const next = await rpc("properties.save", { id: instance.id, revision: doc.revision, values });
      setDoc(next);
      setDraft(Object.fromEntries(next.entries.map((e) => [e.key, e.value])));
      onToast("配置已保存；带“需重启”标记的字段会在下次启动时生效", "success");
      onInstanceChanged();
    } catch (err) {
      const message = errorMessage(err);
      setError(err instanceof McopsError && err.code === "PROPERTIES_CONFLICT" ? `${message}。可点击“重新载入”放弃当前更改。` : message);
      onToast(message, "error");
    } finally {
      setSaving(false);
    }
  };

  if (loading && !doc) return <div className="tab-empty"><RefreshCw size={22} className="spin" /><p>正在读取服务器配置…</p></div>;
  if (!doc) return <div className="tab-stack"><div className="inline-alert danger">{error || "尚未找到 server.properties，请先完成安装。"}</div><button className="btn ghost" onClick={() => void load()}><RefreshCw size={14} /> 重试</button></div>;

  const activeEntries = doc.entries.filter((e) => !e.advanced);
  const advancedEntries = doc.entries.filter((e) => e.advanced);
  const renderEntry = (entry: PropertiesDocument["entries"][number]) => {
    const value = draft[entry.key] ?? "";
    const changed = value !== entry.value;
    return (
      <div className={`property-row ${changed ? "changed" : ""}`} key={entry.key}>
        <div className="property-label">
          <label htmlFor={`prop-${entry.key}`}>{entry.label}{changed && <span className="changed-dot" title="未保存的修改" />}</label>
          <code>{entry.key}</code>
          <p>{entry.help}</p>
        </div>
        <div className="property-control">
          {entry.type === "boolean" ? (
            <button
              id={`prop-${entry.key}`}
              type="button"
              role="switch"
              aria-checked={value === "true"}
              className={`switch ${value === "true" ? "on" : ""}`}
              onClick={() => setDraft((d) => ({ ...d, [entry.key]: value === "true" ? "false" : "true" }))}
            ><span /></button>
          ) : entry.options ? (
            <select id={`prop-${entry.key}`} className="input" value={value} onChange={(e) => setDraft((d) => ({ ...d, [entry.key]: e.target.value }))}>
              {!entry.options.includes(value) && <option value={value}>{value}（当前值）</option>}
              {entry.options.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          ) : (
            <input
              id={`prop-${entry.key}`}
              className={`input ${entry.type === "number" ? "mono" : ""}`}
              value={value}
              inputMode={entry.type === "number" ? "numeric" : undefined}
              onChange={(e) => setDraft((d) => ({ ...d, [entry.key]: entry.type === "number" ? e.target.value.replace(/\D/g, "") : e.target.value }))}
            />
          )}
          {entry.restartRequired && <span className="restart-badge">需重启</span>}
        </div>
      </div>
    );
  };

  return (
    <div className="tab-stack properties-tab">
      <div className="section-head">
        <div><h3>server.properties</h3><p>只替换你改动的键，原文件的注释、空行、顺序和其他设置都会保留。</p></div>
        <div className="head-actions">
          <button className="btn ghost small" onClick={() => void load(true)} disabled={saving || loading}><RefreshCw size={14} className={loading ? "spin" : ""} /> 重新载入</button>
          <button className="btn ghost small" onClick={() => setDraft(Object.fromEntries(doc.entries.map((e) => [e.key, e.value])))} disabled={!dirty || saving}><RotateCcw size={14} /> 撤销更改</button>
          <button className="btn primary small" onClick={() => void save()} disabled={!dirty || saving}><Save size={14} /> {saving ? "保存中…" : dirty ? `保存 ${dirtyKeys.length} 项更改` : "没有更改"}</button>
        </div>
      </div>
      {error && <div className="inline-alert danger">{error}</div>}
      {instance.status === "running" && <div className="inline-alert warning">服务器正在运行。保存后不会自动重启；标有“需重启”的字段在下次启动时生效，其余字段由服务端决定何时重新读取。</div>}
      {doc.unknownKeys.length > 0 && (
        <div className="inline-alert neutral unknown-banner">
          <FileCog size={16} />
          <div>
            <strong>还有 {doc.unknownKeys.length} 个键未纳入可视化表单</strong>
            <code>{doc.unknownKeys.slice(0, 8).join(" · ")}{doc.unknownKeys.length > 8 ? " · …" : ""}</code>
            <p>这些键会原样保留，可在 server.properties 或控制台中管理。</p>
          </div>
        </div>
      )}
      <div className="property-list">{activeEntries.map(renderEntry)}</div>
      {advancedEntries.length > 0 && (
        <div className="advanced-properties">
          <button className="collapse-head" onClick={() => setShowAdvanced((v) => !v)}>
            {showAdvanced ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            <span>高级设置</span><small>{advancedEntries.length} 项</small>
          </button>
          {showAdvanced && <div className="property-list">{advancedEntries.map(renderEntry)}</div>}
        </div>
      )}
    </div>
  );
}
