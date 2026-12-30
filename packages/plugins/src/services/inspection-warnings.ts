import type { PluginInspectionWarning } from "../../contracts";
import { publicPluginLocation } from "./sensitive-path";

/** One bounded example per rule. A large bundle cannot flood the review UI or hide another rule. */
export class InspectionWarnings {
  private readonly examples = new Map<PluginInspectionWarning["rule"], PluginInspectionWarning>();

  add(rule: PluginInspectionWarning["rule"], path: string) {
    if (this.examples.has(rule)) return;
    const file = publicPluginLocation(path);
    this.examples.set(rule, { rule, ...(file ? { file } : {}) });
  }

  fields() {
    return this.examples.size ? { inspectionWarnings: Array.from(this.examples.values()) } : {};
  }
}
