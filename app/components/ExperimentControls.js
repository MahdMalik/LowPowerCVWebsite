"use client";

import { useState } from "react";

const inputClass =
  "border border-zinc-400 bg-transparent px-2 py-1 disabled:opacity-50 dark:border-zinc-600";
const buttonClass =
  "border border-zinc-500 px-3 py-1 hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent dark:hover:bg-zinc-800";

const PHASE_LABEL = {
  startIdle: "measuring starting idle baseline",
  warmup: "warm-up inferences (not recorded)",
  inferring: "running inferences",
  finalIdle: "measuring final idle baseline",
};

// Experiment settings + control buttons. `exp` is the ExperimentRunner state.
export default function ExperimentControls({
  connected,
  exp,
  onBegin,
  onEnd,
  onCaptureFrame,
  onCaptureInference,
}) {
  const [settings, setSettings] = useState({
    numImages: "100",
    modelType: "",
    experimentType: "latency_energy",
    seed: "0",
    warmup: "2",
    resolution: "224",
    mode: "error",
  });
  const set = (key) => (e) => setSettings((s) => ({ ...s, [key]: e.target.value }));

  const busy = exp.running || exp.starting;
  const isAccuracy = settings.experimentType === "accuracy";

  let statusText = "idle";
  if (exp.starting) statusText = "starting…";
  else if (exp.running) {
    statusText = `${PHASE_LABEL[exp.phase] ?? exp.phase} · ${exp.done}/${exp.total}`;
  }

  return (
    <section className="flex flex-col gap-4 border border-zinc-400 p-3 dark:border-zinc-600">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-sm font-semibold">Experiment settings</h2>
        <span className="text-xs">
          Status:{" "}
          <span className={exp.running ? "font-semibold text-green-600" : "text-zinc-500"}>
            {statusText}
          </span>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-4 lg:grid-cols-7">
        <label className="flex flex-col gap-1">
          Num images
          <input
            type="number"
            min={1}
            className={inputClass}
            disabled={busy}
            value={settings.numImages}
            onChange={set("numImages")}
          />
        </label>
        <label className="flex flex-col gap-1">
          Model type
          <input
            type="text"
            className={inputClass}
            disabled={busy}
            value={settings.modelType}
            onChange={set("modelType")}
          />
        </label>
        <label className="flex flex-col gap-1">
          Experiment type
          <select
            className={inputClass}
            disabled={busy}
            value={settings.experimentType}
            onChange={set("experimentType")}
          >
            <option value="latency_energy">Latency / energy</option>
            <option value="accuracy">Accuracy</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Eval set seed {!isAccuracy && <span className="text-xs text-zinc-500">(accuracy only)</span>}
          <input
            type="number"
            className={inputClass}
            disabled={busy || !isAccuracy}
            value={settings.seed}
            onChange={set("seed")}
          />
        </label>
        <label className="flex flex-col gap-1">
          Input resolution{" "}
          {!isAccuracy && <span className="text-xs text-zinc-500">(accuracy only)</span>}
          <select
            className={inputClass}
            disabled={busy || !isAccuracy}
            value={settings.resolution}
            onChange={set("resolution")}
          >
            {[96, 128, 160, 224].map((r) => (
              <option key={r} value={r}>
                {r}x{r}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Warm-up inferences{" "}
          {isAccuracy && <span className="text-xs text-zinc-500">(latency/energy only)</span>}
          <input
            type="number"
            min={0}
            className={inputClass}
            disabled={busy || isAccuracy}
            value={settings.warmup}
            onChange={set("warmup")}
          />
        </label>
        <label className="flex flex-col gap-1">
          If results exist
          <select className={inputClass} disabled={busy} value={settings.mode} onChange={set("mode")}>
            <option value="error">Error</option>
            <option value="append">Append</option>
            <option value="overwrite">Overwrite</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button
          type="button"
          className={buttonClass}
          disabled={busy || !connected}
          onClick={() => onBegin(settings)}
        >
          Begin experiment
        </button>
        <button type="button" className={buttonClass} disabled={!exp.running} onClick={onEnd}>
          End experiment
        </button>
        {exp.error ? (
          <span className="text-xs text-red-600">{exp.error}</span>
        ) : (
          exp.message && <span className="text-xs text-zinc-500">{exp.message}</span>
        )}
      </div>
      {exp.file && <div className="text-xs text-zinc-500">Results file: {exp.file}</div>}

      <hr className="border-zinc-400 dark:border-zinc-600" />

      <div className="flex flex-wrap gap-2 text-sm">
        <button
          type="button"
          className={buttonClass}
          disabled={busy || !connected}
          onClick={onCaptureFrame}
        >
          Capture cam frame
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={busy || !connected}
          onClick={onCaptureInference}
        >
          Capture cam frame + inference
        </button>
      </div>
    </section>
  );
}
