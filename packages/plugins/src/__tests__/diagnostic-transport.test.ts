import { expect, test } from "bun:test";
import { errorResponse } from "../routes/errors";
import { SubmissionError } from "../services/submission-types";

test("the submission HTTP rejection preserves the safe inspection diagnosis and remains a non-cacheable 422", async () => {
  const diagnostic={rule:"client-native-import" as const,file:"dist/client.js",line:168,column:30};
  const response=errorResponse(new SubmissionError(422,"open-dependency","dist/client.js",diagnostic));
  expect(response.status).toBe(422);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({code:"open-dependency",location:"dist/client.js",diagnostic});
});

test("private inspection details and arbitrary server failures do not enter HTTP diagnostics", async () => {
  const untrusted={rule:"missing-file" as const,file:"/data/home/.aws/credentials",line:1,reference:"https://example.invalid/?token=private",stack:"private"};
  const response=errorResponse(new SubmissionError(422,"missing-entry","/data/home/.aws/credentials",untrusted));
  const body=await response.json();
  expect(body).toEqual({code:"missing-entry",diagnostic:{rule:"missing-file"}});
  const unavailable=errorResponse(new Error("private-transport"));
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({code:"submission-service-unavailable"});
});
