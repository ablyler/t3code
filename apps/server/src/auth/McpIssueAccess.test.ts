import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as McpOAuth from "./McpOAuth.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-issue-access-test-" });
const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(Sqlite.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const at = (path: string, init?: RequestInit) =>
  new Request(`http://127.0.0.1${path}`, {
    ...init,
    headers: { host: "box.example.ts.net", "x-forwarded-proto": "https", ...init?.headers },
  });

it.effect(
  "only grants issues to the pinned session or approved full-access client across logins",
  () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const hasIssues = (token: string, env: Record<string, string>) =>
        McpHttpServer.McpClientAuthenticator.pipe(
          Effect.flatMap((authenticator) =>
            authenticator.authenticate(
              HttpServerRequest.fromWeb(
                at("/mcp", { headers: { authorization: `Bearer ${token}` } }),
              ),
            ),
          ),
          Effect.map((scope) => scope?.capabilities.has("issues")),
          Effect.provide(
            McpOAuth.layerMcpClientAuthenticator.pipe(
              Layer.provide(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
              Layer.provide(ManagedPolicy.layerTest()),
              Layer.provide(
                Layer.succeed(ServerEnvironment.ServerEnvironment, {
                  getDescriptor: Effect.die("OAuth only needs the environment ID"),
                  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-mcp-test")),
                }),
              ),
              Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
            ),
          ),
        );
      const login = (access: EnvironmentAuth.McpClientSession["access"], peerLink = false) =>
        auth.issueMcpClientSession({
          label: "Codex",
          access,
          peerLink,
          client: { deviceType: "bot" },
        });
      const first = yield* login("full-access");
      const next = yield* login("full-access");
      const pinned = { T3CODE_MCP_ISSUES_SESSION_ID: first.sessionId };
      const automatic = { T3CODE_MCP_ISSUES_FULL_ACCESS_CLIENT: "Codex" };
      expect(yield* hasIssues(first.token, {})).toBe(false);
      expect(yield* hasIssues(first.token, pinned)).toBe(true);
      expect(yield* hasIssues(next.token, pinned)).toBe(false);
      expect(yield* hasIssues(first.token, automatic)).toBe(true);
      expect(yield* hasIssues(next.token, automatic)).toBe(true);
      expect(yield* hasIssues(next.token, { T3CODE_MCP_ISSUES_FULL_ACCESS_CLIENT: "Other" })).toBe(
        false,
      );
      for (const mode of ["read-only", "approval-required", "auto-accept-edits", "auto"] as const) {
        expect(yield* hasIssues((yield* login(mode)).token, automatic)).toBe(false);
      }
      expect(yield* hasIssues((yield* login("full-access", true)).token, automatic)).toBe(false);
    }).pipe(Effect.provide(layerEnvironmentAuth)),
);
