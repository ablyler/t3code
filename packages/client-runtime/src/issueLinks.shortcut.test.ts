import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerAccountId, IssueTrackerKind } from "@t3tools/contracts/issue";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import { mayContainStandaloneIssueLink, resolveIssueLinkTarget } from "./issueLinks.ts";

const project = (id: string, repository: string) =>
  ({
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("env"),
    repositoryIdentity: {
      canonicalKey: `github.com/${repository}`,
      provider: SourceControlProviderKind.make("github"),
      displayName: repository,
      owner: repository.split("/")[0],
      name: repository.split("/")[1],
    },
  }) as never;

describe("Shortcut issue links", () => {
  const projects = [project("p1", "acme/api"), project("p2", "acme/web")];

  it("reads a Shortcut story link through a project bound to Shortcut in that workspace", () => {
    const trackers = {
      trackers: [
        {
          tracker: IssueTrackerKind.make("shortcut"),
          displayName: "Shortcut",
          host: "app.shortcut.com",
          scopeNoun: "workflow",
          credential: { label: "API token", helpUrl: null },
          connected: true,
          account: "Alice",
          detail: null,
          workspace: "acme",
          scopes: [{ key: "500", name: "Engineering" }],
        },
      ],
      bindings: {
        [ProjectId.make("p1")]: {
          tracker: IssueTrackerKind.make("shortcut"),
          scope: "500",
        },
      },
    };
    const p1 = ProjectId.make("p1");
    const p2 = ProjectId.make("p2");
    const accountId = IssueTrackerAccountId.make("second");
    const second = { ...trackers.trackers[0]!, accountId, workspace: "acme" };
    const shared = {
      ...trackers,
      accounts: [second],
      accountBindings: { [p2]: { ...trackers.bindings[p1]!, accountId } },
    };
    expect(
      resolveIssueLinkTarget({
        url: "https://app.shortcut.com/acme/story/26",
        projects,
        trackers: shared,
        preferredProjectId: p2,
      })?.ref.projectId,
    ).toBe(p2);
    const resolved = resolveIssueLinkTarget({
      url: "https://app.shortcut.com/acme/story/12345/fix-login",
      projects,
      trackers,
    });
    expect(resolved?.ref).toEqual({
      projectId: "p1",
      tracker: "shortcut",
      host: "app.shortcut.com",
      scope: "acme",
      key: "12345",
    });
    expect(
      resolveIssueLinkTarget({
        url: "https://app.shortcut.com/other/story/12345",
        projects,
        trackers,
      }),
    ).toBeNull();
  });

  it("classifies Shortcut story URLs as standalone issue links", () => {
    expect(
      mayContainStandaloneIssueLink("[story](https://app.shortcut.com/acme/story/12345)"),
    ).toBe(true);
  });
});
