import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { EventId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind, type IssueTrackerProjectBinding } from "@t3tools/contracts/issue";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
  type TrackerIssueDetail,
} from "@t3tools/source-control-core/server/IssueTracker";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import IssueTrackerBindingsMigration from "../persistence/Migrations/097_IssueTrackerBindings.ts";
import IssueTrackerAdditionalScopesMigration from "../persistence/Migrations/103_IssueTrackerAdditionalScopes.ts";
import IssueTrackerAccountsMigration from "../persistence/Migrations/109_IssueTrackerAccounts.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";
import { threadIssueHints } from "./threadIssueHints.ts";

const SHORTCUT = IssueTrackerKind.make("shortcut");

function project(id: string): OrchestrationProjectShell {
  return {
    id: id as ProjectId,
    title: id,
    workspaceRoot: `/w/${id}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
  };
}

function issue(key: string): TrackerIssueDetail {
  return {
    key,
    displayKey: `sc-${key}`,
    title: `Story ${key}`,
    url: `https://app.shortcut.com/acme/story/${key}`,
    author: null,
    state: { category: "open", name: "open" },
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-02T00:00:00Z",
    closedAt: null,
    assignees: [],
    labels: [],
    commentCount: 0,
    body: "",
    viewer: "alice",
    viewerPermissions: { setState: true, comment: true, edit: true, labels: true, assignees: true },
    states: [],
    comments: [],
    commentsCursor: null,
    events: [],
    linkedPullRequests: [],
  };
}

function projectServiceLayer(projects: ReadonlyArray<OrchestrationProjectShell>) {
  const node = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const database = SqlitePersistence.layerMemory;
  const workspacePaths = WorkspacePaths.layer.pipe(Layer.provide(NodeServices.layer));
  const identityResolver = Layer.succeed(
    RepositoryIdentityResolver.RepositoryIdentityResolver,
    RepositoryIdentityResolver.RepositoryIdentityResolver.of({
      resolve: () => Effect.succeed(null),
    }),
  );
  const enrichmentLayer = ProjectEnrichmentService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        identityResolver,
        ProjectFaviconResolver.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              workspacePaths,
              T3ProjectFileLoader.layer.pipe(Layer.provide(NodeServices.layer)),
              NodeServices.layer,
            ),
          ),
        ),
      ),
    ),
  );
  const projectDeps = Layer.mergeAll(
    ProjectStore.layer,
    enrichmentLayer,
    ServerConfig.layerTest("/w", { prefix: "t3-issue-service-shortcut-" }),
    ServerSettings.layerTest(),
    workspacePaths,
  ).pipe(Layer.provideMerge(database), Layer.provideMerge(node));
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ProjectStore.ProjectStoreV2;
      for (const [index, entry] of projects.entries()) {
        yield* store
          .apply({
            sequence: index + 1,
            eventId: EventId.make(`issue-shortcut-project:${index + 1}`),
            aggregateKind: "project",
            aggregateId: entry.id,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            occurredAt: entry.createdAt,
            payload: {
              projectId: entry.id,
              title: entry.title,
              workspaceRoot: entry.workspaceRoot,
              defaultModelSelection: entry.defaultModelSelection,
              scripts: entry.scripts,
              createdAt: entry.createdAt,
              updatedAt: entry.updatedAt,
            },
          })
          .pipe(Effect.orDie);
      }
    }),
  );
  return RuntimeLayer.layerProjectService.pipe(Layer.provide(seeded), Layer.provide(projectDeps));
}

function makeService(input: {
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly trackers: ReadonlyArray<IssueTrackerApi>;
  readonly bindings?: Record<string, IssueTrackerProjectBinding>;
}) {
  return Effect.gen(function* () {
    const bindingsLayer = Layer.effect(
      IssueTrackerBindings.IssueTrackerBindingsRepository,
      Effect.gen(function* () {
        yield* IssueTrackerBindingsMigration;
        yield* IssueTrackerAdditionalScopesMigration;
        yield* IssueTrackerAccountsMigration;
        const repo = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
        for (const [id, binding] of Object.entries(input.bindings ?? {})) {
          yield* repo.set({
            projectId: id as ProjectId,
            binding,
            updatedAt: "2026-07-01T00:00:00Z",
          });
        }
        return repo;
      }),
    ).pipe(
      Layer.provide(IssueTrackerBindings.layer),
      Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
    );
    const serviceLayer = IssueService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          bindingsLayer,
          Layer.succeed(
            IssueTrackerRegistry.IssueTrackerRegistry,
            IssueTrackerRegistry.fromTrackers(input.trackers),
          ),
          projectServiceLayer(input.projects),
          Layer.succeed(
            RepositoryIdentityResolver.RepositoryIdentityResolver,
            RepositoryIdentityResolver.RepositoryIdentityResolver.of({
              resolve: () => Effect.succeed(null),
            }),
          ),
        ),
      ),
    );
    const services = yield* Layer.build(serviceLayer);
    return Context.get(services, IssueService.IssueService);
  });
}

describe("IssueService with Shortcut", () => {
  it.effect("resolves workspace-only story links through the account's bound workflow", () =>
    Effect.gen(function* () {
      const writes: string[] = [];
      const url = "https://app.shortcut.com/acme/story/42";
      const reads: string[] = [];
      const api: StandaloneIssueTrackerApi = {
        kind: SHORTCUT,
        capabilities: {
          create: true,
          edit: true,
          comment: true,
          labels: true,
          assignees: true,
          reactions: false,
          templates: false,
          linkedPullRequests: true,
          events: true,
          search: true,
        },
        standalone: {
          tracker: SHORTCUT,
          displayName: "Shortcut",
          host: "app.shortcut.com",
          scopeNoun: "workflow",
          credential: { label: "API token", helpUrl: null },
        },
        workspaceScopedKeys: true,
        parseIssueUrl: (value) => {
          const workspace = value.pathname.split("/")[1];
          return value.host === "app.shortcut.com" && workspace
            ? { host: value.host, workspace, scope: workspace, key: "42" }
            : null;
        },
        probeCredential: () => Effect.succeed({ account: "alice", scopes: [] }),
        getViewer: () => Effect.succeed("alice"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getIssue: ({ key }) =>
          Effect.sync(() => {
            reads.push(key);
            return { ...issue(key), url, scope: key === "42" ? "500" : "600" };
          }),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
        comment: ({ scope }) =>
          Effect.sync(() => {
            writes.push(scope);
          }),
        update: () => Effect.void,
        setState: () => Effect.void,
      };
      const service = yield* makeService({
        projects: [project("other"), project("web")],
        trackers: [api],
        bindings: {
          other: { tracker: SHORTCUT, scope: "700" },
          web: { tracker: SHORTCUT, scope: "500" },
        },
      });
      const ref = { projectId: "web" as ProjectId, tracker: SHORTCUT, scope: "acme", key: "42" };
      expect(yield* service.resolveUrl(url, "other" as ProjectId)).toMatchObject({
        projectId: "web",
        scope: "500",
        writable: true,
        issue: { scope: "500", writable: true },
      });
      expect(yield* service.detail(ref)).toMatchObject({ scope: "500", writable: true });
      expect((yield* service.detail({ ...ref, key: "SC-42", scope: "500" })).writable).toBe(true);
      expect(reads).toEqual(["42"]);
      yield* service.comment({ ...ref, body: "ok" });
      yield* service.detail({ ...ref, key: "42", scope: "500" });
      expect(reads).toHaveLength(2);
      for (const outside of [
        { ...ref, key: "43" },
        { ...ref, key: "43", scope: "500" },
        { ...ref, scope: "elsewhere" },
      ]) {
        expect((yield* service.detail(outside)).writable).toBe(false);
        expect(yield* Effect.flip(service.comment({ ...outside, body: "no" }))).toMatchObject({
          reason: "read-only",
        });
      }
      expect(
        yield* Effect.flip(service.resolveUrl(url.replace("acme", "elsewhere"), ref.projectId)),
      ).toMatchObject({ reason: "not-found" });
      const unbound = yield* makeService({ projects: [project("web")], trackers: [api] });
      const resolved = yield* unbound.resolveUrl(url, ref.projectId);
      expect(resolved).toMatchObject({
        scope: "500",
        writable: true,
        issue: { scope: "500", writable: true },
      });
      yield* unbound.comment({ ...resolved, body: "by URL" });
      yield* unbound.comment({ ...ref, body: "by workspace" });
      expect(
        yield* Effect.flip(unbound.comment({ ...ref, scope: "elsewhere", body: "no" })),
      ).toMatchObject({ reason: "read-only" });
      expect(writes).toEqual(["500", "500", "500"]);
      const multi = yield* makeService({
        projects: [project("web")],
        trackers: [api],
        bindings: { web: { tracker: SHORTCUT, scope: "700", additionalScopes: ["500"] } },
      });
      expect(
        yield* multi.inferThreadIssue(
          ref.projectId,
          threadIssueHints("SC-42: fix", "bug/sc-42-fix"),
        ),
      ).toMatchObject({
        ref: { tracker: SHORTCUT, key: "42", scope: "500" },
        url,
      });
      expect(
        yield* multi.inferThreadIssue(ref.projectId, threadIssueHints("SC-43", null)),
      ).toBeNull();
      expect(
        yield* multi.inferThreadIssue(ref.projectId, threadIssueHints("SC-42", "bug/sc-43")),
      ).toBeNull();
      expect((yield* multi.projectScope(ref.projectId, { key: "sc-42" })).scope).toBe("500");
    }).pipe(Effect.scoped),
  );
});
