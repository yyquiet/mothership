import { Elysia } from "elysia";
import { problemBody } from "../../error-contract";
import { isValidClusterApiKey } from "../security/api-auth";
import { AllocationError, type AllocationService } from "../services/allocation-service";
import { RequestError } from "../services/request-error";
import { LifecycleError } from "../services/resource-allocation";
import type { ClusterConfig } from "../types";

export function createAllocationRoutes(config: ClusterConfig, allocations: AllocationService) {
  return new Elysia({ name: "cluster-allocation", prefix: "/api/v1" })
    .onBeforeHandle(({ request, set }) => {
      if (!isValidClusterApiKey(request, config)) {
        set.status = 401;
        return problemBody("UNAUTHORIZED", "invalid cluster service credentials");
      }
    })
    .onError(({ error, set }) => {
      if (error instanceof LifecycleError || error instanceof AllocationError) {
        set.status = error instanceof LifecycleError ? error.status : 409;
        return problemBody(
          error.code,
          error.message,
          error instanceof LifecycleError ? error.params : { reason: error.reason },
        );
      }
      set.status = 400;
      return problemBody(
        "INVALID_REQUEST",
        "invalid request",
        error instanceof RequestError ? { reason: error.reason } : undefined,
      );
    })
    .post("/pools/:poolId/sandboxes/:sandboxId/allocate", ({ params, request }) =>
      allocations.allocate(params.poolId, params.sandboxId, request.headers.get("if-none-match") === "*"),
    )
    .get(
      "/sandboxes/:sandboxId/allocation",
      ({ params }) =>
        allocations.find(params.sandboxId) ??
        (() => {
          throw new LifecycleError("NOT_FOUND", 404, "allocation not found", { reason: "ALLOCATION_MISSING" });
        })(),
    )
    .delete("/sandboxes/:sandboxId/allocation", ({ params, request }) => {
      const match = request.headers.get("if-match");
      let expected: unknown;
      try {
        expected = match === null ? undefined : JSON.parse(match);
      } catch {
        throw new RequestError("invalid If-Match", "INVALID_ETAG");
      }
      if (expected !== undefined && typeof expected !== "string")
        throw new RequestError("invalid If-Match", "INVALID_ETAG");
      return allocations.release(params.sandboxId, expected);
    });
}
