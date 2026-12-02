/** WeKnora local api routes tests. */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerWeKnoraRoutes } from "../routes/weknora.js";
import type {
  WeKnoraIntegrationService,
  WeKnoraIntegrationStatus
} from "../../../../services/weknora-integration-service.js";

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("weknora local api routes", () => {
  it("returns the integration status", async () => {
    const status = linkedStatus();
    app = createApp({
      status: () => status,
      async link() {
        throw new Error("link should not be called");
      }
    });

    const response = await inject("GET", "/api/weknora/status");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(status);
  });

  it("relinks and returns the resulting status", async () => {
    let calls = 0;
    const linked = linkedStatus();
    app = createApp({
      status: () => ({ configured: true, linked: false }),
      async link() {
        calls += 1;
        return linked;
      }
    });

    const response = await inject("POST", "/api/weknora/relink");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(linked);
    expect(calls).toBe(1);
  });

  it("rejects requests without a valid runtime token", async () => {
    app = createApp({
      status: () => linkedStatus(),
      async link() {
        return linkedStatus();
      }
    });

    const status = await app.inject({ method: "GET", url: "/api/weknora/status" });
    const relink = await app.inject({ method: "POST", url: "/api/weknora/relink" });

    expect(status.statusCode).toBe(401);
    expect(relink.statusCode).toBe(401);
  });

  it("maps an integration failure to the error envelope", async () => {
    app = createApp({
      status: () => {
        throw new Error("status exploded");
      },
      async link() {
        return linkedStatus();
      }
    });

    const response = await inject("GET", "/api/weknora/status");

    expect(response.statusCode).toBe(500);
    expect(response.json().error).toMatchObject({
      code: "internal",
      message: "status exploded"
    });
  });
});

function createApp(
  integration: Pick<WeKnoraIntegrationService, "status" | "link">
): FastifyInstance {
  const server = Fastify({ logger: false });
  registerWeKnoraRoutes(server, { integration, authenticateRuntimeToken });
  return server;
}

async function authenticateRuntimeToken(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<unknown> {
  if (request.headers["x-cuby-local-token"] !== "test-token") {
    return reply.code(401).send({
      error: { code: "unauthorized", message: "unauthorized", requestId: "unknown" }
    });
  }
}

async function inject(method: string, url: string) {
  if (!app) {
    throw new Error("Test server is not initialized");
  }

  return app.inject({
    method,
    url,
    headers: { "x-cuby-local-token": "test-token" }
  });
}

function linkedStatus(): WeKnoraIntegrationStatus {
  return {
    configured: true,
    linked: true,
    baseUrl: "https://weknora.example.com",
    organizationId: "42",
    organizationName: "Yeebo",
    tenantId: 7,
    tenantName: "Yeebo Team",
    mcpEndpointId: "endpoint-1",
    linkedAt: "2026-12-01T00:00:00.000Z"
  };
}
