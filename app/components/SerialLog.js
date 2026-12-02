"use client";

import { useEffect, useRef, useState } from "react";

// Console window for important logs coming back from the ESP32.
// `logs` is just an array of strings; push new lines onto it to print them.
export default function SerialLog() {
  const [logs, setLogs] = useState([]);
  const bottomRef = useRef(null);

  // Keep the newest line in view.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "nearest" });
  }, [logs]);

  return (
    <section className="flex flex-col border border-zinc-400 dark:border-zinc-600">
      <div className="flex items-center justify-between border-b border-zinc-400 px-2 py-1 text-sm font-semibold dark:border-zinc-600">
        <span>Serial log</span>
        <button
          type="button"
          className="text-xs font-normal underline"
          onClick={() => setLogs([])}
        >
          clear
        </button>
      </div>
      <div className="h-80 overflow-y-auto bg-black p-2 font-mono text-xs text-green-400">
        {logs.length === 0 ? (
          <div className="text-zinc-500">No logs yet.</div>
        ) : (
          logs.map((line, i) => (
            <div key={i} className="whitespace-pre-wrap">
              {line}
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </section>
  );
}
