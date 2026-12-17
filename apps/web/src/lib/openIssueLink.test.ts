import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ openIssue: vi.fn() }));
const environmentId = EnvironmentId.make("env");

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../components/issue/issueListPreferences", () => ({
  readIssueListPreferences: () => ({}),
}));
vi.mock("../rightPanelStore", () => ({
  ISSUES_PANEL_REF: { environmentId: "issues", threadId: "issues" },
  PULL_REQUESTS_PANEL_REF: { environmentId: "pulls", threadId: "pulls" },
  useRightPanelStore: { getState: () => ({ openIssue: state.openIssue }) },
}));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () => new Map([[environmentId, { environment: { capabilities: { issues: true } } }]]),
  },
}));
vi.mock("../state/server", () => ({
  environmentServerConfigsAtom: {},
}));
vi.mock("../state/entities", () => ({
  readThreadShell: () => ({ projectId: ProjectId.make("project") }),
  readProjects: () => [
    { id: ProjectId.make("other"), environmentId },
    {
      id: ProjectId.make("project"),
      environmentId,
      repositoryIdentity: {
        canonicalKey: "github.com/owner/repo",
        provider: SourceControlProviderKind.make("github"),
        displayName: "owner/repo",
        owner: "owner",
        name: "repo",
      },
    },
  ],
}));

const { useOpenIssueLink } = await import("./openIssueLink");

const url = "https://github.com/owner/repo/issues/1";
const threadRef = { environmentId, threadId: ThreadId.make("thread") };

function setup() {
  state.openIssue.mockReset();
}

function click(modifiers: { altKey?: boolean; shiftKey?: boolean } = {}) {
  return {
    metaKey: false,
    ctrlKey: false,
    ...modifiers,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

describe("useOpenIssueLink", () => {
  it("opens a plain click on a bound repository's issue beside the thread", () => {
    setup();
    const event = click();
    expect(useOpenIssueLink(threadRef)(event, url)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(state.openIssue).toHaveBeenCalledWith(
      threadRef,
      expect.objectContaining({ tracker: "github", scope: "owner/repo", key: "1" }),
    );
  });

  it("opens the story in the thread's project when two bindings share a workspace", () => {
    setup();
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
    const open = useOpenIssueLink(threadRef);
    expect(open(click({ shiftKey: true }), story, environmentId, trackers)).toBe(false);
    expect(state.openIssue).not.toHaveBeenCalled();
    expect(open(click(), story, environmentId, trackers)).toBe(true);
    expect(state.openIssue).toHaveBeenCalledWith(
      threadRef,
      expect.objectContaining({
        projectId: "project",
        tracker,
        scope: "acme",
        key: "26",
        url: story,
      }),
    );
  });
});
