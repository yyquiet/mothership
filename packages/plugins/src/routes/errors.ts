import { SubmissionError } from "../services/submission-types";

/** Http errors never echo untrusted bytes, cookies, tokens, private object keys or transport details. */
export function errorResponse(error: unknown) {
  const failure = error instanceof SubmissionError ? error : new SubmissionError(503, "submission-service-unavailable");
  return Response.json(
    { code: failure.code, params: failure.params, location: failure.location, diagnostic: failure.diagnostic },
    { status: failure.status, headers: { "Cache-Control": "no-store" } },
  );
}
