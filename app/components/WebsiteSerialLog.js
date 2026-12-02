"use client";

import LogConsole from "./LogConsole";

// Commands the website sends to the ESP32 (website -> esp), plus the
// website's own connection events (connecting, connected, dropped, send failed).
export default function WebsiteSerialLog({ logs, onClear }) {
  return (
    <LogConsole
      title="Website serial log (outgoing)"
      logs={logs}
      onClear={onClear}
      emptyText="Nothing sent yet."
    />
  );
}
