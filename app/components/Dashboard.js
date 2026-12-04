"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { EspSocket, DEFAULT_ESP_URL, MsgTypeName } from "@/lib/socket";
import { ExperimentRunner } from "@/lib/experiment";
import EspSerialLog from "./EspSerialLog";
import WebsiteSerialLog from "./WebsiteSerialLog";
import LastImage from "./LastImage";
import ExperimentControls from "./ExperimentControls";
import { RESOLUTIONS } from "@/lib/dataset";
import { saveDebugCapture } from "@/lib/debugCapture";

const MODEL_RES_KEY = "modelResolution";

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
  const [espUrl, setEspUrl] = useState(DEFAULT_ESP_URL);
  const [lastImage, setLastImage] = useState(null);
  // Input resolution of the model flashed on the ESP. Used to place live
  // keypoints and as the eval set for accuracy runs. Remembered across reloads.
  const [modelRes, setModelRes] = useState(224);
  useEffect(() => {
    const saved = Number(localStorage.getItem(MODEL_RES_KEY));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore after hydration
    if (RESOLUTIONS.includes(saved)) setModelRes(saved);
  }, []);
  useEffect(() => {
    modelResRef.current = modelRes;
  }, [modelRes]);
  const changeModelRes = (e) => {
    const res = Number(e.target.value);
    setModelRes(res);
    localStorage.setItem(MODEL_RES_KEY, String(res));
  };
  const espRef = useRef(null);
  // Read inside the socket callback, which is created once.
  const modelResRef = useRef(224);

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
    // ?esp=ws://host:port/ws in the page URL overrides the ESP address
    // (another IP, or a mock server for testing).
    const url = new URLSearchParams(window.location.search).get("esp") || DEFAULT_ESP_URL;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- shown in the header
    setEspUrl(url);
    const esp = new EspSocket(url, {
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
          // Keep a copy on disk (debug/) so a bad prediction can be inspected.
          saveDebugCapture({ ...msg, modelRes: modelResRef.current })
            .then(({ files, checks: c }) =>
              addWebsiteLog(
                `[debug] saved ${files[1]} | ${c.count} kp, bbox x ${c.bbox?.xMin}-${c.bbox?.xMax} ` +
                  `y ${c.bbox?.yMin}-${c.bbox?.yMax}, palm ${c.palmSize}px @ ${c.palmAngleDeg}°, ` +
                  `${c.outOfImage} outside image`,
              ),
            )
            .catch((err) => addWebsiteLog(`[debug] could not save capture: ${err.message}`));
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
        <label className="ml-auto mr-4 flex items-center gap-2 text-xs">
          Model input resolution
          <select
            className="border border-zinc-400 bg-transparent px-1 py-0.5 disabled:opacity-50 dark:border-zinc-600"
            value={modelRes}
            disabled={exp.running || exp.starting}
            onChange={changeModelRes}
          >
            {RESOLUTIONS.map((r) => (
              <option key={r} value={r}>
                {r}x{r}
              </option>
            ))}
          </select>
        </label>
        <span className="text-xs">
          ESP32 ({espUrl}):{" "}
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
        <LastImage image={lastImage} modelRes={modelRes} />
      </div>
      <ExperimentControls
        connected={status === "connected"}
        exp={exp}
        onBegin={(settings) => runner.begin({ ...settings, resolution: modelRes })}
        onEnd={() => runner.end()}
        onCaptureFrame={() => espRef.current?.requestCameraFrame()}
        onCaptureInference={() => espRef.current?.requestModelInference()}
      />
    </main>
  );
}
