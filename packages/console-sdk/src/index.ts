import { z } from "zod";
export { z };

/** 只读取本次请求的会话主体，不允许指定其他账号。 */
export const sessionContract = {
  contract: "mothership.identity.session", version: "1.0.0",
  methods: { current: { output: z.strictObject({ userId: z.string() }) } },
} as const;
export { satisfies as satisfiesService, rcompare as compareServiceVersions } from "semver";
export { compileServices } from "./declaration";
export { featureDependencies, type FeatureState, type FeatureStatus, type FeatureDependency } from "./features";
export { contractVersion, isSupportedManifest, validateGroupSet, type Manifest } from "./manifest";
export { defineExtension, type Contracts, type Extension } from "./declaration";
export { verifyThemeAssets, type ThemeContribution, type ThemeEmblemKind } from "./theme";
export { accepts, type ConfigField, type ConfigScope } from "./definitions";
export { mismatch, ContractError, type WireSchema } from "./schema";
export { maxBytes, pack, unpack } from "./archive";
export { SdkError } from "./errors";
