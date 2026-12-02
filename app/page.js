import SerialLog from "./components/SerialLog";
import LastImage from "./components/LastImage";
import ExperimentControls from "./components/ExperimentControls";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
      <h1 className="text-lg font-semibold">ESP32 Low Power CV</h1>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_auto]">
        <SerialLog />
        <LastImage />
      </div>
      <ExperimentControls />
    </main>
  );
}
