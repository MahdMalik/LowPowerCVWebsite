"use client";

import { useEffect, useRef } from "react";

// Shared console window. `logs` is owned by the parent.
// Used by EspSerialLog and WebsiteSerialLog.
export default function LogConsole({ title, logs, onClear, emptyText = "No logs yet." }) {
  const scrollRef = useRef(null);

  // Keep the newest line in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);

  return (
    <section className="flex flex-col border border-zinc-400 dark:border-zinc-600">
      <div className="flex items-center justify-between border-b border-zinc-400 px-2 py-1 text-sm font-semibold dark:border-zinc-600">
        <span>{title}</span>
        <button type="button" className="text-xs font-normal underline" onClick={onClear}>
          clear
        </button>
      </div>
      <div
        ref={scrollRef}
        className="h-36 overflow-y-auto bg-black p-2 font-mono text-xs text-green-400"
      >
        {logs.length === 0 ? (
          <div className="text-zinc-500">{emptyText}</div>
        ) : (
          // Each entry is a string, or { text, className } to color the line.
          logs.map((line, i) => (
            <div key={i} className={`whitespace-pre-wrap ${line.className ?? ""}`}>
              {typeof line === "string" ? line : line.text}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
