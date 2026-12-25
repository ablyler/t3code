import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { listLinkedIssueThreads } from "./linkedThreads.ts";

const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect("matches Shortcut threads by both numeric and SC-prefixed keys", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = (day: number) => `2026-11-0${day}T00:00:00.000Z`;
    const shortcut = {
      tracker: IssueTrackerKind.make("shortcut"),
      host: "app.shortcut.com",
      scope: "500",
      key: "42",
    };
    const fixtures = [
      { id: "prefixed", day: 1, issues: [{ ...shortcut, key: "SC-42" }] },
      { id: "numeric", day: 2, issues: [shortcut] },
    ];
    for (const fixture of fixtures) {
      const payload = yield* encodePayload({ issues: fixture.issues });
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, archived_at, deleted_at, payload_json
        ) VALUES (
          ${fixture.id}, 'project-1', ${fixture.id}, 'codex', 'full-access', 'default',
          ${at(1)}, ${at(fixture.day)}, null, null, ${payload}
        )
      `;
    }

    for (const key of ["42", "sc-42"]) {
      const matches = yield* listLinkedIssueThreads({ ...shortcut, key });
      expect(matches.threads.map((row) => row.id)).toEqual(["numeric", "prefixed"]);
    }
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
