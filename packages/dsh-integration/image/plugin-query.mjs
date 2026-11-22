/** Restores DSH combo requests after the OpenSandbox HTTP proxy serializes them as key/value pairs. */
export function restorePluginQuery(url) {
  if (url.pathname !== "/plugins/" || !/^\?%3f/i.test(url.search)) return;
  const pairs = [...url.searchParams];
  if (pairs.length !== 2) return;
  const [[files, value], [field, revision]] = pairs;
  if (value || field !== "rev" || !/^[0-9a-f]{12}$/.test(revision)) return;
  const names = files.slice(1).split(",");
  if (!names.every((name) => /^(?:@[\w.-]+\/)?[\w.-]+\/client\.js(?:\.map)?$/.test(name))) return;
  url.search = `??${names.join(",")}&rev=${revision}`;
}
