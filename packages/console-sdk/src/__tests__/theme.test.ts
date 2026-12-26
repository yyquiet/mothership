import { describe, expect, test } from "bun:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { strToU8, unzipSync, zipSync } from "fflate";
import {
  ContractError,
  contractVersion,
  defineExtension,
  isSupportedManifest,
  pack,
  unpack,
  verifyThemeAssets,
  type Extension,
  type Manifest,
  type ThemeContribution,
} from "../index";
import { buildExtension } from "../pack";

const light = {
  brand: "#000000", "brand-hover": "#000000", "brand-active": "#000000",
  forest: "#000000", "forest-raised": "#000000", "forest-selected": "#000000",
  accent: "#ffffff", paper: "#ffffff", surface: "#ffffff", subtle: "#ffffff",
  ink: "#000000", muted: "#000000", placeholder: "#000000", border: "#000000", divider: "#000000",
  "on-forest": "#ffffff", "muted-on-forest": "#ffffff", "orbit-line": "#ffffff", "orbit-dot": "#ffffff",
  success: "#000000", warning: "#000000", error: "#000000", info: "#000000",
  "warning-bg": "#ffffff", "error-bg": "#ffffff", "info-bg": "#ffffff", field: "#ffffff",
  "on-brand": "#ffffff", "on-accent": "#000000", "error-hover": "#000000", "error-active": "#000000",
  "switch-track": "#000000", "switch-track-hover": "#000000", "switch-thumb": "#ffffff", link: "#000000",
};
const theme: ThemeContribution = {
  themeApiVersion: 1,
  light,
  dark: { ...light, ink: "#ffffff", muted: "#ffffff", paper: "#000000", surface: "#000000", link: "#ffffff",
    field: "#000000", placeholder: "#ffffff", subtle: "#000000", "warning-bg": "#000000", "error-bg": "#000000", "info-bg": "#000000" },
  metrics: { font: "system", fontSize: 14, headingSize: 24, controlHeight: 38, radius: 8, cardRadius: 16, selectionRadius: 12, spacing: 16 },
};
const metadata = { key: "test-theme", name: "Test Theme", version: "1.0.0", host: "^2.0.0" };
const source = (value: unknown = theme) =>
  defineExtension({ ...metadata, contributes: { theme: value as ThemeContribution } });
const zip = (files: Record<string, Uint8Array>) => zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) });

function pngChunk(type: string, data: Uint8Array) {
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  result.write(type, 4, "ascii");
  result.set(data, 8);
  let crc = -1;
  for (const byte of result.subarray(4, -4)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  result.writeUInt32BE((~crc) >>> 0, result.length - 4);
  return result;
}

function png(width = 1, height = 1, options: { filter?: number; extra?: Buffer; level?: 0 } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const pixels = Buffer.alloc(width <= 2048 ? (width + 1) * height : 2);
  pixels[0] = options.filter ?? 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header),
    pngChunk("IDAT", Buffer.concat([deflateSync(pixels, { level: options.level }), options.extra ?? Buffer.alloc(0)])),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const pngUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;
const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const webpUrl = (bytes: Buffer) => `data:image/webp;base64,${bytes.toString("base64")}`;

describe("static theme contributions", () => {
  test("only static visual fields are accepted, with no host layout or localization hooks", () => {
    for (const extra of [
      { variants: { resourceBrowser: "table" } }, { copy: { console: {} } }, { css: "body {}" },
      { assets: { agent1: pngUrl(png()) } }, { assets: { modelMark1: pngUrl(png()) } },
    ]) expect(() => pack(source({ ...theme, ...extra }))).toThrow(ContractError);
  });

  test("theme packages must target a compatible host version", () => {
    expect(contractVersion).toBe("2.2.0");
    for (const host of ["2.0.0", "2.1.0", "^3"])
      expect(() => pack(defineExtension({ ...metadata, host, contributes: { theme } }))).toThrow(ContractError);
    for (const host of ["^2.0.0", "2.2.0"])
      expect(() => pack(defineExtension({ ...metadata, host, contributes: { theme } }))).not.toThrow();
  });

  test("history checks enforce the cumulative area budget without inflating stored pixels", () => {
    const image = pngUrl(png(2048, 2048));
    const assets = { scene: image, skill: image, mcp: image, model: image };
    const manifest = unpack(pack(source())).manifest;
    const history = (assets: ThemeContribution["assets"]) => ({ ...manifest, theme: { ...theme, assets } });
    expect(isSupportedManifest(history(assets), "history")).toBe(true);
    const oversized = { ...assets, agent: webpUrl(webp) };
    expect(isSupportedManifest(history(oversized), "history")).toBe(false);
    expect(() => pack(source({ ...theme, assets: oversized }))).toThrow(ContractError);
    const invalid = history({ scene: pngUrl(png(1, 1, { filter: 5 })) });
    expect(isSupportedManifest(invalid, "history")).toBe(true);
    expect(isSupportedManifest(invalid)).toBe(false);
    expect(isSupportedManifest({ ...invalid, host: "^99.0.0" }, "history")).toBe(false);
  });

  test("custom icon masks share the static image allowlist and the total scene budget", async () => {
    const mask = pngUrl(png());
    const assets = { modelEmblem: mask, brandEmblem: mask, userEmblem: webpUrl(webp) };
    const decoded = unpack(pack(source({ ...theme, assets }))).manifest.theme;
    expect(decoded?.assets).toEqual(assets);
    await verifyThemeAssets(decoded);
    for (const invalid of [
      { modelMark7: mask }, { unknownEmblem: mask }, { userEmblem: "https://example.invalid/asset.png" },
      { userEmblem: "data:image/svg+xml;base64,PHN2Zy8+" },
    ]) expect(() => pack(source({ ...theme, assets: invalid }))).toThrow(ContractError);
    const large = pngUrl(png(512, 512, { level: 0 }));
    expect(() => pack(source({ ...theme, assets: {
      scene: large, model: large, userEmblem: large, modelEmblem: large,
    } }))).toThrow(ContractError);
  });

  test("round-trip deterministically in format 2 with only the existing JSON files", () => {
    const contribution = { ...theme, assets: { scene: pngUrl(png()), model: webpUrl(webp), agent: webpUrl(webp), agentEmblem: pngUrl(png()) }, targets: { login: true, workbench: false } };
    const bytes = pack(source(contribution));
    expect(pack(source(contribution))).toEqual(bytes);
    expect(Object.keys(unzipSync(bytes))).toEqual(["manifest.json", "contracts.json"]);
    const { manifest, contracts, server, web } = unpack(bytes);
    expect(manifest.theme).toEqual(contribution);
    expect(manifest.format).toBe(2);
    expect(contracts).toEqual({ operations: {}, services: {} });
    expect(server).toBeUndefined();
    expect(web).toBeUndefined();
    expect(isSupportedManifest(manifest)).toBe(true);
  });

  test("keeps legacy static appearance bytes unchanged", () => {
    const appearance = { name: "Legacy Brand" };
    const legacy = defineExtension({ ...metadata, contributes: { appearance } });
    const expected = {
      name: metadata.name, config: {}, format: 2, key: metadata.key, version: metadata.version, host: metadata.host,
      entry: {}, operations: [], pages: [], slots: [], appearance, resources: [],
    };
    const bytes = zip({
      "manifest.json": strToU8(JSON.stringify(expected)),
      "contracts.json": strToU8('{"operations":{},"services":{}}'),
    });
    expect(pack(legacy)).toEqual(bytes);
    expect(unpack(bytes).manifest.theme).toBeUndefined();
  });

  test("rejects mixed source declarations, even when the extra capabilities are empty or false", () => {
    for (const extra of [
      { config: {} }, { capabilities: {} }, { services: {} }, { features: {} }, { locales: {} },
      { entry: { web: "web.ts" } }, { entry: { server: "server.ts" } }, { theme },
    ]) expect(() => pack({ ...source(), ...extra })).toThrow(ContractError);

    for (const mixed of [
      { operations: [] }, { pages: [] }, { slots: [] }, { groups: [] }, { resources: [] }, { schedules: [] },
      { directory: false }, { knowledgePolicy: false }, { appearance: { name: "Mixed" } },
    ]) {
      expect(() => pack({ ...source(), contributes: { theme, ...mixed } } as Extension)).toThrow(ContractError);
    }
    expect(() => pack(source(), "")).toThrow(ContractError);
    expect(() => pack(source(), undefined, "export function register() {}")).toThrow(ContractError);
  });

  test("rechecks unsupported and mixed manifests on unpack and compatibility checks", () => {
    const bytes = pack(source());
    const { manifest } = unpack(bytes);
    const invalid = [
      { ...manifest, services: {} }, { ...manifest, groups: [] }, { ...manifest, directory: false },
      { ...manifest, appearance: { name: "Mixed" } },
      { ...manifest, config: { enabled: { type: "boolean", title: "Enabled" } } },
      { ...manifest, theme: { ...theme, themeApiVersion: 2 } },
      { ...manifest, theme: { ...theme, variants: { iconography: "fleet" } } },
    ];
    for (const candidate of invalid) {
      expect(isSupportedManifest(candidate as Manifest)).toBe(false);
      const files = unzipSync(bytes);
      files["manifest.json"] = strToU8(JSON.stringify(candidate));
      expect(() => unpack(zip(files))).toThrow(ContractError);
    }
    const files = unzipSync(bytes);
    files["web.mjs"] = new Uint8Array();
    expect(() => unpack(zip(files))).toThrow(ContractError);
  });

  test("rejects missing, malformed or low-contrast colors, out-of-range metrics and unknown targets", () => {
    for (const invalid of [
      { ...theme, themeApiVersion: undefined },
      { ...theme, dark: { ...theme.dark, link: undefined } },
      { ...theme, light: { ...light, extra: "#000000" } },
      { ...theme, light: { ...light, link: "#000000\n" } },
      { ...theme, light: { ...light, brand: "red" } },
      { ...theme, light: { ...light, "on-forest": light.forest } },
      { ...theme, light: { ...light, "on-accent": light.accent } },
      { ...theme, light: { ...light, link: light.surface } },
      { ...theme, light: { ...light, field: light.ink } },
      { ...theme, dark: { ...theme.dark, placeholder: theme.dark.field } },
      { ...theme, light: { ...light, "error-bg": light.ink } },
      { ...theme, dark: { ...theme.dark, "error-hover": theme.dark["on-brand"] } },
      { ...theme, light: { ...light, paper: "#222222" } },
      { ...theme, light: { ...light, surface: "#222222" } },
      { ...theme, dark: { ...theme.dark, "on-brand": "#222222" } },
      { ...theme, metrics: { ...theme.metrics, font: "custom" } },
      { ...theme, metrics: { ...theme.metrics, spacing: Infinity } },
      { ...theme, targets: { login: "true" } },
      { ...theme, targets: { sidebar: true } },
      ...Object.entries({ fontSize: 11, headingSize: 41, controlHeight: 29, radius: -1, cardRadius: 25, selectionRadius: 25, spacing: 33 })
        .map(([key, value]) => ({ ...theme, metrics: { ...theme.metrics, [key]: value } })),
    ]) expect(() => pack(source(invalid))).toThrow(ContractError);
  });

  test("rejects invalid data URLs, image structures, oversized dimensions, and cumulative decoded bytes", () => {
    const corruptPng = Buffer.from(png());
    corruptPng[29] = corruptPng[29]! ^ 1;
    const oversizedWebp = Buffer.from(webp);
    oversizedWebp.writeUInt16LE(2049, 26);
    const extraWebp = Buffer.concat([webp, Buffer.from("EXIF\u0000\u0000\u0000\u0000")]);
    extraWebp.writeUInt32LE(extraWebp.length - 8, 4);
    for (const scene of [
      "https://example.invalid/scene.png", "data:image/svg+xml;base64,PHN2Zy8+",
      "data:image/png;base64,YQ==", "data:image/webp;base64,AAAA",
      pngUrl(png()).replace("base64,", "base64, "), webpUrl(png()), pngUrl(corruptPng),
      pngUrl(png(2049)), pngUrl(png(1, 1, { filter: 5 })),
      pngUrl(png(1, 1, { extra: Buffer.from("junk") })),
      pngUrl(Buffer.concat([png(), Buffer.from("junk")])), webpUrl(oversizedWebp),
      webpUrl(webp.subarray(0, -1)), webpUrl(extraWebp),
    ]) expect(() => pack(source({ ...theme, assets: { scene } }))).toThrow(ContractError);

    expect(() => pack(source({ ...theme, assets: { other: pngUrl(png()) } }))).toThrow(ContractError);
    const image = pngUrl(png(512, 512, { level: 0 }));
    expect(() => pack(source({ ...theme, assets: { scene: image, model: image, agent: image } }))).not.toThrow();
    expect(() => pack(source({ ...theme, assets: { scene: image, model: image, agent: image, skill: image } }))).toThrow(ContractError);
  });

  test("bounded decoding rejects corrupt frame data and accepts a color-tagged PNG", async () => {
    const invalid = { ...theme, assets: { scene: webpUrl(Buffer.from(webp).fill(255, 30)) } };
    await expect(verifyThemeAssets(unpack(pack(source(invalid))).manifest.theme)).rejects.toThrow(ContractError);
    const image = png();
    const tagged = Buffer.concat([image.subarray(0, 33), pngChunk("sRGB", Buffer.from([0])), image.subarray(33)]);
    const valid = { ...theme, assets: { scene: pngUrl(tagged) } };
    await verifyThemeAssets(unpack(pack(source(valid))).manifest.theme);
  });

  test("the two-file theme example packs outside the workspace without host dependencies", async () => {
    const example = new URL("../../../../examples/console-extensions/minimal-theme/", import.meta.url);
    const directory = await mkdtemp(join(tmpdir(), "minimal-theme-"));
    try {
      for (const name of ["extension.ts", "theme.ts"])
        await copyFile(new URL(name, example), join(directory, name));
      const { manifest } = unpack(await buildExtension(directory));
      expect(manifest.key).toBe("minimal-theme");
      expect(manifest.theme?.themeApiVersion).toBe(1);
      expect(manifest.entry).toEqual({});
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("the SDK builder packs static sources and rejects mixing before touching entry files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "console-sdk-theme-"));
    try {
      await Bun.write(join(directory, "extension.ts"), `export default ${JSON.stringify(source())};`);
      expect(unpack(await buildExtension(directory)).manifest.theme).toEqual(theme);
      const mixed = join(directory, "mixed");
      await Bun.write(join(mixed, "extension.ts"),
        `export default ${JSON.stringify({ ...source(), entry: { server: "missing.ts" } })};`);
      await expect(buildExtension(mixed)).rejects.toThrow("Theme contributions must be static and standalone.");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
