import { standard } from "./theme";

// This example must also load when copied outside the Mothership workspace.
export default {
  key: "minimal-theme",
  name: "Minimal",
  version: "1.0.0",
  host: "^2.2.0",
  contributes: { theme: standard },
} as const;
