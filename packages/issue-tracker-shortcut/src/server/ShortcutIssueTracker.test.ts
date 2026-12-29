import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type {
  IssueTrackerCredential,
  StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as ShortcutApi from "./ShortcutApi.ts";
import * as ShortcutIssueTracker from "./ShortcutIssueTracker.ts";

const STORED: IssueTrackerCredential = {
  token: "sc_tok_stored",
  fields: {},
};

const MEMBER_ALICE = {
  id: "mem-alice",
  disabled: false,
  profile: {
    name: "Alice Smith",
    mention_name: "alice",
    email_address: "alice@acme.test",
    deactivated: false,
    display_icon: { url: "https://avatars.test/alice.png" },
  },
};

const MEMBER_BOB = {
  id: "mem-bob",
  disabled: false,
  profile: {
    name: "Bob Jones",
    mention_name: "bob",
    email_address: "bob@acme.test",
    deactivated: false,
    display_icon: null,
  },
};

const MEMBER_DISABLED = {
  id: "mem-old",
  disabled: true,
  profile: {
    name: "Old User",
    mention_name: "olduser",
    email_address: "old@acme.test",
    deactivated: true,
  },
};

const WORKFLOW_ENG = {
  id: 500,
  name: "Engineering",
  default_state_id: 1001,
  states: [
    { id: 1003, name: "Completed", type: "done", position: 2 },
    { id: 1001, name: "Unstarted", type: "unstarted", position: 0 },
    { id: 1002, name: "In Progress", type: "started", position: 1 },
  ],
};

const WORKFLOW_DESIGN = {
  id: 600,
  name: "Design",
  default_state_id: 2001,
  states: [
    { id: 2001, name: "Backlog", type: "unstarted", position: 0 },
    { id: 2002, name: "Done", type: "done", position: 1 },
  ],
};

const story = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Story ${id}`,
  description: `Description for ${id}`,
  app_url: `https://app.shortcut.com/acme/story/${id}`,
  workflow_id: 500,
  workflow_state_id: 1002,
  group_id: null,
  requested_by_id: "mem-alice",
  owner_ids: ["mem-bob"],
  labels: [{ id: 10, name: "bug", color: "#ff0000", description: "Something broken" }],
  created_at: "2026-07-01T10:00:00Z",
  updated_at: "2026-07-02T10:00:00Z",
  completed_at: null,
  completed: false,
  archived: false,
  comments: [],
  pull_requests: [],
  ...extra,
});

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly token: string | undefined;
  readonly body: unknown;
}

function fakeShortcut(
  answers: Record<string, (seen: Seen) => unknown>,
  stored: IssueTrackerCredential | null = STORED,
) {
  const requests: Seen[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        for (const [key, value] of request.urlParams.params) {
          if (typeof value === "string") url.searchParams.append(key, value);
        }
        const body = request.body;
        const seen: Seen = {
          method: request.method,
          path: url.pathname.replace(/^\/api\/v3/u, ""),
          query: url.searchParams,
          token: request.headers["shortcut-token"],
          body:
            body._tag === "Uint8Array"
              ? JSON.parse(new TextDecoder().decode(body.body))
              : undefined,
        };
        requests.push(seen);
        const handler = answers[`${seen.method} ${seen.path}`];
        if (handler === undefined) {
          return HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ message: `unexpected ${seen.method} ${seen.path}` }), {
              status: 500,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        const answer = handler(seen);
        if (answer instanceof Response) {
          return HttpClientResponse.fromWeb(request, answer);
        }
        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(answer), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    ),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: {
        get: () => Effect.succeed(stored === null ? Option.none() : Option.some(stored)),
      },
    }),
  );
  const tracker = ShortcutIssueTracker.make.pipe(
    Effect.provideServiceEffect(ShortcutApi.ShortcutApi, ShortcutApi.make),
    Effect.provide(Layer.merge(http, host)),
  );
  return { tracker, requests };
}

const TARGET = { cwd: "/repo", host: "app.shortcut.com", scope: "500" };

describe("ShortcutIssueTracker", () => {
  it.effect("parses Shortcut story URLs and ignores others", () =>
    Effect.gen(function* () {
      const api: StandaloneIssueTrackerApi = yield* fakeShortcut({}).tracker;
      for (const suffix of ["", "/", "/fix-login-bug"]) {
        expect(
          api.parseIssueUrl(new URL(`https://app.shortcut.com/acme/story/12345${suffix}`)),
        ).toEqual({
          host: "app.shortcut.com",
          workspace: "acme",
          scope: "acme",
          key: "12345",
        });
      }
      for (const url of [
        "http://app.shortcut.com/acme/story/12345",
        "https://app.shortcut.com/acme/epic/12345",
        "https://app.shortcut.com/acme/story/0",
        "https://app.shortcut.com/acme/story/abc",
        "https://linear.app/acme/issue/ENG-1",
      ]) {
        expect(api.parseIssueUrl(new URL(url)), url).toBeNull();
      }
    }),
  );

  it.effect("probes a new credential using Shortcut-Token and lists workflows as scopes", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeShortcut(
        {
          "GET /member": () => ({
            id: "mem-alice",
            name: "Alice Smith",
            mention_name: "alice",
            workspace2: { url_slug: "acme", name: "Acme" },
          }),
          "GET /workflows": () => [WORKFLOW_ENG, WORKFLOW_DESIGN],
        },
        null,
      );
      const api = yield* tracker;
      const result = yield* api.probeCredential({ token: "sc_new_tok", fields: {} });
      expect(result).toEqual({
        account: "Alice Smith",
        workspace: "acme",
        scopes: [
          { key: "500", name: "Engineering" },
          { key: "600", name: "Design" },
        ],
      });
      expect(requests.map((r) => r.token)).toEqual(["sc_new_tok", "sc_new_tok"]);
    }),
  );

  it.effect(
    "lists stories filtered to the bound workflow with state, involvement, label, assignee, and search filters",
    () =>
      Effect.gen(function* () {
        const { tracker, requests } = fakeShortcut({
          "GET /workflows": () => [WORKFLOW_ENG, WORKFLOW_DESIGN],
          "GET /members": () => [MEMBER_ALICE, MEMBER_BOB],
          "GET /search/stories": ({ query }) =>
            query.has("next")
              ? { data: [], next: null }
              : {
                  data: [
                    story(101, { updated_at: "2026-07-02T10:00:00Z" }),
                    story(102, {
                      workflow_state_id: 1003,
                      completed: true,
                      completed_at: "2026-07-03T12:00:00Z",
                      updated_at: "2026-07-03T12:00:00Z",
                    }),
                    story(103, {
                      workflow_id: 600,
                      workflow_state_id: 2001,
                    }),
                  ],
                  next: "/api/v3/search/stories?page_size=20&next=cursor_2",
                },
        });
        const api = yield* tracker;
        const page = yield* api.listIssues({
          ...TARGET,
          state: "open",
          involvement: "assigned",
          viewer: "alice",
          labels: ["high priority"],
          assignee: "bob",
          query: "sc-101",
          sort: "updated",
          limit: 20,
        });

        const searchReq = requests.find((r) => r.path === "/search/stories");
        expect(searchReq?.query.get("query")).toBe(
          '!is:archived !is:done owner:alice owner:bob label:"high priority" id:101',
        );
        expect(searchReq?.query.get("page_size")).toBe("250");
        expect(searchReq?.query.get("detail")).toBe("slim");
        expect(page.nextCursor).toBeNull();
        expect(page.items.map((item) => item.displayKey)).toEqual(["sc-102", "sc-101"]);
        expect(page.items[0]?.state).toEqual({
          category: "closed",
          name: "Completed",
          closeReason: "completed",
        });
        expect(page.items[1]?.author?.login).toBe("alice");
        expect(page.items[1]?.assignees[0]?.login).toBe("bob");
      }),
  );

  it.effect("orders workflow matches across pages and resumes ties without repeating stories", () =>
    Effect.gen(function* () {
      const token = { ...STORED };
      const { tracker, requests } = fakeShortcut(
        {
          "GET /workflows": () => [WORKFLOW_ENG, WORKFLOW_DESIGN],
          "GET /members": () => [MEMBER_ALICE],
          "GET /search/stories": ({ query, token }) =>
            query.has("next")
              ? {
                  data: [
                    story(11),
                    story(12, { comment_ids: [1, 2] }),
                    story(13, { workflow_id: 600 }),
                  ],
                  next: null,
                }
              : {
                  data: [
                    story(10, { created_at: "2026-07-03T00:00:00Z" }),
                    story(11),
                    story(token === STORED.token ? 9 : 99, { workflow_id: 600 }),
                  ],
                  next: "/api/v3/search/stories?next=page2",
                },
        },
        token,
      );
      const api = yield* tracker;
      const input = {
        ...TARGET,
        state: "all",
        involvement: "all",
        sort: "updated",
        limit: 2,
      } as const;
      const first = yield* api.listIssues(input);
      expect(first.items.map((item) => item.key)).toEqual(["12", "11"]);
      expect(first.items[0]?.commentCount).toBe(2);
      const second = yield* api.listIssues({ ...input, cursor: first.nextCursor! });
      expect(second.items.map((item) => item.key)).toEqual(["10"]);
      expect(second.nextCursor).toBeNull();
      const created = yield* api.listIssues({ ...input, sort: "created" });
      expect(created.items.map((item) => item.key)).toEqual(["10", "12"]);
      expect(requests.map((r) => r.path).sort()).toEqual([
        "/members",
        "/search/stories",
        "/search/stories",
        "/workflows",
      ]);
      token.token = "different";
      const other = yield* api.listIssues({ ...input, scope: "600" });
      expect(other.items.map((item) => item.key)).toEqual(["99", "13"]);
      expect(requests.filter((r) => r.token === "different")).toHaveLength(4);
      yield* api.listIssues({ ...input, refresh: true });
      expect(requests.filter((r) => r.path === "/search/stories")).toHaveLength(6);
      expect(requests.filter((r) => r.path === "/members")).toHaveLength(3);
    }),
  );

  it.effect("shares metadata reads, retries failures and expires cached viewer data", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const { tracker } = fakeShortcut({
        "GET /member": () =>
          ++attempts === 1
            ? new Response(null, { status: 401 })
            : { id: "1", mention_name: "alice" },
      });
      const api = yield* tracker;
      yield* Effect.flip(api.getViewer(TARGET));
      yield* Effect.all([api.getViewer(TARGET), api.getViewer(TARGET)], { concurrency: 2 });
      expect(attempts).toBe(2);
      yield* TestClock.adjust("61 seconds");
      yield* api.getViewer(TARGET);
      expect(attempts).toBe(3);
    }),
  );

  it.effect("reads story detail with states, comments, history events, and linked PRs", () =>
    Effect.gen(function* () {
      const { tracker } = fakeShortcut({
        "GET /stories/42": () =>
          story(42, {
            comments: [
              {
                id: 1,
                text: "Looks good",
                author_id: "mem-alice",
                created_at: "2026-07-02T11:00:00Z",
                app_url: "https://app.shortcut.com/acme/story/42#comment-1",
                deleted: false,
              },
              {
                id: 2,
                text: "Deleted note",
                author_id: "mem-bob",
                created_at: "2026-07-02T11:05:00Z",
                deleted: true,
              },
            ],
            pull_requests: [
              {
                id: 77,
                number: 19,
                title: "Fix login flow",
                url: "https://github.com/acme/web/pull/19",
                closed: false,
                merged: false,
                draft: true,
              },
            ],
          }),
        "GET /workflows": () => [WORKFLOW_ENG],
        "GET /members": () => [MEMBER_ALICE, MEMBER_BOB],
        "GET /member": () => ({ id: "mem-alice", mention_name: "alice" }),
        "GET /stories/42/history": () => [
          {
            id: "hist-1",
            changed_at: "2026-07-02T12:00:00Z",
            member_id: "mem-alice",
            actions: [
              {
                entity_type: "story",
                action: "update",
                changes: {
                  workflow_state_id: { old: 1002, new: 1003 },
                  name: { old: "Old title", new: "Story 42" },
                  owner_ids: { adds: ["mem-bob"], removes: [] },
                  label_ids: { adds: [10], removes: [] },
                },
              },
            ],
            references: [{ id: 10, entity_type: "label", name: "bug" }],
          },
        ],
      });
      const api = yield* tracker;
      const detail = yield* api.getIssue({ ...TARGET, key: "sc-42" });

      expect(detail.key).toBe("42");
      expect(detail.scope).toBe("500");
      expect(detail.displayKey).toBe("sc-42");
      expect(detail.viewer).toBe("alice");
      expect(detail.states.map((s) => s.name)).toEqual(["Unstarted", "In Progress", "Completed"]);
      expect(detail.comments).toHaveLength(1);
      expect(detail.comments[0]?.body).toBe("Looks good");
      expect(detail.linkedPullRequests).toEqual([
        {
          repository: "acme/web",
          number: 19,
          title: "Fix login flow",
          url: "https://github.com/acme/web/pull/19",
          state: "open",
          isDraft: true,
          closesIssue: false,
        },
      ]);
      expect(detail.events.map((e) => [e.kind, e.detail])).toEqual([
        ["closed", "Completed"],
        ["renamed", "Story 42"],
        ["assigned", "bob"],
        ["labeled", "bug"],
      ]);
    }),
  );

  it.effect("prefers workflow IDs and member handles over conflicting display names", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeShortcut({
        "GET /workflows": () => [{ ...WORKFLOW_DESIGN, name: "500" }, WORKFLOW_ENG],
        "GET /members": () => [
          { ...MEMBER_ALICE, profile: { ...MEMBER_ALICE.profile, name: "Bob" } },
          MEMBER_BOB,
        ],
        "POST /stories": () => story(99),
      });
      const api = yield* tracker;
      yield* api.create!({
        ...TARGET,
        title: "New story",
        body: "",
        labels: [],
        assignees: ["bob"],
      });
      expect(requests.find((r) => r.method === "POST")?.body).toMatchObject({
        workflow_state_id: 1001,
        owner_ids: ["mem-bob"],
      });
    }),
  );

  it.effect("refuses an ambiguous display name before writing a story", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeShortcut({
        "GET /workflows": () => [WORKFLOW_ENG],
        "GET /members": () => [
          MEMBER_ALICE,
          { ...MEMBER_BOB, profile: { ...MEMBER_BOB.profile, name: "Alice Smith" } },
        ],
        "GET /stories/99": () => story(99),
        "PUT /stories/99": () => story(99),
      });
      const api = yield* tracker;
      const error = yield* Effect.flip(
        api.update!({ ...TARGET, key: "99", assignees: ["Alice Smith"] }),
      );
      expect(error.detail).toContain("Alice Smith");
      expect(requests.every((r) => r.method === "GET")).toBe(true);
    }),
  );

  it.effect("creates, comments, updates, and moves a story while guarding workflow ownership", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeShortcut({
        "GET /workflows": () => [WORKFLOW_ENG, WORKFLOW_DESIGN],
        "GET /members": () => [MEMBER_ALICE, MEMBER_BOB, MEMBER_DISABLED],
        "POST /stories": () => story(99),
        "GET /stories/99": () => story(99),
        "GET /stories/55": () => story(55, { workflow_id: 600, workflow_state_id: 2001 }),
        "POST /stories/99/comments": () => ({ id: 501 }),
        "PUT /stories/99": () => story(99),
      });
      const api = yield* tracker;

      const created = yield* api.create!({
        ...TARGET,
        title: "New story",
        body: "Details",
        labels: ["bug"],
        assignees: ["bob"],
      });
      expect(created).toEqual({
        key: "99",
        displayKey: "sc-99",
        url: "https://app.shortcut.com/acme/story/99",
      });
      expect(requests.find((r) => r.method === "POST" && r.path === "/stories")?.body).toEqual({
        name: "New story",
        description: "Details",
        workflow_state_id: 1001,
        owner_ids: ["mem-bob"],
        labels: [{ name: "bug" }],
      });

      yield* api.comment!({ ...TARGET, key: "99", body: "Ship it" });
      expect(requests.find((r) => r.path === "/stories/99/comments")?.body).toEqual({
        text: "Ship it",
      });

      yield* api.update!({ ...TARGET, key: "99", title: "Updated", assignees: ["alice"] });
      expect(requests.find((r) => r.method === "PUT" && r.path === "/stories/99")?.body).toEqual({
        name: "Updated",
        owner_ids: ["mem-alice"],
      });

      yield* api.setState!({ ...TARGET, key: "99", state: "Completed" });
      const putBodies = requests
        .filter((r) => r.method === "PUT" && r.path === "/stories/99")
        .map((r) => r.body);
      expect(putBodies.at(-1)).toEqual({ workflow_state_id: 1003 });

      const crossWorkflow = yield* Effect.flip(
        api.comment!({ ...TARGET, key: "55", body: "Wrong workflow" }),
      );
      expect(crossWorkflow.reason).toBe("failed");
      expect(crossWorkflow.detail).toContain("sc-55");
    }),
  );

  it.effect("keeps a story's deactivated owners but never assigns one anew", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeShortcut({
        "GET /workflows": () => [WORKFLOW_ENG],
        "GET /members": () => [MEMBER_ALICE, MEMBER_BOB, MEMBER_DISABLED],
        "GET /stories/98": () => story(98),
        "GET /stories/99": () => story(99, { owner_ids: ["mem-old", "mem-bob"] }),
        "PUT /stories/99": () => story(99),
      });
      const api = yield* tracker;

      yield* api.update!({ ...TARGET, key: "99", assignees: ["olduser", "bob", "mem-alice"] });
      yield* api.update!({ ...TARGET, key: "99", assignees: ["bob"] });
      expect(requests.filter((r) => r.method === "PUT").map((r) => r.body)).toEqual([
        { owner_ids: ["mem-old", "mem-bob", "mem-alice"] },
        { owner_ids: ["mem-bob"] },
      ]);

      const refused = [
        yield* Effect.flip(api.update!({ ...TARGET, key: "98", assignees: ["olduser"] })),
        yield* Effect.flip(
          api.create!({ ...TARGET, title: "New", body: "", labels: [], assignees: ["olduser"] }),
        ),
      ];
      for (const error of refused) expect(error.detail).toContain("not an active member");
    }),
  );

  it.effect("lists active labels and workspace assignees as candidates", () =>
    Effect.gen(function* () {
      const { tracker } = fakeShortcut({
        "GET /labels": () => [
          { id: 1, name: "bug", color: "#ff0000", description: "Defect", archived: false },
          { id: 2, name: "old", color: "#000000", description: null, archived: true },
        ],
        "GET /members": () => [MEMBER_ALICE, MEMBER_BOB, MEMBER_DISABLED],
      });
      const api = yield* tracker;
      const candidates = yield* api.listCandidates!(TARGET);
      expect(candidates.labels).toEqual([{ name: "bug", color: "#ff0000", description: "Defect" }]);
      expect(candidates.assignees.map((a) => a.login)).toEqual(["alice", "bob"]);
      expect(candidates.truncated).toBe(false);
    }),
  );

  it.effect("maps HTTP 401, 404, and 429 responses to typed IssueTrackerError reasons", () =>
    Effect.gen(function* () {
      const { tracker } = fakeShortcut({
        "GET /member": () =>
          new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }),
        "GET /stories/404": () =>
          new Response(JSON.stringify({ message: "Not found" }), { status: 404 }),
        "GET /stories/429": () =>
          new Response(JSON.stringify({ message: "Too many requests" }), {
            status: 429,
            headers: { "retry-after": "30" },
          }),
      });
      const api = yield* tracker;
      expect(
        (yield* Effect.flip(api.getViewer({ cwd: "/repo", host: "app.shortcut.com" }))).reason,
      ).toBe("unauthenticated");
      expect((yield* Effect.flip(api.getIssueLink!({ ...TARGET, key: "404" }))).reason).toBe(
        "not-found",
      );
      const rateLimited = yield* Effect.flip(api.getIssueLink!({ ...TARGET, key: "429" }));
      expect(rateLimited.reason).toBe("rate-limited");
      expect(rateLimited.retryAt).toBeTypeOf("number");
    }),
  );
});
