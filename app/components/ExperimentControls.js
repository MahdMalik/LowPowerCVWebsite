"use client";

import { useState } from "react";

const inputClass =
  "border border-zinc-400 bg-transparent px-2 py-1 disabled:opacity-50 dark:border-zinc-600";
const buttonClass =
  "border border-zinc-500 px-3 py-1 hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent dark:hover:bg-zinc-800";

// Experiment settings + control buttons. Inputs are not wired to anything yet.
// The only live behaviour is tracking whether an experiment is running, which
// enables/disables the buttons accordingly.
export default function ExperimentControls({ connected, onCaptureFrame, onCaptureInference }) {
  const [inExperiment, setInExperiment] = useState(false);

  return (
    <section className="flex flex-col gap-4 border border-zinc-400 p-3 dark:border-zinc-600">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Experiment settings</h2>
        <span className="text-xs">
          Status:{" "}
          <span className={inExperiment ? "font-semibold text-green-600" : "text-zinc-500"}>
            {inExperiment ? "experiment running" : "idle"}
          </span>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
        <label className="flex flex-col gap-1">
          Num images
          <input type="number" min={1} className={inputClass} disabled={inExperiment} />
        </label>
        <label className="flex flex-col gap-1">
          Model type
          <input type="text" className={inputClass} disabled={inExperiment} />
        </label>
        <label className="flex flex-col gap-1">
          Experiment type
          <select className={inputClass} disabled={inExperiment}>
            <option value="latency_energy">Latency / energy</option>
            <option value="accuracy">Accuracy</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Eval set seed
          <input type="number" className={inputClass} disabled={inExperiment} />
        </label>
        <label className="flex flex-col gap-1">
          If metrics exist
          <select className={inputClass} disabled={inExperiment}>
            <option value="error">Error</option>
            <option value="append">Append</option>
            <option value="overwrite">Overwrite</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap gap-2 text-sm">
        <button
          type="button"
          className={buttonClass}
          disabled={inExperiment}
          onClick={() => setInExperiment(true)}
        >
          Begin experiment
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={!inExperiment}
          onClick={() => setInExperiment(false)}
        >
          End experiment
        </button>
      </div>

      <hr className="border-zinc-400 dark:border-zinc-600" />

      <div className="flex flex-wrap gap-2 text-sm">
        <button
          type="button"
          className={buttonClass}
          disabled={inExperiment || !connected}
          onClick={onCaptureFrame}
        >
          Capture cam frame
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={inExperiment || !connected}
          onClick={onCaptureInference}
        >
          Capture cam frame + inference
        </button>
      </div>
    </section>
  );
}
