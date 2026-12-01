/** Account module. */
import {
  AccountInvitationViewSchema,
  AccountProfileViewSchema,
  AccountSessionViewSchema,
  AvatarOptionSchema,
  CuberouterAuthInputSchema,
  CuberouterAuthResultSchema,
  CuberouterEmailCodeInputSchema,
  CuberouterKeyModelsInputSchema,
  CuberouterKeyModelsViewSchema,
  CuberouterLoginInputSchema,
  CuberouterModelChoicesViewSchema,
  CuberouterNodeIdQuerySchema,
  CuberouterNodeProbeViewSchema,
  CuberouterNodesViewSchema,
  CuberouterPasswordChangeInputSchema,
  CuberouterPersonalKeyViewSchema,
  CuberouterProvisioningSchema,
  CuberouterRegistrationRequirementsSchema,
  OkResponseSchema,
  SetAvatarInputSchema,
  UpdateAccountProfileInputSchema
} from "@memmy/local-api-contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AccountService } from "../../../../services/account-service.js";
import type { AppConfigService } from "../../../../services/app-config-service.js";
import type { CuberouterAccountService } from "../../../../services/cuberouter-account-service.js";
import type { WeKnoraIntegrationService } from "../../../../services/weknora-integration-service.js";
import { withErrorEnvelope } from "../../../../services/error-envelope.js";

/** Contract for register account routes options. */
export interface RegisterAccountRoutesOptions {
  account: AccountService;
  appConfig: AppConfigService;
  cuberouterAccount: CuberouterAccountService;
  weknoraIntegration?: Pick<WeKnoraIntegrationService, "link" | "disconnect">;
  authenticateRuntimeToken: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
}

/** Registers register account routes. */
export function registerAccountRoutes(app: FastifyInstance, options: RegisterAccountRoutesOptions): void {
  app.post(
    "/api/account/register",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      const input = CuberouterAuthInputSchema.parse(request.body);
      const response = CuberouterAuthResultSchema.parse(await options.cuberouterAccount.register(input));
      // Fire-and-forget: a failed WeKnora link must never affect the auth response.
      void options.weknoraIntegration?.link().catch((error) => {
        console.warn(`WeKnora link failed after registration: ${error instanceof Error ? error.message : String(error)}`);
      });
      return reply.send(response);
    })
  );

  app.post(
    "/api/account/login",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      const input = CuberouterLoginInputSchema.parse(request.body);
      const response = CuberouterAuthResultSchema.parse(await options.cuberouterAccount.login(input));
      // Fire-and-forget: a failed WeKnora link must never affect the auth response.
      void options.weknoraIntegration?.link().catch((error) => {
        console.warn(`WeKnora link failed after login: ${error instanceof Error ? error.message : String(error)}`);
      });
      return reply.send(response);
    })
  );

  app.get(
    "/api/account/registration-requirements",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      // The line matters: the two deployments can differ in what they demand (email
      // verification, Turnstile), so the caller says which one it is showing.
      const { nodeId } = CuberouterNodeIdQuerySchema.parse(request.query);
      const response = CuberouterRegistrationRequirementsSchema.parse(
        await options.cuberouterAccount.getRegistrationRequirements(nodeId)
      );
      return reply.send(response);
    })
  );

  app.get(
    "/api/account/nodes",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      const response = CuberouterNodesViewSchema.parse(await options.cuberouterAccount.getNodes());
      return reply.send(response);
    })
  );

  app.post(
    "/api/account/nodes/probe",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      const response = CuberouterNodeProbeViewSchema.parse(await options.cuberouterAccount.probeNodes());
      return reply.send(response);
    })
  );

  app.post(
    "/api/account/email-code",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      const input = CuberouterEmailCodeInputSchema.parse(request.body);
      const response = OkResponseSchema.parse(
        await options.cuberouterAccount.sendEmailVerificationCode(input.email, input.nodeId)
      );
      return reply.send(response);
    })
  );

  app.put(
    "/api/account/invitation",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      const response = AccountInvitationViewSchema.parse(
        await options.account.getInvitation()
      );
      return reply.send(response);
    })
  );

  app.patch(
    "/api/account/profile",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      const input = UpdateAccountProfileInputSchema.parse(request.body);
      const response = AccountProfileViewSchema.parse(await options.account.updateProfile(input));
      return reply.send(response);
    })
  );

  app.post(
    "/api/account/guide-finished",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      const response = OkResponseSchema.parse(await options.account.markGuideFinished());
      return reply.send(response);
    })
  );

  app.post(
    "/api/account/logout",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      // The WeKnora credential is tied to this session, so it is cleared before the
      // account logout wipes the session it was minted from.
      await options.weknoraIntegration?.disconnect();
      const response = OkResponseSchema.parse(await options.account.logout());
      return reply.send(response);
    })
  );

  app.get(
    "/api/account/session",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      const response = AccountSessionViewSchema.parse(await options.account.getSession());
      return reply.send(response);
    })
  );

  app.get(
    "/api/account/avatars",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      const response = AvatarOptionSchema.array().parse(await options.appConfig.listAvatars());
      return reply.send(response);
    })
  );

  app.patch(
    "/api/account/avatar",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      const input = SetAvatarInputSchema.parse(request.body);
      return reply.send(await options.appConfig.setAvatar(input));
    })
  );

  app.post(
    "/api/account/cuberouter/password",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      const input = CuberouterPasswordChangeInputSchema.parse(request.body);
      const response = OkResponseSchema.parse(await options.cuberouterAccount.changePassword(input));
      return reply.send(response);
    })
  );

  app.get(
    "/api/account/cuberouter/model-choices",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      const response = CuberouterModelChoicesViewSchema.parse(
        await options.cuberouterAccount.readModelChoices()
      );
      return reply.send(response);
    })
  );

  app.post(
    "/api/account/cuberouter/key-models",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      const input = CuberouterKeyModelsInputSchema.parse(request.body);
      const response = CuberouterKeyModelsViewSchema.parse(
        await options.cuberouterAccount.getKeyModels(input)
      );
      return reply.send(response);
    })
  );

  app.post(
    "/api/account/cuberouter/personal-keys/:id/key",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (request, reply) => {
      const { id } = request.params as { id: string };
      const response = CuberouterPersonalKeyViewSchema.parse(
        await options.cuberouterAccount.getPersonalKey(Number.parseInt(id, 10))
      );
      return reply.send(response);
    })
  );

  app.post(
    "/api/account/cuberouter/provision-key",
    { preHandler: options.authenticateRuntimeToken },
    withErrorEnvelope(async (_request, reply) => {
      const response = CuberouterProvisioningSchema.parse(
        await options.cuberouterAccount.reprovisionKey()
      );
      return reply.send(response);
    })
  );
}
