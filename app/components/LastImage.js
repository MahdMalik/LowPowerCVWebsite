"use client";

import { useState } from "react";

// Placeholder for the last picture received from the ESP32.
// imageType is either "raw" (camera capture only) or "annotated" (capture + keypoints).
export default function LastImage() {
  const [imageType] = useState(null);

  const label =
    imageType === "raw"
      ? "Camera capture"
      : imageType === "annotated"
        ? "Camera capture + keypoints"
        : "None received";

  return (
    <section className="flex flex-col border border-zinc-400 dark:border-zinc-600">
      <div className="flex items-center justify-between border-b border-zinc-400 px-2 py-1 text-sm font-semibold dark:border-zinc-600">
        <span>Last received image</span>
        <span className="text-xs font-normal">{label}</span>
      </div>
      <div className="flex items-center justify-center p-2">
        <div className="flex aspect-square h-76 items-center justify-center border border-dashed border-zinc-400 text-sm text-zinc-500">
          no image
        </div>
      </div>
    </section>
  );
}
