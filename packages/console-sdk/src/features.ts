import type { Manifest } from "./manifest";

export type FeatureStatus = "available" | "degraded" | "blocked" | "unconfirmed";
export type FeatureState = { status: FeatureStatus; reason?: "dependency" };
export type FeatureDependency = { key: string; optional: boolean };

/** 只列当前功能显式声明的能力；重复项和非能力引用在清单边界拒绝。 */
export function featureDependencies(features: Manifest["features"]): Record<string, FeatureDependency[]> {
  return Object.fromEntries(Object.entries(features ?? {}).map(([id, feature]) => [id, [
    ...(feature.requires ?? []).map(key => ({ key, optional: false })),
    ...(feature.optional ?? []).map(key => ({ key, optional: true })),
  ]]));
}
