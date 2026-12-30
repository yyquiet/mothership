/** Portable projection of the validated native Web catalog. */
declare const catalog: {
  dshVersion: string;
  hostPeers: Record<string, string>;
  hostEntries: { uses: string[]; names: string[] }[];
  platformPackages: string[];
  nodeBuiltins: string[];
  clientBootstrap: string[];
  clientGraph: string[];
  clientSeeds: string[];
  profileRows: { id: string; name: string; enabled: boolean; group?: boolean; parent?: string }[];
};
export default catalog;
