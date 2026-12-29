import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

import type { McpClientSession } from "./EnvironmentAuth.ts";

export const loadIssueAccess = Effect.gen(function* () {
  const sessionId = yield* Config.String("T3CODE_MCP_ISSUES_SESSION_ID").pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
  );
  const fullAccessClient = yield* Config.String("T3CODE_MCP_ISSUES_FULL_ACCESS_CLIENT").pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
  );

  return (client: McpClientSession) => {
    if (client.peerLink) return false;
    if (sessionId !== "" && client.sessionId === sessionId) return true;
    // Labels are self-reported. Only an independently approved full-access grant qualifies.
    return (
      client.access === "full-access" &&
      fullAccessClient !== "" &&
      client.label === fullAccessClient
    );
  };
});
