import { useState } from "react";
import { AlertTriangle, FolderOpen, LoaderCircle, X } from "lucide-react";
import type { ImportCandidate } from "@mcops/contracts";
import { bridge, errorMessage, rpc } from "../api";

export default function ImportGameDialog({ onClose, onImported, onError }: { onClose: () => void; onImported: () => void; onError: (message: string) => void }) {
  const [root, setRoot] = useState("");
  const [items, setItems] = useState<ImportCandidate[]>([]);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);

  const scan = async () => {
    if (!root.trim()) return;
    setBusy(true);
    try {
      const list = await rpc("games.importScan", { root: root.trim() });
      setItems(list);
      setSelected(list.find((item) => item.launchable)?.versionId ?? "");
    } catch (error) {
      onError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const choose = async () => {
    const selectedPath = await bridge.selectDirectory();
    if (selectedPath) setRoot(selectedPath);
  };
  const commit = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await rpc("games.importCommit", { root: root.trim(), versionId: selected });
      onImported();
    } catch (error) {
      onError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop" role="presentation">
      <section className="modal import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <header className="modal-head">
          <div><span className="eyebrow">IMPORT</span><h2 id="import-title">导入现有 .minecraft</h2></div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
        </header>
        <div className="import-body">
          <div className="field-block">
            <label className="field-label" htmlFor="import-root">Minecraft 根目录</label>
            <div className="input-with-button">
              <input id="import-root" className="input mono" value={root} onChange={(e) => setRoot(e.target.value)} placeholder="例如 C:\Users\你\AppData\Roaming\.minecraft" />
              <button className="btn ghost" onClick={() => void choose()}><FolderOpen size={15} /> 选择</button>
              <button className="btn primary" onClick={() => void scan()} disabled={busy || !root.trim()}>{busy ? <LoaderCircle size={15} className="spin" /> : null} 扫描</button>
            </div>
          </div>
          {items.length > 0 && (
            <div className="import-list">
              {items.map((item) => (
                <label key={item.versionId} className={`import-row ${selected === item.versionId ? "selected" : ""} ${item.launchable ? "" : "broken"}`}>
                  <input type="radio" name="import-version" checked={selected === item.versionId} onChange={() => setSelected(item.versionId)} disabled={!item.launchable} />
                  <div><strong>{item.versionId}</strong><span>{item.mcVersion} · {item.loader}{item.loaderVersion ? ` ${item.loaderVersion}` : ""}</span></div>
                  <small>{!item.launchable ? <><AlertTriangle size={12} /> 缺少 jar 或库</> : item.missingAssets ? "资源索引缺失，启动前可修复" : "可启动"}</small>
                </label>
              ))}
            </div>
          )}
          {!items.length && !busy && <div className="import-empty">选择 `.minecraft` 根目录并扫描。导入是引用式，不会改动原安装。</div>}
        </div>
        <footer className="modal-foot">
          <p className="foot-note">引用型实例使用原目录的游戏文件；删除实例不会删除原 `.minecraft`。</p>
          <div className="foot-actions">
            <button className="btn ghost" onClick={onClose}>取消</button>
            <button className="btn primary" onClick={() => void commit()} disabled={!selected || busy}>导入所选版本</button>
          </div>
        </footer>
      </section>
    </div>
  );
}
