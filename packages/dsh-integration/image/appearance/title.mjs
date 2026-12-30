// DSH's published layout inlines this value at build time.
const nativeProduct = "DeepSeek Harness";

// Match HTMLDocument.title's whitespace folding, including user-supplied session names.
const clean = value => value.replace(/[\t\n\f\r ]+/g, " ").trim();

/** Only update DSH's current title or our own last write. Other plugins may own the tab. */
export function decorateDocumentTitle(document = globalThis.document) {
  let prefix, product, written;
  const sync = () => {
    if (prefix === undefined || !product) return;
    const current = document.title;
    const native = clean(prefix + nativeProduct);
    if (current !== native && current !== written) {
      written = undefined;
      return;
    }
    written = clean(prefix + product);
    if (current !== written) document.title = written;
  };
  return {
    setSession(title) {
      prefix = title === undefined ? "" : title + " — ";
      sync();
    },
    setPresentation(brand, name, device) {
      const account = clean(name ?? ""), workbench = clean(device ?? "");
      const suffix = account ? `(${account}${workbench ? "@" + workbench : ""})` : "";
      const next = clean(brand) + suffix;
      if (next === product) return;
      product = next;
      sync();
    },
    dispose() {
      if (document.title === written) document.title = clean(prefix + nativeProduct);
      written = undefined;
      product = undefined;
    },
  };
}
