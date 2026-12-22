import { createElement as h, useState } from "react";
import valid from "semver/functions/valid";
import { defaultBrand, parseBrand } from "@mothership/ui/brand";
import { msg } from "../locale.mjs";
import { Button, Empty } from "../plugins/view.mjs";
import { ResourceIcon } from "../resources/view.mjs";
import { formatPluginSize } from "../plugins/format.mjs";
import { ArchiveArt } from "./illustration.mjs";

export const icon = (name, size = 16) => h(ResourceIcon, { name, size });
export const digest = (value) =>
  h("details", { className: "me-hash" }, h("summary", null, "SHA-256"), h("code", null, value));

const unavailableReasons = {
  outsideProfile: "exportBlockOutsideProfile",
  readOnly: "exportBlockReadOnly",
  invalidName: "exportBlockInvalidName",
  invalidVersion: "exportBlockInvalidVersion",
  missingSource: "exportBlockMissingSource",
  loadFailed: "exportBlockLoadFailed",
  managedMismatch: "exportBlockManagedMismatch",
  transition: "exportBlockTransition",
  denied: "exportBlockDenied",
  verificationFailed: "exportBlockVerificationFailed",
};
const sourceLabel = (source) =>
  source === "local"
    ? msg("exportLocal")
    : source === "enterprise"
      ? msg("exportEnterprise")
      : source === "npm"
        ? "npm"
        : source === "git"
          ? "Git"
          : msg("statusUnknown");

function Summary({ input, count, snapshot, action, hint, back }) {
  const brand = snapshot?.brand ?? parseBrand(globalThis.__MOTHERSHIP_APPEARANCE__?.brand) ?? defaultBrand;
  const pair = (key, value) => h("div", null, h("dt", null, msg(key)), h("dd", null, value));
  const unit = msg(count === 1 ? "exportUnitOne" : "exportUnit");
  return h(
    "aside",
    { className: "me-side" },
    h(
      "div",
      { className: "mp-selection-summary" },
      h(
        "div",
        { className: "me-card" },
        h(
          "div",
          { className: "me-hero" },
          h("div", null, msg("exportSummary")),
          h(
            "div",
            { className: "me-count", "aria-live": "polite" },
            h("span", { className: "mp-selection-count" }, count),
            h("small", null, unit),
          ),
          h(ArchiveArt),
        ),
        h("strong", { className: "me-product" }, input.name.trim() || msg("exportUntitled")),
        h("small", null, input.version || "—"),
        h(
          "dl",
          { className: "me-details" },
          pair("exportBrand", brand.name),
          pair("exportTarget", "Linux"),
          pair("exportDeploy", "Docker Compose / Node.js"),
          pair("exportFormat", ".tar.gz"),
          snapshot && pair("exportSize", formatPluginSize(snapshot.estimatedSize)),
        ),
        h("div", { className: "me-tip" }, icon("info"), msg("exportTip")),
      ),
      h(
        "div",
        { className: "me-footer" },
        back || h("span", { className: "me-mobile-count" }, h("strong", null, count), " ", unit),
        action,
        hint && h("small", { className: "me-hint", role: "status" }, hint),
      ),
    ),
    h("small", { className: "me-retention" }, icon("clock"), msg("exportRetention")),
  );
}

function PluginOption({ row, checked, disabled, onChange }) {
  const status = msg(row.unavailable ? "exportBlocked" : row.enabled ? "enabled" : "disabled");
  return h(
    "label",
    { className: "mp-component-option" + (row.unavailable ? " me-blocked" : checked ? " is-selected" : "") },
    h("input", { type: "checkbox", checked, disabled: disabled || row.unavailable, onChange }),
    h(
      "span",
      { className: "me-info" },
      h("strong", null, row.name),
      h(
        "small",
        null,
        sourceLabel(row.source),
        row.version && " · " + row.version,
        h("span", { className: "me-mini" }, " · ", status),
      ),
      row.unavailable &&
        h(
          "small",
          { className: "me-reason" },
          msg(Object.hasOwn(unavailableReasons, row.reason) ? unavailableReasons[row.reason] : "exportUnavailable"),
        ),
    ),
    h("span", { className: "me-state" + (row.enabled ? " me-on" : "") }, row.unavailable && icon("shield", 14), status),
  );
}

export function Configure({
  form,
  setForm,
  projects,
  selected,
  setSelected,
  query,
  setQuery,
  limit,
  busy,
  checking,
  preview,
  refresh,
}) {
  const invalid = !/^\d/.test(form.version) || !valid(form.version) || form.version !== form.version.trim();
  const field = (key, label, maxLength, placeholder, hint) =>
    h(
      "label",
      { className: "mp-field" },
      h("span", { className: key !== "description" ? "mp-required" : undefined }, msg(label)),
      h(key === "description" ? "textarea" : "input", {
        value: form[key],
        disabled: busy,
        maxLength,
        required: key !== "description",
        rows: key === "description" ? 2 : undefined,
        "aria-invalid": key === "version" ? invalid : undefined,
        placeholder: key === "version" ? "1.0.0" : msg(placeholder),
        onChange: (event) => setForm({ ...form, [key]: event.target.value }),
      }),
      hint && h("small", null, msg(hint)),
    );
  const needle = query.trim().toLowerCase();
  const visible = projects?.filter((row) => row.name.toLowerCase().includes(needle)) ?? [];
  const available = visible.filter((row) => !row.unavailable).map((row) => row.name);
  const all = available.length > 0 && available.every((name) => selected.includes(name));
  const toggle = (names) => {
    const next = new Set(selected);
    const remove = names.every((name) => next.has(name));
    for (const name of names) {
      if (remove) next.delete(name);
      else next.add(name);
    }
    setSelected([...next]);
  };
  const problem = !form.name.trim()
    ? msg("exportNeedName")
    : invalid
      ? msg("exportVersionInvalid")
      : !selected.length
        ? msg("exportNeedSelection")
        : selected.length > limit
          ? msg("exportBundleLimit", { limit })
          : null;
  return h(
    "div",
    { className: "me-columns" },
    h(
      "div",
      { className: "me-main" },
      h(
        "div",
        { className: "me-fields" },
        field("name", "exportName", 120, "exportNameExample", "exportNameHint"),
        field("version", "exportVersion", 256, null, invalid ? "exportVersionInvalid" : "exportVersionHint"),
      ),
      field("description", "exportDescription", 2000, "exportDescriptionHint"),
      h(
        "div",
        { className: "me-line" },
        h("h3", null, msg("exportBundles")),
        h(
          Button,
          { link: true, className: "me-refresh", disabled: busy, onClick: refresh },
          icon("refresh"),
          msg("exportRefresh"),
        ),
      ),
      h(
        "div",
        { className: "me-filters" },
        h(
          "div",
          { className: "me-search" },
          icon("search", 18),
          h("input", {
            type: "search",
            "aria-label": msg("exportSearch"),
            placeholder: msg("exportSearch"),
            value: query,
            onChange: (e) => setQuery(e.target.value),
          }),
        ),
        h(
          Button,
          { link: true, className: "me-all", disabled: busy || !available.length, onClick: () => toggle(available) },
          msg(all ? "exportClearAll" : "exportSelectAll"),
        ),
      ),
      visible.length
        ? visible.map((row) =>
            h(PluginOption, {
              key: row.name,
              row,
              checked: selected.includes(row.name),
              disabled: busy,
              onChange: () => toggle([row.name]),
            }),
          )
        : h(
            Empty,
            { title: msg(!projects ? "loading" : projects.length ? "exportNoMatches" : "exportNoBundles") },
            !!projects?.length && h(Button, { link: true, onClick: () => setQuery("") }, msg("exportClearSearch")),
          ),
    ),
    h(Summary, {
      input: form,
      count: selected.length,
      hint: problem ?? msg("exportMax", { limit }),
      action: h(
        Button,
        { primary: true, onClick: preview, disabled: busy || !!problem },
        msg(checking ? "checking" : "exportPreview"),
        icon("arrow", 18),
      ),
    }),
  );
}

export function Review({ snapshot, busy, back, generate }) {
  const { input, notes, fallback } = snapshot;
  const [confirmed, setConfirmed] = useState(false);
  const enterprise = input.plugins.some((p) => p.source === "enterprise");
  return h(
    "div",
    { className: "me-columns" },
    h(
      "div",
      { className: "me-main" },
      h(
        "div",
        { className: "me-banner" },
        icon("check", 19),
        h("div", null, h("strong", null, msg("exportPassed")), h("div", null, msg("exportOrder"))),
      ),
      input.description && h("p", { className: "me-description" }, input.description),
      h("h3", null, msg("exportManifest")),
      h(
        "ol",
        { className: "me-list" },
        input.plugins.map((p, i) =>
          h(
            "li",
            { key: p.name },
            h(
              "div",
              { className: "me-line" },
              h("span", { className: "me-number", "aria-hidden": true }, i + 1),
              h(
                "div",
                { className: "me-info" },
                h("strong", null, p.name),
                h("small", null, p.version, " · ", sourceLabel(p.source), !notes[i].enabled && " · " + msg("disabled")),
              ),
              h("small", null, formatPluginSize(p.size)),
            ),
            digest(p.sha256),
            !!notes[i].dependencies?.length &&
              h(
                "p",
                null,
                msg("exportDependencies"),
                " ",
                notes[i].dependencies.map((d) => d.kind + "@" + d.versionId).join(", "),
              ),
          ),
        ),
      ),
      h(
        "div",
        { className: "me-notes" },
        h("strong", null, icon("package"), msg("exportRuntime")),
        h("p", null, "DSH ", input.dshVersion, " · Node.js ", input.nodeVersion, " · pnpm ", input.pnpmVersion),
        h("p", null, h("strong", null, msg("exportDefaults")), h("br"), msg("exportBoundary")),
        fallback && h("p", { role: "alert" }, msg("exportFallback")),
        enterprise &&
          h(
            "label",
            { className: "mp-check-row" },
            h("input", {
              type: "checkbox",
              checked: confirmed,
              onChange: (e) => setConfirmed(e.target.checked),
              disabled: busy,
            }),
            msg("exportRights"),
          ),
      ),
      snapshot.uncertain && h("p", { role: "status" }, msg("exportUncertain")),
    ),
    h(Summary, {
      input,
      count: input.plugins.length,
      snapshot,
      back: h(Button, { link: true, disabled: busy, onClick: back }, icon("back"), msg("exportEdit")),
      action: h(
        Button,
        {
          disabled: busy || (enterprise && !confirmed),
          primary: true,
          onClick: () => generate(enterprise && confirmed),
        },
        icon("package", 18),
        msg(busy ? "exportBuilding" : snapshot.retry ? "retry" : "exportGenerate"),
      ),
    }),
  );
}
