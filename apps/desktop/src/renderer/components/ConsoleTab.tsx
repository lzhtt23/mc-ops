import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, Download, Eraser, Search, Send, TerminalSquare } from "lucide-react";
import type { InstanceView, LogLine } from "@mcops/contracts";
import { errorMessage, rpc } from "../api";

interface Props {
  instance: InstanceView;
  logs: LogLine[];
  onToast: (message: string, kind?: "info" | "success" | "error") => void;
  onCleared: () => void;
}

export default function ConsoleTab({ instance, logs, onToast, onCleared }: Props) {
  const [command, setCommand] = useState("");
  const [search, setSearch] = useState("");
  const [follow, setFollow] = useState(true);
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const scroller = useRef<HTMLDivElement>(null);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? logs.filter((l) => l.text.toLowerCase().includes(needle)) : logs;
  }, [logs, search]);

  useLayoutEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [visible, follow]);

  useEffect(() => {
    setFollow(true);
    setSearch("");
    setCommand("");
  }, [instance.id]);

  const send = async () => {
    const text = command.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await rpc("server.command", { id: instance.id, command: text });
      setHistory((h) => [text, ...h.filter((x) => x !== text)].slice(0, 40));
      setHistoryIndex(-1);
      setCommand("");
      setFollow(true);
    } catch (error) {
      onToast(errorMessage(error), "error");
    } finally {
      setSending(false);
    }
  };

  const handleKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = Math.min(historyIndex + 1, history.length - 1);
      if (next >= 0) {
        setHistoryIndex(next);
        setCommand(history[next] ?? "");
      }
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = historyIndex - 1;
      setHistoryIndex(next);
      setCommand(next >= 0 ? history[next] ?? "" : "");
    }
  };

  const exportLogs = () => {
    const text = visible.map((l) => `${l.ts} [${l.stream}] ${l.text}`).join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${instance.name}-console-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const clear = async () => {
    try {
      await rpc("logs.clear", { id: instance.id });
      onCleared();
      onToast("已清空控制台视图；磁盘上的日志仍会继续追加", "info");
    } catch (error) {
      onToast(errorMessage(error), "error");
    }
  };

  const running = instance.status === "running" || instance.status === "starting";
  return (
    <div className="tab-stack console-tab">
      <div className="console-toolbar">
        <div className="search-box"><Search size={15} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="筛选日志文本…" aria-label="筛选日志" /></div>
        <span className="log-count">{visible.length} / {logs.length} 行</span>
        <div className="toolbar-spacer" />
        <button className={`btn ghost small ${follow ? "active-soft" : ""}`} onClick={() => setFollow((v) => !v)}><ArrowDownToLine size={14} /> {follow ? "跟随末尾" : "已暂停跟随"}</button>
        <button className="btn ghost small" onClick={exportLogs} disabled={!visible.length}><Download size={14} /> 导出</button>
        <button className="btn ghost small" onClick={() => void clear()} disabled={!logs.length}><Eraser size={14} /> 清空视图</button>
      </div>
      <div className="console-window" ref={scroller} onScroll={(e) => {
        const el = e.currentTarget;
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
        if (!atBottom && follow) setFollow(false);
      }}>
        {visible.length === 0 ? (
          <div className="console-empty">
            <TerminalSquare size={30} strokeWidth={1.4} />
            <p>{logs.length ? "没有匹配的日志行" : instance.status === "stopped" ? "服务器尚未启动。启动后，控制台输出会实时出现在这里。" : "等待服务端输出…"}</p>
          </div>
        ) : (
          visible.map((line) => (
            <div key={line.seq} className={`log-line ${line.stream}`}>
              <span className="log-no">{String(line.seq).padStart(4, "0")}</span>
              <span className="log-time">{new Date(line.ts).toLocaleTimeString("zh-CN", { hour12: false })}</span>
              <span className="log-text">{line.text}</span>
            </div>
          ))
        )}
      </div>
      <form className="command-bar" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <span className="command-prompt">›</span>
        <input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={handleKey}
          placeholder={running ? "输入服务端命令，例如 list、say 你好、save-all" : "启动服务器后可发送命令"}
          disabled={!running || sending}
          aria-label="服务端命令"
          autoComplete="off"
          spellCheck={false}
        />
        <span className="key-hint">↑↓ 历史</span>
        <button className="btn primary small" disabled={!running || sending || !command.trim()}><Send size={14} /> 发送</button>
      </form>
    </div>
  );
}
