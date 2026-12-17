import { formatter } from "../locale.mjs";

const number = formatter(Intl.NumberFormat, { maximumFractionDigits: 2 });

/** Uses the workbench's 1024-based sizes with familiar KB, MB and GB labels. */
export function formatPluginSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  const unit = bytes > 0 ? Math.max(0, Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)))) : 0;
  return number().format(bytes / 1024 ** unit) + " " + units[unit];
}
