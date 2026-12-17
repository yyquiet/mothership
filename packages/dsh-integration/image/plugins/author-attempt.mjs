import { msg } from "../locale.mjs";
import { newRequestId } from "@mothership/api/client";

/** One frozen user confirmation. A lost response retains its original key, token and claimed object until resolved. */
export function createSubmissionAttempt({ api, remote, preview, fields }) {
  const composition = preview.compositionInput ? structuredClone(preview.compositionInput) : undefined;
  const body = {
    idempotencyKey: newRequestId(),
    packageName: preview.packageName,
    packageVersion: preview.packageVersion,
    sha256: preview.sha256,
    size: preview.size,
    ...structuredClone(fields),
  };
  let stage = "createUploadIntent";
  let id,
    token,
    issued = false;
  const receipt = (row) => {
    token = undefined;
    return { submissionId: row.submissionId };
  };
  async function issue(signal) {
    issued = true;
    let info;
    try {
      info = await api.intent(body, signal);
    } catch (error) {
      // Explicit client errors did not create a new intent. Uncertain network/server failures must replay the same key.
      if ([400, 401, 403, 404, 409, 410, 413, 415, 422].includes(error?.status)) issued = false;
      throw error;
    }
    id = info.id;
    token = info.token;
    return info;
  }
  async function run(signal, progress = () => {}) {
    signal?.throwIfAborted();
    const step = (label) => {
      stage = label;
      progress(msg(label), label);
    };
    if (!id) {
      step("createUploadIntent");
      await issue(signal);
    }
    step("checkUploadIntent");
    let state = await api.uploadStatus(id, signal);
    if (state.status === "ready") return receipt(state);
    if (state.status === "expired") throw { status: 410 };
    if (state.status !== "uploading") throw { status: 422, code: "upload-closed" };
    if (!token) {
      // First 201 was lost. A claimed intent can only be polled; a fresh credential requires confirmed abandonment.
      if (state.claimed) throw { status: 409 };
      step("closePreviousUploadIntent");
      await api.abandon(id, signal);
      id = undefined;
      body.idempotencyKey = newRequestId();
      step("createUploadIntent");
      state = await issue(signal);
      if (!token || state.status !== "uploading") throw { status: 409 };
    }
    signal?.throwIfAborted();
    step(state.claimed ? "checkingPreviousUploadReceipt" : "uploadAndVerifyThePackageDigest");
    const result = await remote(
      state.claimed ? "reconcile" : "upload",
      {
        ...(composition ? { composition } : { projectId: preview.projectId }),
        expected: { sha256: preview.sha256, size: preview.size },
        auth: { id, token },
      },
      signal,
    );
    if (result.changed) {
      await api.abandon(id, signal);
      token = undefined;
      return result;
    }
    step("finalizeSubmissionForReview");
    const verified = await api.uploadStatus(id, signal);
    if (verified.status !== "ready" || verified.submissionId !== result.submissionId) throw { status: 503 };
    token = undefined;
    return receipt(verified);
  }
  async function cancel() {
    if (!issued) return;
    const signal = AbortSignal.timeout(5000);
    if (!id) await issue(signal);
    const state = await api.uploadStatus(id, signal);
    if (state.status === "ready") return receipt(state);
    if (state.status === "uploading") {
      if (state.claimed) {
        // Crossing claim is irreversible. Reconcile the existing write before releasing its only credential.
        if (!token) throw { status: 409 };
        return run(signal);
      }
      await api.abandon(id, signal);
    }
    token = undefined;
    return { closed: true };
  }
  return {
    run,
    cancel,
    get operationId() {
      return body.idempotencyKey;
    },
    get stage() {
      return msg(stage);
    },
  };
}

/** Settle an unmounted form's upload before another mount can reuse it. An uncertain result retains its recovery credential. */
export function settleHiddenAuthorAttempt(memory, attempt) {
  if (memory.settling) return memory.settling;
  const settling = attempt
    .cancel()
    .then(
      (receipt) => {
        if (memory.attempt !== attempt) return;
        if (receipt?.submissionId) {
          for (const key of Object.keys(memory)) delete memory[key];
        } else delete memory.attempt;
        return receipt;
      },
      error => {
        if (memory.attempt !== attempt || ![401, 403].includes(error?.status)) return;
        // Discard the closure holding the token immediately. Only the owning draft can deliver the denial on remount.
        for (const key of Object.keys(memory)) delete memory[key];
        const { status, denial, code, wireCode, requestId } = error;
        memory.denied = { status, denial, code, wireCode, requestId };
      },
    )
    .finally(() => {
      if (memory.settling === settling) delete memory.settling;
    });
  if (memory.attempt === attempt) memory.settling = settling;
  return settling;
}
