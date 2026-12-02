"use client";

import LogConsole from "./LogConsole";

// Messages received from the ESP32 (esp -> website), summarized: type and
// small fields only, never the raw image bytes.
export default function EspSerialLog({ logs, onClear }) {
  return (
    <LogConsole
      title="ESP serial log (incoming)"
      logs={logs}
      onClear={onClear}
      emptyText="Nothing received yet."
    />
  );
}
