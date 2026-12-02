"use client";

import LogConsole from "./LogConsole";

// ESP-IDF esp_log_level_t: 1=ERROR 2=WARN 3=INFO 4=DEBUG 5=VERBOSE.
// Letters ("E", "W", ...) are accepted too.
const LEVELS = {
  1: { tag: "E", className: "text-red-400" },
  2: { tag: "W", className: "text-yellow-300" },
  3: { tag: "I", className: "text-green-400" },
  4: { tag: "D", className: "text-sky-300" },
  5: { tag: "V", className: "text-zinc-400" },
};
const LETTER_TO_LEVEL = { E: 1, W: 2, I: 3, D: 4, V: 5 };

function levelInfo(level) {
  const key = typeof level === "string" ? LETTER_TO_LEVEL[level.toUpperCase()[0]] : level;
  return LEVELS[key] ?? { tag: "?", className: "text-zinc-300" };
}

// Everything that comes from the ESP32, in arrival order:
//   { kind: "log", level, text, time }  SERIAL_LOG lines, colored by level
//   { kind: "msg", text, time }         one-line summaries of other messages
//                                       (type and small fields, never raw bytes)
export default function EspSerialLog({ logs, onClear }) {
  const lines = logs.map((entry) => {
    const time = new Date(entry.time).toLocaleTimeString();
    if (entry.kind === "log") {
      const { tag, className } = levelInfo(entry.level);
      return { text: `${time}  ${tag}  ${entry.text}`, className };
    }
    return { text: `${time}  >  ${entry.text}`, className: "text-cyan-300" };
  });

  return (
    <LogConsole
      title="ESP serial log (incoming)"
      logs={lines}
      onClear={onClear}
      emptyText="Nothing received yet."
    />
  );
}
