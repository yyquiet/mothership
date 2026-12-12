import { expect, test } from "bun:test";
import { ApiProtocolError, readApiData } from "@mothership/api/client";
import { apiData, apiError } from "../../../packages/dsh-integration/image/api.mjs";
import { platformClient } from "../../../packages/local-workbench-launcher/src/transport/platform.mjs";

const requestId = crypto.randomUUID();
const data = { ticket: "test-ticket" };
const error = { code: "GENERATION_CHANGED", message: "Binding changed" };
const device = response => platformClient("https://platform.example", async () => response)("/control-tickets", {});

test("standalone clients and console accept the same traced result and recovery code", async () => {
  const headers = { "X-Request-Id": requestId };
  const success = () => Response.json({ data, requestId }, { status: 201, headers });
  expect(await readApiData(success())).toEqual(data);
  expect(apiData({ data, requestId }, success())).toEqual(data);
  expect(await device(success())).toEqual(data);
  const failure = () => Response.json({ error, requestId }, { status: 409, headers });
  await expect(readApiData(failure())).rejects.toMatchObject({ status: 409, code: error.code });
  expect(apiError({ error, requestId }, failure())).toEqual(error);
  await expect(device(failure())).rejects.toMatchObject({ status: 409, code: error.code });
});

test("untracked, ambiguous and non-JSON responses cannot override standalone client state", async () => {
  for (const [fields, headers] of [
    [{ requestId }, { "X-Request-Id": crypto.randomUUID() }],
    [{ requestId }, { "Content-Type": "text/plain" }],
    [{ requestId, data, error }, {}],
    [{ requestId, pagination: {} }, {}],
    [{}, {}],
  ]) {
    const success = { ...fields, data };
    const response = () => Response.json(success, { headers });
    await expect(readApiData(response())).rejects.toBeInstanceOf(ApiProtocolError);
    expect(() => apiData(success, response())).toThrow();
    await expect(device(response())).rejects.toThrow();
    const body = { ...fields, error };
    const failure = () => Response.json(body, { status: 409, headers });
    await expect(readApiData(failure())).rejects.toBeInstanceOf(ApiProtocolError);
    expect(apiError(body, failure())).toBeNull();
    await expect(device(failure())).rejects.toMatchObject({ status: 409, code: undefined });
  }
});
