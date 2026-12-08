import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AccessControl } from "./access-control.js";
import { AccessControlError } from "./access-control.js";
import { ComplianceError, type ComplianceService } from "./compliance.js";

const acceptanceSchema = z
  .object({
    termsAccepted: z.literal(true),
    privacyAccepted: z.literal(true),
    nonCustodialAccepted: z.literal(true),
  })
  .strict();

export function registerComplianceRoutes(
  app: FastifyInstance,
  access: AccessControl,
  service: ComplianceService,
): void {
  app.post("/v1/compliance/accept", async (request, reply) => {
    const body = acceptanceSchema.safeParse(request.body);
    if (!body.success)
      return reply.status(400).send({
        error: {
          code: "DISCLOSURE_ACCEPTANCE_REQUIRED",
          message: "All three disclosures must be accepted",
          requestId: request.id,
        },
      });
    try {
      const principal = await access.authenticate(
        request.headers.authorization,
        request.headers["x-stelloc-organization-id"] as string | undefined,
      );
      await service.accept(principal, body.data);
      return reply.status(201).send({ accepted: true });
    } catch (error) {
      if (
        error instanceof ComplianceError ||
        error instanceof AccessControlError
      )
        return reply
          .status(error instanceof ComplianceError ? error.statusCode : 401)
          .send({
            error: {
              code: error.code,
              message: error.message,
              requestId: request.id,
            },
          });
      throw error;
    }
  });
}
