/**
 * Shortcut's REST API (v3), signed with the API token saved in Settings via the `Shortcut-Token`
 * header. Shortcut writes its refusals for people, so they pass through.
 */
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { IssueTrackerError } from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { SHORTCUT_KIND } from "../shared/issueUrl.ts";

export const KIND = SHORTCUT_KIND;
const DEFAULT_API_URL = "https://api.app.shortcut.com/api/v3";
const REQUEST_TIMEOUT = "30 seconds";

const ShortcutApiConfig = Config.all({
  apiUrl: Config.String("T3CODE_SHORTCUT_API_URL").pipe(Config.withDefault(DEFAULT_API_URL)),
});

const MemberInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  mention_name: Schema.String,
  workspace2: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        url_slug: Schema.String,
        name: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
export type ShortcutMemberInfo = typeof MemberInfo.Type;

const DisplayIcon = Schema.Struct({
  url: Schema.optional(Schema.NullOr(Schema.String)),
});

const Member = Schema.Struct({
  id: Schema.String,
  disabled: Schema.optional(Schema.Boolean),
  profile: Schema.Struct({
    name: Schema.optional(Schema.NullOr(Schema.String)),
    mention_name: Schema.String,
    email_address: Schema.optional(Schema.NullOr(Schema.String)),
    deactivated: Schema.optional(Schema.Boolean),
    is_owner: Schema.optional(Schema.Boolean),
    display_icon: Schema.optional(Schema.NullOr(DisplayIcon)),
  }),
});
export type ShortcutMember = typeof Member.Type;

const WorkflowState = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  type: Schema.String,
  position: Schema.optional(Schema.Number),
});
export type ShortcutWorkflowState = typeof WorkflowState.Type;

const Workflow = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  default_state_id: Schema.optional(Schema.NullOr(Schema.Number)),
  states: Schema.Array(WorkflowState),
});
export type ShortcutWorkflow = typeof Workflow.Type;

const Label = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  color: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  archived: Schema.optional(Schema.Boolean),
});
export type ShortcutLabel = typeof Label.Type;

const Comment = Schema.Struct({
  id: Schema.Number,
  text: Schema.optional(Schema.NullOr(Schema.String)),
  author_id: Schema.optional(Schema.NullOr(Schema.String)),
  created_at: Schema.String,
  app_url: Schema.optional(Schema.NullOr(Schema.String)),
  deleted: Schema.optional(Schema.Boolean),
});
export type ShortcutComment = typeof Comment.Type;

const PullRequest = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.Number)),
  number: Schema.optional(Schema.NullOr(Schema.Number)),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  closed: Schema.optional(Schema.Boolean),
  merged: Schema.optional(Schema.Boolean),
  draft: Schema.optional(Schema.Boolean),
});
export type ShortcutPullRequest = typeof PullRequest.Type;

const Story = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  app_url: Schema.String,
  workflow_id: Schema.optional(Schema.NullOr(Schema.Number)),
  workflow_state_id: Schema.Number,
  group_id: Schema.optional(Schema.NullOr(Schema.String)),
  requested_by_id: Schema.optional(Schema.NullOr(Schema.String)),
  owner_ids: Schema.optional(Schema.Array(Schema.String)),
  labels: Schema.optional(Schema.Array(Label)),
  created_at: Schema.String,
  updated_at: Schema.optional(Schema.NullOr(Schema.String)),
  completed_at: Schema.optional(Schema.NullOr(Schema.String)),
  completed: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
  comments: Schema.optional(Schema.Array(Comment)),
  comment_ids: Schema.optional(Schema.Array(Schema.Number)),
  pull_requests: Schema.optional(Schema.Array(PullRequest)),
  stats: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        num_related_documents: Schema.optional(Schema.Number),
      }),
    ),
  ),
});
export type ShortcutStory = typeof Story.Type;

const HistoryChangeScalar = Schema.Struct({
  old: Schema.optional(Schema.Unknown),
  new: Schema.optional(Schema.Unknown),
});

const HistoryChangeList = Schema.Struct({
  adds: Schema.optional(Schema.Array(Schema.Unknown)),
  removes: Schema.optional(Schema.Array(Schema.Unknown)),
});

const HistoryAction = Schema.Struct({
  id: Schema.optional(Schema.Unknown),
  entity_type: Schema.optional(Schema.String),
  action: Schema.optional(Schema.String),
  changes: Schema.optional(
    Schema.Struct({
      workflow_state_id: Schema.optional(HistoryChangeScalar),
      name: Schema.optional(HistoryChangeScalar),
      owner_ids: Schema.optional(HistoryChangeList),
      label_ids: Schema.optional(HistoryChangeList),
    }),
  ),
});

const HistoryReference = Schema.Struct({
  id: Schema.Unknown,
  entity_type: Schema.optional(Schema.String),
  name: Schema.optional(Schema.NullOr(Schema.String)),
});

const HistoryEntry = Schema.Struct({
  id: Schema.String,
  changed_at: Schema.String,
  member_id: Schema.optional(Schema.NullOr(Schema.String)),
  actions: Schema.optional(Schema.Array(HistoryAction)),
  references: Schema.optional(Schema.Array(HistoryReference)),
});
export type ShortcutHistoryEntry = typeof HistoryEntry.Type;

const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.optional(Schema.NullOr(Schema.String)),
    errors: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
  }),
);
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

export const fail = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  extra: { readonly retryAt?: number | undefined; readonly cause?: unknown } = {},
) =>
  new IssueTrackerError({
    tracker: KIND,
    operation,
    reason,
    detail,
    ...(extra.retryAt === undefined ? {} : { retryAt: extra.retryAt }),
    ...(extra.cause === undefined ? {} : { cause: extra.cause }),
  });

function retryAt(value: string | undefined, now: number): number | undefined {
  const seconds = /^\d+$/u.test(value?.trim() ?? "") ? Number(value) : Number.NaN;
  return Number.isSafeInteger(seconds) ? now + seconds * 1_000 : undefined;
}

/** Shortcut's search `next` field is either a relative path with `?next=<token>` or a raw token. */
function parseNextCursor(next: string | null | undefined): string | null {
  if (!next) return null;
  if (next.startsWith("/") || next.startsWith("http://") || next.startsWith("https://")) {
    const parsed = URL.parse(next, "https://api.app.shortcut.com");
    const token = parsed?.searchParams.get("next");
    return token && token.length > 0 ? token : null;
  }
  return next;
}

class SearchKey extends Data.Class<{ token: Redacted.Redacted<string>; query: string }> {}

type Query = Readonly<Record<string, string | number | undefined>>;

export class ShortcutApi extends Context.Service<
  ShortcutApi,
  {
    /** Takes the token so it can vet a new credential before it is stored. */
    readonly member: (token?: string) => Effect.Effect<ShortcutMemberInfo, IssueTrackerError>;
    readonly workflows: (
      token?: string,
      refresh?: boolean,
    ) => Effect.Effect<ReadonlyArray<ShortcutWorkflow>, IssueTrackerError>;
    readonly members: (
      refresh?: boolean,
    ) => Effect.Effect<ReadonlyArray<ShortcutMember>, IssueTrackerError>;
    readonly labels: () => Effect.Effect<ReadonlyArray<ShortcutLabel>, IssueTrackerError>;
    readonly searchStories: (
      query: string,
      refresh?: boolean,
    ) => Effect.Effect<ReadonlyArray<ShortcutStory>, IssueTrackerError>;
    readonly getStory: (id: number) => Effect.Effect<ShortcutStory, IssueTrackerError>;
    readonly getStoryHistory: (
      id: number,
    ) => Effect.Effect<ReadonlyArray<ShortcutHistoryEntry>, IssueTrackerError>;
    readonly createStory: (
      body: Record<string, unknown>,
    ) => Effect.Effect<ShortcutStory, IssueTrackerError>;
    readonly updateStory: (
      id: number,
      body: Record<string, unknown>,
    ) => Effect.Effect<ShortcutStory, IssueTrackerError>;
    readonly createComment: (id: number, text: string) => Effect.Effect<void, IssueTrackerError>;
  }
>()("@t3tools/issue-tracker-shortcut/server/ShortcutApi") {}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;
  const { apiUrl } = yield* ShortcutApiConfig.pipe(
    Effect.orElseSucceed(() => ({ apiUrl: DEFAULT_API_URL })),
  );
  const baseUrl = apiUrl.replace(/\/+$/u, "");

  const storedToken = (operation: string) =>
    host.credentials.get(KIND).pipe(
      Effect.flatMap(
        Effect.fromOption(() =>
          fail(operation, "unauthenticated", "Shortcut is not connected on this server."),
        ),
      ),
      Effect.map((credential) => credential.token),
    );

  const refusal = Effect.fn("ShortcutApi.refusal")(function* (
    operation: string,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.fn.Return<never, IssueTrackerError> {
    const now = yield* Clock.currentTimeMillis;
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const said = Option.match(decodeErrorBody(body), {
      onNone: () => undefined,
      onSome: (error) => {
        if (error.message && error.message.trim().length > 0) return error.message.trim();
        const first = Object.values(error.errors ?? {}).find(
          (value): value is string => typeof value === "string" && value.trim().length > 0,
        );
        return first?.trim();
      },
    });
    if (response.status === 429) {
      return yield* fail(operation, "rate-limited", "Shortcut's rate limit was reached.", {
        retryAt: retryAt(response.headers["retry-after"], now),
      });
    }
    if (response.status === 401) {
      return yield* fail(operation, "unauthenticated", "Shortcut rejected the API token.");
    }
    if (response.status === 404) {
      return yield* fail(operation, "not-found", said ?? "Shortcut has nothing at that address.");
    }
    return yield* fail(
      operation,
      "failed",
      said ??
        (response.status === 403
          ? "This Shortcut account is not allowed to do that."
          : `Shortcut returned HTTP ${response.status}.`),
    );
  });

  const send = Effect.fn("ShortcutApi.send")(function* <S extends Schema.Top>(
    operation: string,
    schema: S,
    request: {
      readonly method: "GET" | "POST" | "PUT";
      readonly path: string;
      readonly query?: Query;
      readonly body?: unknown;
      readonly token?: string | undefined;
    },
  ): Effect.fn.Return<S["Type"], IssueTrackerError, S["DecodingServices"]> {
    yield* Effect.annotateCurrentSpan({ "shortcut.operation": operation });
    const token = request.token === undefined ? yield* storedToken(operation) : request.token;
    const base = HttpClientRequest.make(request.method)(`${baseUrl}${request.path}`, {
      urlParams: Object.entries(request.query ?? {}).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, String(value)] as const],
      ),
    }).pipe(HttpClientRequest.acceptJson, HttpClientRequest.setHeader("Shortcut-Token", token));
    const unreachable = (cause: unknown) =>
      fail(operation, "failed", "Shortcut could not be reached.", { cause });
    return yield* Effect.gen(function* () {
      const response = yield* httpClient
        .execute(
          request.body === undefined
            ? base
            : base.pipe(HttpClientRequest.bodyJsonUnsafe(request.body)),
        )
        .pipe(Effect.mapError(unreachable));
      if (response.status < 200 || response.status >= 300) {
        return yield* refusal(operation, response);
      }
      if (response.status === 204) return undefined as S["Type"];
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((cause) =>
          fail(operation, "failed", "Shortcut returned an unexpected body.", { cause }),
        ),
      );
    }).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((error) => (Cause.isTimeoutError(error) ? unreachable(error) : error)),
    );
  });

  const metadata = Effect.fn("ShortcutApi.metadata")(function* <A>(
    operation: string,
    read: (token: string) => Effect.Effect<A, IssueTrackerError>,
  ) {
    const cache = yield* Cache.makeWith(
      (token: Redacted.Redacted<string>) => read(Redacted.value(token)),
      {
        capacity: 16,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
      },
    );
    // Settings probes must always verify the supplied token against Shortcut.
    return (token?: string, refresh = false) =>
      token !== undefined
        ? read(token)
        : storedToken(operation).pipe(
            Effect.flatMap((value) => {
              const key = Redacted.make(value);
              return refresh
                ? Cache.invalidate(cache, key).pipe(Effect.andThen(Cache.get(cache, key)))
                : Cache.get(cache, key);
            }),
          );
  });

  const member = yield* metadata("member", (token) =>
    send("member", MemberInfo, { method: "GET", path: "/member", token }),
  );
  const workflows = yield* metadata("workflows", (token) =>
    send("workflows", Schema.Array(Workflow), { method: "GET", path: "/workflows", token }),
  );
  const members = yield* metadata("members", (token) =>
    send("members", Schema.Array(Member), { method: "GET", path: "/members", token }),
  );

  const labels: ShortcutApi["Service"]["labels"] = () =>
    send("labels", Schema.Array(Label), { method: "GET", path: "/labels" });

  // Shortcut caps a search at 1,000 ranked results. Sort and filter one shared slim
  // result set before slicing it into T3 pages, even when several workflows share it.
  const searches = yield* Cache.makeWith(
    Effect.fn("ShortcutApi.searchWindow")(function* ({ token, query }: SearchKey) {
      const stories = new Map<number, ShortcutStory>();
      const seen = new Set<string>();
      let next: string | undefined;
      for (let page = 0; page < 4; page++) {
        const result = yield* send(
          "searchStories",
          Schema.Struct({
            data: Schema.Array(Story),
            next: Schema.optional(Schema.NullOr(Schema.String)),
          }),
          {
            method: "GET",
            path: "/search/stories",
            token: Redacted.value(token),
            query: { query, detail: "slim", page_size: 250, next },
          },
        );
        for (const story of result.data) stories.set(story.id, story);
        const cursor = parseNextCursor(result.next);
        if (cursor === null || seen.has(cursor)) break;
        seen.add(cursor);
        next = cursor;
      }
      return [...stories.values()];
    }),
    {
      capacity: 12,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.seconds(30) : Duration.zero),
    },
  );
  const searchStories = Effect.fn("ShortcutApi.searchStories")(function* (
    query: string,
    refresh = false,
  ) {
    const token = yield* storedToken("searchStories");
    const key = new SearchKey({ token: Redacted.make(token), query });
    if (refresh) yield* Cache.invalidate(searches, key);
    return yield* Cache.get(searches, key);
  });

  const getStory: ShortcutApi["Service"]["getStory"] = (id) =>
    send("getStory", Story, { method: "GET", path: `/stories/${id}` });

  const getStoryHistory: ShortcutApi["Service"]["getStoryHistory"] = (id) =>
    send("getStoryHistory", Schema.Array(HistoryEntry), {
      method: "GET",
      path: `/stories/${id}/history`,
    });

  const createStory: ShortcutApi["Service"]["createStory"] = (body) =>
    send("createStory", Story, { method: "POST", path: "/stories", body }).pipe(
      Effect.tap(() => Cache.invalidateAll(searches)),
    );

  const updateStory: ShortcutApi["Service"]["updateStory"] = (id, body) =>
    send("updateStory", Story, { method: "PUT", path: `/stories/${id}`, body }).pipe(
      Effect.tap(() => Cache.invalidateAll(searches)),
    );

  const createComment: ShortcutApi["Service"]["createComment"] = (id, text) =>
    send("createComment", Schema.Unknown, {
      method: "POST",
      path: `/stories/${id}/comments`,
      body: { text },
    }).pipe(Effect.andThen(Cache.invalidateAll(searches)));

  return ShortcutApi.of({
    member,
    workflows,
    members: Effect.fn("ShortcutApi.members")((refresh?: boolean) => members(undefined, refresh)),
    labels,
    searchStories,
    getStory,
    getStoryHistory,
    createStory,
    updateStory,
    createComment,
  });
});
