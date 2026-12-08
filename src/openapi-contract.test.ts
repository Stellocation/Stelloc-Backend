import test from "node:test";
import { verifyOpenApi } from "./verify-openapi.js";

test("OpenAPI v1 matches all registered routes, security and schema references", async () => {
  await verifyOpenApi();
});
