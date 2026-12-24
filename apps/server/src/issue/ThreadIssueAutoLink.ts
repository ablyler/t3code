import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ThreadIssueService } from "../orchestration-v2/ThreadIssueService.ts";
import { forkParked } from "../serverActivation.ts";
import { IssueService } from "./IssueService.ts";
import { threadIssueHints } from "./threadIssueHints.ts";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* OrchestratorV2;
    const issues = yield* IssueService;
    const links = yield* ThreadIssueService;
    const sql = yield* SqlClient.SqlClient;

    const check = Effect.fn("ThreadIssueAutoLink.check")(
      function* (id: ThreadId) {
        const thread = yield* engine.getThreadShell(id);
        if (
          !thread ||
          thread.deletedAt ||
          thread.archivedAt ||
          thread.handoff ||
          // Unlinking the last issue leaves an explicit empty list.
          thread.issues !== undefined ||
          !isListedThreadLineage(thread.lineage)
        )
          return;
        const hints = threadIssueHints(thread.title, thread.branch);
        if (!hints.size) return;
        const issue = yield* issues.inferThreadIssue(thread.projectId, hints);
        if (!issue) return;
        yield* links.link({
          threadId: id,
          ...issue,
          source: "agent",
          inferredFrom: { title: thread.title, branch: thread.branch },
        });
      },
      (effect) =>
        effect.pipe(
          Effect.catch((error) => Effect.logDebug("Issue auto-link skipped", error._tag)),
        ),
    );

    yield* forkParked(
      engine.streamDomainEvents.pipe(
        Stream.filterMap((event) =>
          (event.type === "thread.created" ||
            event.type === "thread.metadata-updated" ||
            event.type === "thread.unarchived") &&
          event.payload.issues === undefined &&
          isListedThreadLineage(event.payload.lineage) &&
          threadIssueHints(event.payload.title, event.payload.branch).size > 0
            ? Result.succeed(event.payload.id)
            : Result.failVoid,
        ),
        Stream.buffer({ capacity: 128 }),
        Stream.runForEach((id) => check(id)),
      ),
    );

    yield* forkParked(
      Effect.gen(function* () {
        const rows = yield* sql<{ id: ThreadId; title: string; branch: string | null }>`
      SELECT thread_id AS id, title, json_extract(payload_json, '$.branch') AS branch
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL
        AND json_type(payload_json, '$.issues') IS NULL
        AND json_extract(payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
      ORDER BY updated_at DESC
    `.pipe(NodeSqliteClient.readOnly);
        for (const row of rows) {
          if (threadIssueHints(row.title, row.branch).size === 0) continue;
          yield* check(row.id);
          yield* Effect.sleep("1 second");
        }
      }).pipe(Effect.catch(() => Effect.logWarning("Could not load threads for issue linking"))),
    );
  }),
);
