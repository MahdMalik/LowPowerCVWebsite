// Summary statistics written into the results JSON when an experiment ends.

// Percentile with linear interpolation between closest ranks (same as
// numpy.percentile's default), p in [0, 100].
function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const pos = ((sorted.length - 1) * p) / 100;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// { n, mean, std, min, max, p50, p75, p90, p99 } over the finite numbers in `values`.
// p50 is the median. std is the sample standard deviation (n - 1).
export function stats(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  const n = xs.length;
  if (n === 0) return { n: 0, mean: null, std: null, min: null, max: null, p50: null, p75: null, p90: null, p99: null };
  const sorted = [...xs].sort((a, b) => a - b);
  const mean = xs.reduce((s, v) => s + v, 0) / n;
  const std = n > 1 ? Math.sqrt(xs.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0;
  return {
    n,
    mean,
    std,
    min: sorted[0],
    max: sorted[n - 1],
    p50: percentile(sorted, 50),
    p75: percentile(sorted, 75),
    p90: percentile(sorted, 90),
    p99: percentile(sorted, 99),
  };
}

function maxOf(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  return xs.length ? Math.max(...xs) : null;
}

function meanOf(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null;
}

// A session's idle power (mW): mean of its starting and ending baselines'
// average power (whichever exist). The baselines' energy values are NOT used:
// they cover the simulated window, whose length differs from the real
// inference time, so subtracting them would compare different durations.
export function sessionIdlePower(session) {
  return meanOf([session.startingIdlePower, session.endingIdlePower]);
}

// Net (above-idle) energy of one inference in mJ:
//   E_inference - P_idle * t_inference   (mW * s = mJ)
// which equals (P_inference - P_idle) * t_inference.
function netEnergy(d, idlePower) {
  if (idlePower == null || d.energyUsed == null || d.modelInference == null) return null;
  return d.energyUsed - idlePower * (d.modelInference / 1000);
}

// Every simulated (idle) inference of a session's baselines, starting and
// ending. Empty for sessions saved before these were stored.
function idleSamplesOf(session) {
  return [...(session.startingIdleData ?? []), ...(session.endingIdleData ?? [])];
}

// Stats over a list of data points. `idlePowers[i]` is the idle power of the
// session data[i] came from; `idleData` is the idle samples behind those
// baselines (latency/energy only).
function summarizeData(experimentType, data, idlePowers = [], idleData = []) {
  if (experimentType === "accuracy") {
    return {
      n: data.length,
      failed: data.filter((d) => d.mnae == null).length, // wrong keypoint count etc.
      mnaePercent: stats(data.map((d) => d.mnae)),
      // Per-image PCK in percent. Every image has the same 21 keypoints, so
      // the mean is the overall share of correct keypoints. n = 0 for runs
      // saved before PCK was recorded.
      pck10Percent: stats(data.map((d) => d.pck10)),
      pck20Percent: stats(data.map((d) => d.pck20)),
    };
  }

  return {
    n: data.length,
    modelInferenceMs: stats(data.map((d) => d.modelInference)),
    preprocessingMs: stats(data.map((d) => d.preprocessingTime)),
    // preprocessing + model inference, per sample
    endToEndMs: stats(data.map((d) => (d.preprocessingTime ?? NaN) + (d.modelInference ?? NaN))),
    // Total energy: the ESP's integral of power over the inference window.
    energyPerInference: stats(data.map((d) => d.energyUsed)),
    avgPowerPerInference: stats(data.map((d) => d.avgPower)),
    cameraSnapshotFps: stats(data.map((d) => d.cameraSnapshotFps)),
    idleBaselinePower: meanOf(idlePowers),
    // Spread of the individual simulated inferences in the idle baselines
    // (n = 0 / nulls for sessions saved before these were stored).
    idleSamplePower: stats(idleData.map((d) => d.avgPower)),
    idleSampleEnergy: stats(idleData.map((d) => d.energyUsed)),
    // Per inference, each against its own session's idle power.
    netEnergyPerInference: stats(data.map((d, i) => netEnergy(d, idlePowers[i]))),
    netPowerPerInference: stats(
      data.map((d, i) => (d.avgPower != null && idlePowers[i] != null ? d.avgPower - idlePowers[i] : null)),
    ),
  };
}

// Summary for one session, using that session's own idle power.
export function summarizeSession(experimentType, session) {
  const data = session.data ?? [];
  const idle = sessionIdlePower(session);
  const summary = summarizeData(experimentType, data, data.map(() => idle), idleSamplesOf(session));
  if (experimentType !== "accuracy") {
    summary.modelPeakMemoryKB = session.modelPeakMemoryKB ?? null;
    summary.modelMemory = session.modelMemory ?? null;
  }
  return summary;
}

// Summary for the whole file: every session's data pooled together, plus how
// much the per-session results vary between sessions (the "spread across
// repeats" the course protocol asks for).
export function summarizeOverall(results) {
  const type = results.experimentType;
  const sessions = (results.sessions ?? []).filter((s) => (s.data?.length ?? 0) > 0);
  const all = sessions.flatMap((s) => s.data);
  const allIdle = sessions.flatMap((s) => s.data.map(() => sessionIdlePower(s)));

  const perSession = sessions.map((s) => summarizeSession(type, s));
  const betweenSessions =
    type === "accuracy"
      ? {
          mnaePercentMean: stats(perSession.map((p) => p.mnaePercent.mean)),
          pck10PercentMean: stats(perSession.map((p) => p.pck10Percent.mean)),
          pck20PercentMean: stats(perSession.map((p) => p.pck20Percent.mean)),
        }
      : {
          modelInferenceMsP50: stats(perSession.map((p) => p.modelInferenceMs.p50)),
          modelInferenceMsP99: stats(perSession.map((p) => p.modelInferenceMs.p99)),
          endToEndMsP50: stats(perSession.map((p) => p.endToEndMs.p50)),
          energyPerInferenceMean: stats(perSession.map((p) => p.energyPerInference.mean)),
          netEnergyPerInferenceMean: stats(perSession.map((p) => p.netEnergyPerInference.mean)),
        };

  return {
    sessions: sessions.length,
    ...summarizeData(type, all, allIdle, sessions.flatMap(idleSamplesOf)),
    ...(type === "accuracy"
      ? {}
      : {
          modelPeakMemoryKB: maxOf(sessions.map((s) => s.modelPeakMemoryKB)),
          // Same model every session, so the latest session's breakdown.
          modelMemory: sessions.findLast((s) => s.modelMemory)?.modelMemory ?? null,
        }),
    // Each entry is stats over the per-session values (n = number of sessions).
    betweenSessions,
  };
}
