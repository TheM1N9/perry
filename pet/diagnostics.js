import { BrowserWindow, app, webContents } from "electron";

/**
 * Where the memory and the processor go, process by process, with each renderer named by the window it draws
 * (app.getAppMetrics() joined to webContents.getOSProcessId()). Shown from the tray's Diagnostics item, and written
 * to a file the owner can attach to a report.
 */
export function diagnostics() {
  const named = new Map();
  for (const contents of webContents.getAllWebContents()) {
    if (contents.isDestroyed()) continue;
    const pid = contents.getOSProcessId();
    if (!pid) continue;
    const window = BrowserWindow.fromWebContents(contents);
    const label = window && !window.isDestroyed() ? `${window.getTitle() || "window"}${window.isVisible() ? "" : " (hidden)"}` : "view";
    named.set(pid, [...(named.get(pid) ?? []), label]);
  }
  const rows = app.getAppMetrics().map((metric) => ({
    pid: metric.pid,
    type: metric.type,
    name: metric.serviceName || metric.name || "",
    window: (named.get(metric.pid) ?? []).join(", "),
    cpu: Math.round(metric.cpu.percentCPUUsage * 10) / 10,
    wakeups: metric.cpu.idleWakeupsPerSecond,
    // workingSetSize is in KB.
    mb: Math.round(metric.memory.workingSetSize / 1024),
  }));
  const main = process.memoryUsage();
  const mb = (bytes) => Math.round(bytes / 1048576);
  const pad = (value, width) => String(value).padEnd(width);
  const lines = [
    `Perry Pet ${app.getVersion()} (Electron ${process.versions.electron}) at ${new Date().toISOString()}`,
    "",
    `${pad("pid", 8)}${pad("type", 14)}${pad("cpu %", 8)}${pad("wake/s", 8)}${pad("MB", 7)}window / service`,
    ...rows.map((row) => `${pad(row.pid, 8)}${pad(row.type, 14)}${pad(row.cpu, 8)}${pad(row.wakeups, 8)}${pad(row.mb, 7)}${row.window || row.name}`),
    "",
    `main process: rss ${mb(main.rss)} MB, heap used ${mb(main.heapUsed)} of ${mb(main.heapTotal)} MB, external ${mb(main.external)} MB, array buffers ${mb(main.arrayBuffers)} MB`,
    `total: ${rows.reduce((sum, row) => sum + row.mb, 0)} MB working set across ${rows.length} processes`,
  ];
  return { rows, text: lines.join("\n") };
}
