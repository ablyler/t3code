import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as IssuesHandlers from "./handlers.ts";
import { IssuesToolkit } from "./tools.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const RUN_ID = RunId.make("run-1");

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: ENVIRONMENT_ID,
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["issues"]),
  issuedAt: 1,
};

describe("issue toolkit handlers (Shortcut)", () => {
  it.effect("uses one numeric Shortcut key for metadata and links created by display key", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const tracker = IssueTrackerKind.make("shortcut");
        const links = yield* Ref.make<ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>>([]);
        const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-mcp-issues-shortcut-",
          name: "mcp-issues-shortcut",
          environmentDescriptor: {
            environmentId: ENVIRONMENT_ID,
            label: "Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          },
        });
        const layerSeed = Layer.effectDiscard(
          Effect.gen(function* () {
            const projectStore = yield* ProjectStore.ProjectStoreV2;
            yield* projectStore.apply({
              sequence: 1,
              eventId: EventId.make("seed:project:shortcut-issues"),
              aggregateKind: "project",
              aggregateId: PROJECT_ID,
              occurredAt: project.createdAt,
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId: PROJECT_ID,
                title: project.title,
                workspaceRoot: project.workspaceRoot,
                defaultModelSelection: null,
                scripts: [],
                createdAt: project.createdAt,
                updatedAt: project.updatedAt,
              },
            });
            const eventSink = yield* EventSink.EventSinkV2;
            const shell = { ...liveThreadShell(THREAD_ID), projectId: PROJECT_ID };
            const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
              {
                id: EventId.make("seed:thread:shortcut-issues"),
                type: "thread.created",
                threadId: THREAD_ID,
                occurredAt: DateTime.makeUnsafe(0),
                payload: idleThreadProjection(shell).thread,
              },
              {
                id: EventId.make("seed:run:shortcut-issues"),
                type: "run.created",
                threadId: THREAD_ID,
                runId: RUN_ID,
                occurredAt: DateTime.makeUnsafe(0),
                payload: {
                  id: RUN_ID,
                  threadId: THREAD_ID,
                  ordinal: 1,
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
                  providerThreadId: null,
                  userMessageId: MessageId.make("msg:shortcut-issues:1"),
                  rootNodeId: null,
                  activeAttemptId: null,
                  status: "running",
                  requestedAt: DateTime.makeUnsafe(0),
                  startedAt: null,
                  completedAt: null,
                  checkpointId: null,
                  contextHandoffId: null,
                },
              },
            ];
            yield* eventSink.write({ events });
          }),
        );
        const layerSupport = layerSeed.pipe(
          Layer.provideMerge(IssueTrackerBindings.layer.pipe(Layer.provideMerge(layerBase))),
        );
        const layerProjects = Layer.merge(
          layerSupport,
          Layer.effect(
            ProjectService.ProjectService,
            Effect.map(ProjectService.ProjectService, (real) =>
              ProjectService.ProjectService.of({
                ...real,
                getShell: (id) =>
                  Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
                listShells: () => Effect.succeed([project]),
              }),
            ),
          ).pipe(Layer.provide(layerSupport)),
        );
        const layerRealIssueService = IssueService.layer.pipe(
          Layer.provide(
            Layer.succeed(
              IssueTrackerRegistry.IssueTrackerRegistry,
              IssueTrackerRegistry.fromTrackers([]),
            ),
          ),
          Layer.provideMerge(layerProjects),
        );
        const layerIssueService = Layer.merge(
          layerRealIssueService,
          Layer.effect(
            IssueService.IssueService,
            Effect.map(IssueService.IssueService, (real) =>
              IssueService.IssueService.of({
                ...real,
                projectScope: (projectId) =>
                  Effect.succeed({ projectId, tracker, host: "app.shortcut.com", scope: "500" }),
                linkMetadata: ({ key }) =>
                  Effect.succeed({
                    displayKey: `sc-${key}`,
                    title: "Story",
                    url: `https://app.shortcut.com/acme/story/${key}`,
                  }),
              }),
            ),
          ).pipe(Layer.provide(layerRealIssueService)),
        );
        const layerThreadIssues = Layer.effect(
          ThreadIssueService.ThreadIssueService,
          Effect.map(ThreadIssueService.ThreadIssueService, (real) =>
            ThreadIssueService.ThreadIssueService.of({
              ...real,
              link: (input) =>
                Ref.update(links, (recorded) => [...recorded, input]).pipe(
                  Effect.andThen(real.link(input)),
                ),
            }),
          ),
        ).pipe(Layer.provide(ThreadIssueService.layer), Layer.provideMerge(layerIssueService));
        const built = yield* Layer.build(
          McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
            Layer.provideMerge(layerThreadIssues),
          ),
        );
        const toolkit = yield* IssuesToolkit.pipe(Effect.provideContext(built));
        const result = yield* toolkit.handle("link_issue", { key: "SC-42" }).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map(
            (chunk) => chunk.at(-1)!.result as Tool.Success<typeof IssuesToolkit.tools.link_issue>,
          ),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideContext(built),
        );
        expect(result).toMatchObject({ key: "42" });
        expect(yield* Ref.get(links)).toMatchObject([
          {
            displayKey: "sc-42",
            ref: { key: "42", scope: "500" },
            url: "https://app.shortcut.com/acme/story/42",
          },
        ]);
      }),
    ),
  );
});
