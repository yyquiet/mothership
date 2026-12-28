import { expect, test } from "bun:test";
import { currentLanguage, selectLanguage } from "@mothership/ui/i18n";
import type { LocalWorkbench, PairingIssuance } from "@mothership/workbenches/contracts";
import { managerFile, managerFilename } from "../local-workbench-manager";

const platform = "http://console.example:5173";
const item: LocalWorkbench = {
  id: "1d45cc50-4252-4f84-8b89-bdf9c7411ddb", name: "研发 & `echo` %PATH% 🚀", targetOS: "macos",
  source: "local", bindingGeneration: 1, connectionState: "offline", lastSeenAt: null, dshState: "unknown",
  pairing: null, allowedActions: ["rebind", "resume"], canDownloadManager: true,
};
const issuance: PairingIssuance = {
  workbench: item, code: "A".repeat(43),
  pairing: { id: "83f2be24-a0fb-4d9d-922a-242fa892fa11", purpose: "rebind", targetOS: "windows",
    expectedGeneration: 1, status: "issued", expiresAt: new Date(Date.now() + 60000).toISOString() },
};
const token = "@WORKBENCH_PAYLOAD@";
const signal = new AbortController().signal;

test("uses only the fixed target template and encodes a cross-system pairing locally as UTF-8 base64url", async () => {
  const file = await managerFile(async (url, init) => {
    expect(url).toBe("/downloads/local-workbench/v1/manage.cmd");
    expect(init).toMatchObject({ redirect: "error", mode: "same-origin" });
    return new Response("\uFEFF@echo off\r\nset payload=" + token + "\r\n");
  }, signal, platform, item, issuance);
  const payload = { platform, workbench: item.id, name: item.name, os: "windows", pairing: issuance.pairing.id,
    code: issuance.code, expectedGeneration: 1, expiresAt: issuance.pairing.expiresAt };
  expect(file.name).toBe(item.name + ".cmd");
  expect(await file.bytes()).toEqual(new TextEncoder().encode("@echo off\r\nset payload=" +
    Buffer.from(JSON.stringify(payload)).toString("base64url") + "\r\n"));
});

test("management, resume and upgrade never export pending pairing metadata", async () => {
  for (const os of ["macos", "linux"] as const) {
    const file = await managerFile(async url => {
      expect(url).toBe("/downloads/local-workbench/v1/manage.sh");
      return new Response("#!/bin/sh\npayload=" + token + "\n");
    }, signal, platform, { ...item, targetOS: os, pairing: issuance.pairing });
    expect(file.name).toBe(item.name + (os === "macos" ? ".command" : ".sh"));
    const data = (await file.text()).match(/^#!\/bin\/sh\npayload=([\w-]+)\n$/)![1];
    expect(JSON.parse(Buffer.from(data, "base64url").toString())).toEqual({ platform, workbench: item.id, name: item.name, os });
  }
});

test("filenames avoid traversal, hidden paths, bidirectional overrides and reserved device names", () => {
  for (const name of ["CON", "nul.txt", "COM1", "lpt².log", " .. "]) {
    expect(managerFilename({ ...item, name }, "windows")).toBe("workbench-1d45cc50.cmd");
  }
  expect(managerFilename({ ...item, name: "../a:*\\\n\u202e<>路径?. " }, "linux")).toMatch(/^[^.:*\\/\n\u202e<>?]+\.sh$/);
});

test("refuses malformed templates and stale or replayed pairing results", async () => {
  for (const template of ["", token + token, new Uint8Array([255, ...new TextEncoder().encode(token)])]) {
    await expect(managerFile(async () => new Response(template), signal, platform, item)).rejects.toThrow();
  }
  for (const invalid of [{ ...issuance, code: null }, { ...issuance, pairing: { ...issuance.pairing, expiresAt: new Date(0).toISOString() } }]) {
    await expect(managerFile(async () => new Response(token), signal, platform, item, invalid)).rejects.toThrow();
  }
});

test("a missing capability or an unbound workspace cannot initiate a management download", async () => {
  let calls = 0;
  const raw = async () => { calls++; return new Response(token); };
  await expect(managerFile(raw, signal, platform, { ...item, canDownloadManager: undefined })).rejects.toThrow();
  await expect(managerFile(raw, signal, platform, { ...item, bindingGeneration: 0 })).rejects.toThrow();
  const unavailable = { ...issuance, workbench: { ...item, canDownloadManager: undefined } };
  await expect(managerFile(raw, signal, platform, item, unavailable)).rejects.toThrow();
  expect(calls).toBe(0);
});

test("cancelling a pending download discards the late template", async () => {
  const controller = new AbortController();
  await expect(managerFile(async () => {
    controller.abort();
    return new Response(token);
  }, controller.signal, platform, item)).rejects.toThrow();
});

test("the menu keeps the console language selected when the download began", async () => {
  const original = currentLanguage();
  try {
    for (const language of ["zh-CN", "en-US"]) {
      selectLanguage(language);
      const file = await managerFile(async () => {
        selectLanguage(language === "zh-CN" ? "en-US" : "zh-CN");
        return new Response("lang=@WORKBENCH_LANGUAGE@\npayload=" + token);
      }, signal, platform, item);
      expect((await file.text()).split("\n")[0]).toBe("lang=" + language);
    }
  } finally { selectLanguage(original); }
});
