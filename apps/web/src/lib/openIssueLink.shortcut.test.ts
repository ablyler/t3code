import { resolveIssueLinkTarget } from "@t3tools/client-runtime/issue-links";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { describe, expect, it } from "vite-plus/test";

import { preferredIssueLinkProjectId } from "./openIssueLink";

describe("preferredIssueLinkProjectId (Shortcut)", () => {
  it("picks the thread's project when two Shortcut bindings share a workspace", () => {
    const environmentId = EnvironmentId.make("env");
    const threadRef = { environmentId, threadId: ThreadId.make("thread") };
    const tracker = IssueTrackerKind.make("shortcut");
    const story = "https://app.shortcut.com/acme/story/26";
    const trackers = {
      trackers: [
        {
          tracker,
          displayName: "Shortcut",
          host: "app.shortcut.com",
          scopeNoun: "workflow",
          credential: { label: "API token", helpUrl: null },
          connected: true,
          account: "Alice",
          detail: null,
          workspace: "acme",
          scopes: [],
        },
      ],
      bindings: {
        [ProjectId.make("other")]: { tracker, scope: "400" },
        [ProjectId.make("project")]: { tracker, scope: "500" },
      },
    };
    const readShell = () => ({ projectId: ProjectId.make("project") }) as never;

    expect(preferredIssueLinkProjectId(threadRef, undefined, readShell)).toBeUndefined();
    const preferredProjectId = preferredIssueLinkProjectId(threadRef, trackers, readShell);
    expect(preferredProjectId).toBe(ProjectId.make("project"));

    const target = resolveIssueLinkTarget({
      url: story,
      preferredProjectId,
      projects: [
        { id: ProjectId.make("other"), environmentId } as never,
        { id: ProjectId.make("project"), environmentId } as never,
      ],
      trackers,
    });
    expect(target?.ref).toEqual({
      projectId: "project",
      tracker,
      host: "app.shortcut.com",
      scope: "acme",
      key: "26",
    });
  });
});
