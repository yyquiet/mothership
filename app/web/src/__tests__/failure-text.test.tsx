import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "@mothership/api/client";
import { FailureText } from "@mothership/ui";

test("an internal failure exposes only the generic code and transport trace even with a custom summary", () => {
  const error = new ApiError(500, "private message", "PRIVATE_DEBUG", "attempt-1", { diagnostic: "private detail" });
  const html = renderToStaticMarkup(<FailureText failure={error} summary="private override"/>);
  expect(html).toContain("INTERNAL_ERROR");
  expect(html).toContain("attempt-1");
  expect(html.toLowerCase()).not.toContain("private");
});

test("denials hide the original, public diagnostics are escaped and legacy text needs no artificial trace", () => {
  for (const status of [401, 403]) {
    const error = new ApiError(status, "private object", status === 401 ? "UNAUTHENTICATED" : "PERMISSION_DENIED", "attempt-2");
    const html = renderToStaticMarkup(<FailureText failure={error}/>);
    expect(html).not.toContain("private");
    expect(html).toContain("attempt-2");
    const future = new ApiError(status, "private object", "FUTURE_DENIAL", "attempt-3");
    expect(renderToStaticMarkup(<FailureText failure={future}/>)).not.toContain("private");
  }
  const html = renderToStaticMarkup(<FailureText failure={{ code: "SKILL_BATCH_LIMIT", message: "<script>", details: { params: { limit: 7 } } }}/>);
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("<details");
  expect(renderToStaticMarkup(<FailureText failure={{ message: "legacy" }}/>)).toBe("legacy");
});
