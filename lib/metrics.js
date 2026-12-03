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

// { n, mean, std, min, max, p50, p90, p99 } over the finite numbers in `values`.
// p50 is the median. std is the sample standard deviation (n - 1).
export function stats(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  const n = xs.length;
  if (n === 0) return { n: 0, mean: null, std: null, min: null, max: null, p50: null, p90: null, p99: null };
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
    p90: percentile(sorted, 90),
    p99: percentile(sorted, 99),
  };
}

function meanOf(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null;
}

// A session's idle baseline: mean of its starting and ending baselines
// (whichever exist), per fake inference.
export function sessionIdleBaseline(session) {
  return {
    energy: meanOf([session.startingAvgEnergy, session.endingAvgEnergy]),
    power: meanOf([session.startingIdlePower, session.endingIdlePower]),
  };
}

// Stats over a list of data points. `idle` is the baseline to subtract for
// the net numbers (latency/energy only).
function summarizeData(experimentType, data, idle) {
  if (experimentType === "accuracy") {
    return {
      n: data.length,
      failed: data.filter((d) => d.mnae == null).length, // wrong keypoint count etc.
      mnaePercent: stats(data.map((d) => d.mnae)),
    };
  }

  const energy = stats(data.map((d) => d.energyUsed));
  const power = stats(data.map((d) => d.avgPower));
  return {
    n: data.length,
    modelInferenceMs: stats(data.map((d) => d.modelInference)),
    preprocessingMs: stats(data.map((d) => d.preprocessingTime)),
    // preprocessing + model inference, per sample
    endToEndMs: stats(data.map((d) => (d.preprocessingTime ?? NaN) + (d.modelInference ?? NaN))),
    energyPerInference: energy,
    avgPowerPerInference: power,
    cameraSnapshotFps: stats(data.map((d) => d.cameraSnapshotFps)),
    idleBaselineEnergy: idle.energy,
    idleBaselinePower: idle.power,
    netEnergyPerInference:
      energy.mean != null && idle.energy != null ? energy.mean - idle.energy : null,
    netPowerPerInference: power.mean != null && idle.power != null ? power.mean - idle.power : null,
  };
}

// Summary for one session, using that session's own idle baselines.
export function summarizeSession(experimentType, session) {
  return summarizeData(experimentType, session.data ?? [], sessionIdleBaseline(session));
}

// Summary for the whole file: every session's data pooled together, plus how
// much the per-session results vary between sessions (the "spread across
// repeats" the course protocol asks for).
export function summarizeOverall(results) {
  const type = results.experimentType;
  const sessions = (results.sessions ?? []).filter((s) => (s.data?.length ?? 0) > 0);
  const all = sessions.flatMap((s) => s.data);

  const baselines = sessions.map(sessionIdleBaseline);
  const idle = {
    energy: meanOf(baselines.map((b) => b.energy)),
    power: meanOf(baselines.map((b) => b.power)),
  };

  const perSession = sessions.map((s) => summarizeData(type, s.data, sessionIdleBaseline(s)));
  const betweenSessions =
    type === "accuracy"
      ? { mnaePercentMean: stats(perSession.map((p) => p.mnaePercent.mean)) }
      : {
          modelInferenceMsP50: stats(perSession.map((p) => p.modelInferenceMs.p50)),
          modelInferenceMsP99: stats(perSession.map((p) => p.modelInferenceMs.p99)),
          endToEndMsP50: stats(perSession.map((p) => p.endToEndMs.p50)),
          energyPerInferenceMean: stats(perSession.map((p) => p.energyPerInference.mean)),
          netEnergyPerInference: stats(perSession.map((p) => p.netEnergyPerInference)),
        };

  return {
    sessions: sessions.length,
    ...summarizeData(type, all, idle),
    // Each entry is stats over the per-session values (n = number of sessions).
    betweenSessions,
  };
}
