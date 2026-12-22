/** Appends the account and device while letting native DSH continue to own the changing base title. */
export function decorateDocumentTitle(document = globalThis.document) {
  let base = document.title;
  let written = base;
  let suffix = "";
  let brand;
  // HTMLDocument.title collapses ASCII whitespace. Normalize writes to keep our observer idempotent.
  const clean = value => value?.replace(/[\t\n\f\r ]+/g, " ").trim();
  const sync = () => {
    if (document.title !== written) base = document.title;
    const native = base.replace(/(?:^|\s+[—–-]\s+)DeepSeek Harness$/i, "");
    written = (brand ? (native ? native + " — " : "") + brand : base) + suffix;
    // DSH updates the title from React effects; observing rather than replacing those effects preserves session titles.
    if (document.title !== written) document.title = written;
  };
  const observer = new MutationObserver(sync);
  observer.observe(document.head, { subtree: true, childList: true, characterData: true });
  return {
    setBrand(title) {
      brand = clean(title);
      sync();
    },
    setName(name, workbenchName) {
      const accountName = clean(name), deviceName = clean(workbenchName);
      suffix = accountName ? `(${accountName}${deviceName ? "@" + deviceName : ""})` : "";
      sync();
    },
    dispose() {
      observer.disconnect();
      if (document.title === written) document.title = base;
    },
  };
}
