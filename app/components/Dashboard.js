"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EspSocket, DEFAULT_ESP_URL, MsgTypeName } from "@/lib/socket";
import EspSerialLog from "./EspSerialLog";
import WebsiteSerialLog from "./WebsiteSerialLog";
import LastImage from "./LastImage";
import ExperimentControls from "./ExperimentControls";

// How many ESP serial log entries to keep before dropping the oldest.
const MAX_ESP_LOGS = 500;

function timestamp(line) {
  return `${new Date().toLocaleTimeString()}  ${line}`;
}

// One-line summary of an incoming message. Small fields only, never raw bytes.
function describeIncoming(msg) {
  switch (msg.type) {
    case "cameraFrame":
      return `CAMERA_FRAME  dim=${msg.dim}x${msg.dim}  bytes=${msg.bytes?.length ?? 0}`;
    case "modelInference":
      return `MODEL_INFERENCE  dim=${msg.dim}x${msg.dim}  bytes=${msg.bytes?.length ?? 0}  keypoints=${msg.keypoints?.length ?? 0}`;
    case "decodeError":
      return `could not decode message: ${msg.error}`;
    default:
      return `unknown message type: ${msg.raw?.t}`;
  }
}

// Owns the single EspSocket instance and the state the socket feeds.
export default function Dashboard() {
  const [espLogs, setEspLogs] = useState([]);
  const [websiteLogs, setWebsiteLogs] = useState([]);
  const [status, setStatus] = useState("disconnected");
  const [lastImage, setLastImage] = useState(null);
  const espRef = useRef(null);

  // ESP log entries are objects ({ kind, text, time, level? }); EspSerialLog formats them.
  const addEspEntry = useCallback(
    (entry) => setEspLogs((prev) => [...prev.slice(-(MAX_ESP_LOGS - 1)), entry]),
    [],
  );
  const addWebsiteLog = useCallback(
    (line) => setWebsiteLogs((prev) => [...prev, timestamp(line)]),
    [],
  );

  useEffect(() => {
    const esp = new EspSocket(DEFAULT_ESP_URL, {
      onStatus: setStatus,
      onLog: addWebsiteLog,
      onSent: (obj) => addWebsiteLog(`sent ${MsgTypeName[obj.t] ?? obj.t}`),
      onMessage: (msg) => {
        if (msg.type === "serialLog") {
          addEspEntry({ kind: "log", level: msg.level, text: msg.text, time: msg.time });
          return;
        }
        addEspEntry({ kind: "msg", text: describeIncoming(msg), time: Date.now() });
        if (msg.type === "cameraFrame") {
          setLastImage({ kind: "raw", dim: msg.dim, bytes: msg.bytes });
        } else if (msg.type === "modelInference") {
          setLastImage({
            kind: "annotated",
            dim: msg.dim,
            bytes: msg.bytes,
            keypoints: msg.keypoints,
          });
        }
      },
    });
    espRef.current = esp;
    esp.connect();
    return () => esp.close();
  }, [addEspEntry, addWebsiteLog]);

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">ESP32 Low Power CV</h1>
        <span className="text-xs">
          ESP32 ({DEFAULT_ESP_URL}):{" "}
          <span
            className={
              status === "connected"
                ? "font-semibold text-green-600"
                : status === "connecting"
                  ? "text-yellow-600"
                  : "text-red-600"
            }
          >
            {status}
          </span>
        </span>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_auto]">
        <div className="flex flex-col gap-4">
          <EspSerialLog logs={espLogs} onClear={() => setEspLogs([])} />
          <WebsiteSerialLog logs={websiteLogs} onClear={() => setWebsiteLogs([])} />
        </div>
        <LastImage image={lastImage} />
      </div>
      <ExperimentControls
        connected={status === "connected"}
        onCaptureFrame={() => espRef.current?.requestCameraFrame()}
        onCaptureInference={() => espRef.current?.requestModelInference()}
      />
    </main>
  );
}
