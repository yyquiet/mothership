import { defineExtension } from "@mothership/console-sdk";
import minimal from "../../../examples/console-extensions/minimal-theme/extension";

const base = minimal.contributes.theme;
const targets = { login: true, workbench: true };
const pixel = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";

export const standard = defineExtension({ ...minimal, contributes: { theme: { ...base, targets } } });
export const illustrated = defineExtension({
  ...minimal, key: "illustrated-test", name: "Illustrated",
  contributes: { theme: {
    ...base, targets,
    light: { ...base.light, brand: base.light.link },
    assets: { scene: pixel, model: pixel, modelEmblem: pixel },
  } },
});
