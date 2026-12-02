/** WeKnora integration local API routes. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { withErrorEnvelope } from "../../../../services/error-envelope.js";
import type { WeKnoraIntegrationService } from "../../../../services/weknora-integration-service.js";

/** Contract for register WeKnora routes options. */
export interface RegisterWeKnoraRoutesOptions {
  integration: Pick<WeKnoraIntegrationService, "status" | "link">;
  authenticateRuntimeToken: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
}

/** Registers the WeKnora status and relink routes behind the runtime token. */
export function registerWeKnoraRoutes(
  app: FastifyInstance,
  options: RegisterWeKnoraRoutesOptions
): void {
  app.get(
    "/api/weknora/status",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      return reply.send(options.integration.status());
    })
  );

  app.post(
    "/api/weknora/relink",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      // link() never throws; a failed exchange is reported through the status payload.
      return reply.send(await options.integration.link());
    })
  );
}
