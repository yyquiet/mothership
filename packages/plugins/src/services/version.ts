import { compareIdentifiers, SemVer } from "semver";

/** Orders two concrete, validated package versions by SemVer precedence, ignoring build metadata. */
export function comparePluginVersions(left: string, right: string): number {
  const leftVersion = new SemVer(left);
  const rightVersion = new SemVer(right);
  const release = leftVersion.compareMain(rightVersion);
  if (release !== 0) return release;

  const leftParts = leftVersion.prerelease, rightParts = rightVersion.prerelease;
  if (!leftParts.length || !rightParts.length) return leftVersion.comparePre(rightVersion);
  const sharedLength = Math.min(leftParts.length, rightParts.length);
  for (let i = 0; i < sharedLength; i++) {
    const leftPart = String(leftParts[i]), rightPart = String(rightParts[i]);
    if (leftPart === rightPart) continue;
    // semver preserves large numeric identifiers as strings but coerces them to Number during comparison.
    if (/^\d+$/.test(leftPart) && /^\d+$/.test(rightPart)) return BigInt(leftPart) < BigInt(rightPart) ? -1 : 1;
    return compareIdentifiers(leftPart, rightPart);
  }
  return leftParts.length - rightParts.length;
}

/** Native inventories may contain missing or non-SemVer versions. Only offer a provable upgrade. */
export function isPluginUpgrade(installed: unknown, target: string): boolean {
  if (typeof installed !== "string") return false;
  try {
    return comparePluginVersions(target, installed) > 0;
  } catch {
    return false;
  }
}
