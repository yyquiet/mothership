// Service-side input. Managed Hosts embed the same projection at build time.
import { checkCatalog, portableCatalog, resolveTarget } from "./build.mjs";

const target = resolveTarget();
// Production always consumes the file bound to the image's build record.
const file = process.env.NODE_ENV === "production" ? undefined : process.env.DSH_BUILD_CATALOG;
export default portableCatalog(target, checkCatalog(target, file));
