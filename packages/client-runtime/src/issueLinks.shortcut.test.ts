import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerAccountId, IssueTrackerKind } from "@t3tools/contracts/issue";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import {
  mayContainShortcutStory,
  mayContainStandaloneIssueLink,
  resolveIssueLinkTarget,
  shortcutStoryBase,
  shortcutStoryReferences,
} from "./issueLinks.ts";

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
    const base = shortcutStoryBase(p1, trackers);
    expect(base).toBe("https://app.shortcut.com/acme/story/");
    expect(shortcutStoryBase(p2, trackers)).toBeNull();
    const accountId = IssueTrackerAccountId.make("second");
    const second = { ...trackers.trackers[0]!, accountId, workspace: "other" };
    const added = {
      ...trackers,
      accounts: [second],
      accountBindings: { [p2]: { ...trackers.bindings[p1]!, accountId } },
    };
    expect(shortcutStoryBase(p2, added)).toBe("https://app.shortcut.com/other/story/");
    expect(
      shortcutStoryBase(p2, { ...added, bindings: { [p2]: trackers.bindings[p1]! } }),
    ).toBeNull();
    expect(shortcutStoryBase(p2, { ...added, accounts: [] })).toBeNull();
    expect(
      shortcutStoryBase(p2, { ...added, accounts: [second, { ...second, workspace: "acme" }] }),
    ).toBeNull();
    expect(
      shortcutStoryBase(p2, { ...added, accounts: [{ ...second, account: null }] }),
    ).toBeNull();
    expect(
      shortcutStoryBase(p2, { ...added, accounts: [{ ...second, workspace: "../wrong" }] }),
    ).toBeNull();
    expect(
      shortcutStoryBase(p2, {
        ...added,
        accountBindings: {
          [p2]: { ...added.accountBindings[p2]!, tracker: IssueTrackerKind.make("linear") },
        },
      }),
    ).toBeNull();
    const shared = { ...added, accounts: [{ ...second, workspace: "acme" }] };
    expect(
      resolveIssueLinkTarget({
        url: base + "26",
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

  it("recognizes whole Shortcut keys without probing for branch names, paths or unrelated tokens", () => {
    const text = "See (SC-26), sc-42.";
    expect(mayContainShortcutStory(text)).toBe(true);
    expect(
      shortcutStoryReferences(text, "https://app.shortcut.com/acme/story/").map(
        ({ index, label, url }) => [index, label, url],
      ),
    ).toEqual([
      [5, "SC-26", "https://app.shortcut.com/acme/story/26"],
      [13, "sc-42", "https://app.shortcut.com/acme/story/42"],
    ]);
    const unrelated =
      "misc-12 SC-0 sc-01 sc-1b x_SC-2 sc-3.ts feat/sc-4-fix sc-5/path @sc-6 sc-7@example.com";
    expect(mayContainShortcutStory(unrelated)).toBe(false);
    expect(shortcutStoryReferences(unrelated, "unused")).toEqual([]);
  });
});
