import {
  EnvironmentId,
  IssueTrackerAccountId,
  IssueTrackerKind,
  ProjectId,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  mayContainShortcutStory,
  shortcutStoryBase,
  shortcutStoryReferences,
  mayContainStandaloneIssueLink,
  resolveIssueLinkTarget,
} from "./issueLinks.ts";

const project = (id: string, repository: string, origin?: string) =>
  ({
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("env"),
    repositoryIdentity: {
      canonicalKey: `github.com/${repository}`,
      provider: SourceControlProviderKind.make("github"),
      displayName: repository,
      owner: repository.split("/")[0],
      name: repository.split("/")[1],
      ...(origin ? { origin: { canonicalKey: `github.com/${origin}`, displayName: origin } } : {}),
    },
  }) as never;

describe("resolveIssueLinkTarget", () => {
  const projects = [project("p1", "acme/api"), project("p2", "acme/web")];

  it.each([
    {
      name: "reads an issue through the project bound to its repository",
      url: "https://github.com/acme/web/issues/7",
      expected: { projectId: "p2", scope: "acme/web", key: "7" },
    },
    {
      name: "lends a project on the same host to a repository no project is bound to",
      url: "https://github.com/other/repo/issues/9",
      expected: { projectId: "p1", scope: "other/repo", key: "9" },
    },
  ])("$name", ({ url, expected }) => {
    const target = resolveIssueLinkTarget({ url, projects });
    expect(target?.ref).toMatchObject({ tracker: "github", host: "github.com", ...expected });
  });

  it("reads a Linear link through the project bound to its team, else any bound to Linear", () => {
    const trackers = {
      trackers: [
        {
          tracker: IssueTrackerKind.make("linear"),
          displayName: "Linear",
          host: "linear.app",
          scopeNoun: "team",
          credential: { label: "Personal API key", helpUrl: null },
          connected: true,
          account: "julius",
          detail: null,
          workspace: "acme",
          scopes: [],
        },
      ],
      bindings: {
        [ProjectId.make("p1")]: { tracker: IssueTrackerKind.make("linear"), scope: "API" },
        [ProjectId.make("p2")]: {
          tracker: IssueTrackerKind.make("linear"),
          scope: "WEB",
          additionalScopes: ["DOCS"],
        },
      },
    };
    const resolve = (url: string) => resolveIssueLinkTarget({ url, projects, trackers });
    expect(resolve("https://linear.app/acme/issue/WEB-17/fix-it")?.ref).toEqual({
      projectId: "p2",
      tracker: "linear",
      host: "linear.app",
      scope: "WEB",
      key: "WEB-17",
    });
    expect(resolve("https://linear.app/acme/issue/DOCS-4")?.ref).toMatchObject({
      projectId: "p2",
      scope: "DOCS",
    });
    expect(resolve("https://linear.app/acme/issue/OPS-3")?.ref).toMatchObject({
      projectId: "p1",
      scope: "OPS",
      key: "OPS-3",
    });
    expect(resolve("https://linear.app.evil.example/acme/issue/WEB-17")).toBeNull();
    // Team keys repeat across workspaces; only the connected one's links are its issues.
    expect(resolve("https://linear.app/othercorp/issue/WEB-17")).toBeNull();
    expect(
      resolveIssueLinkTarget({ url: "https://linear.app/acme/issue/WEB-17", projects }),
    ).toBeNull();

    // A second account reaches its own workspace, through only the projects bound with it.
    const accountId = IssueTrackerAccountId.make("second");
    const [p1, p2] = [ProjectId.make("p1"), ProjectId.make("p2")];
    const both = (url: string) =>
      resolveIssueLinkTarget({
        url,
        projects,
        trackers: {
          ...trackers,
          accounts: [{ ...trackers.trackers[0]!, accountId, workspace: "othercorp" }],
          bindings: { [p1]: trackers.bindings[p1]! },
          accountBindings: { [p2]: { ...trackers.bindings[p2]!, accountId } },
        },
      })?.ref.projectId;
    expect([
      both("https://linear.app/othercorp/issue/WEB-17"),
      both("https://linear.app/acme/issue/WEB-17"),
    ]).toEqual(["p2", "p1"]);
  });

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

  it.each([
    "https://github.com.evil.example/acme/web/issues/7",
    "https://github.com/acme/web/pull/7",
  ])("leaves %s an ordinary link", (url) => {
    expect(resolveIssueLinkTarget({ url, projects })).toBeNull();
  });
});

describe("mayContainStandaloneIssueLink", () => {
  it.each([
    ["[issue](https://linear.app/acme/issue/WEB-17)", true],
    ["[story](https://app.shortcut.com/acme/story/12345)", true],
    ["[issue](https://github.com/acme/web/issues/7)", false],
  ])("classifies %s as %s", (text, expected) => {
    expect(mayContainStandaloneIssueLink(text)).toBe(expected);
  });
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
