import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ClusterClient } from "../api/client";
import { SandboxEditor } from "../sandbox-editor";

test("the sandbox form initializes on HTTP without crypto.randomUUID", () => {
  const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
  const client = new ClusterClient(
    () => "key",
    () => {},
  );
  try {
    Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
    expect(() =>
      renderToStaticMarkup(<SandboxEditor pools={[]} client={client} close={() => {}} saved={() => {}} />),
    ).not.toThrow();
  } finally {
    if (original) Object.defineProperty(crypto, "randomUUID", original);
    else Reflect.deleteProperty(crypto, "randomUUID");
  }
});
