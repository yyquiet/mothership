import { bootstrapApi, checkRelease } from "./cloud-release-install.mjs";
import { createRuntimeUpdate } from "../runtime-update.mjs";

/** Supplies the cloud installer's compatibility checks to the shared selection and rollback logic. */
export function createReleaseUpdate(config, hooks) {
  return createRuntimeUpdate({ ...config, bootstrapApi, checkRelease }, hooks);
}
