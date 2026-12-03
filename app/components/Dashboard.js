"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { EspSocket, DEFAULT_ESP_URL, MsgTypeName } from "@/lib/socket";
import { ExperimentRunner } from "@/lib/experiment";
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
    case "inferenceResult":
      return `INFERENCE_RESULT  keypoints=${msg.keypoints?.length ?? 0}`;
    case "startIdleEnd":
      return `START_IDLE_END  avgPower=${msg.avgPower}  energy=${msg.energy}`;
    case "finalIdleEnd":
      return `FINAL_IDLE_END  avgPower=${msg.avgPower}  energy=${msg.energy}`;
    case "latencyEnergyResult":
      return msg.idle
        ? `LATENCY_ENERGY_RESULT  idle (discarded)`
        : `LATENCY_ENERGY_RESULT  inf=${msg.modelInference}ms  pwr=${msg.avgPower}  nrg=${msg.energyUsed}  pre=${msg.preprocessingTime}ms  fps=${msg.cameraSnapshotFps}`;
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

  // Experiment state lives outside React; the UI just subscribes to it.
  const [runner] = useState(() => new ExperimentRunner());
  const exp = useSyncExternalStore(runner.subscribe, runner.getState, runner.getState);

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
      onStatus: (s) => {
        setStatus(s);
        if (s === "disconnected") runner.handleDisconnect();
      },
      onLog: addWebsiteLog,
      onSent: (obj) => addWebsiteLog(`sent ${MsgTypeName[obj.t] ?? obj.t}`),
      onMessage: (msg) => {
        if (msg.type === "serialLog") {
          addEspEntry({ kind: "log", level: msg.level, text: msg.text, time: msg.time });
          return;
        }
        addEspEntry({ kind: "msg", text: describeIncoming(msg), time: Date.now() });
        if (runner.handleMessage(msg)) return;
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
    runner.attach(esp, {
      log: addWebsiteLog,
      onImage: (img) => setLastImage({ kind: "experiment", ...img }),
    });
    esp.connect();
    return () => esp.close();
  }, [addEspEntry, addWebsiteLog, runner]);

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
        exp={exp}
        onBegin={(settings) => runner.begin(settings)}
        onEnd={() => runner.end()}
        onCaptureFrame={() => espRef.current?.requestCameraFrame()}
        onCaptureInference={() => espRef.current?.requestModelInference()}
      />
    </main>
  );
}
