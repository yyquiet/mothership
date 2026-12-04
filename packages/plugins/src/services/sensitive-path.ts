const credentialNames = new Set([
  ".git-credentials",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "_netrc",
  ".aws",
  ".ssh",
  ".gnupg",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_rsa",
  "credentials.json",
]);
const credentialConfig =
  /(?:^|\/)(?:\.config\/(?:git\/credentials|gh\/hosts\.yml)|\.docker\/config\.json|\.kube\/config)(?:\/|$)/;
const exampleEnv = new Set([".env.example", ".env.sample", ".env.template"]);

/** Classifies known credential paths relative to a package root. The caller separately validates path syntax and links. */
export function isSensitivePluginPath(relativePath: string): boolean {
  const path = relativePath.toLowerCase();
  return (
    credentialConfig.test(path) ||
    path
      .split("/")
      .some(
        (part) =>
          credentialNames.has(part) ||
          (/^\.env(?:$|\.)/.test(part) && !exampleEnv.has(part)) ||
          /\.(?:key|p12|pfx|pem)$/.test(part),
      )
  );
}
