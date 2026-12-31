/**
 * Shortcut as an issue tracker. A scope is a Workflow id (`500`) and a story key is its numeric
 * id (`12345`), displayed as `sc-12345`. A workflow state is closed when its type is `done`.
 */
import * as Effect from "effect/Effect";
import {
  type IssueActor,
  type IssueCapabilities,
  type IssueComment,
  type IssueEvent,
  type IssueLinkedPullRequest,
  type IssueState,
  type IssueViewerPermissions,
  type StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts/issue";
import type {
  IssueInvolvementFilter,
  IssueTrackerError,
  StandaloneIssueTrackerApi,
  TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";

import { parseShortcutIssueUrl, SHORTCUT_HOST } from "../shared/issueUrl.ts";
import * as ShortcutApi from "./ShortcutApi.ts";

const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: ShortcutApi.KIND,
  displayName: "Shortcut",
  host: SHORTCUT_HOST,
  scopeNoun: "workflow",
  credential: {
    label: "API token",
    helpUrl: "https://app.shortcut.com/settings/account/api-tokens",
  },
};

const CAPABILITIES: IssueCapabilities = {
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
};

/** Everything granted: Shortcut's API reports no per-story permissions and refuses with a message. */
const VIEWER_PERMISSIONS: IssueViewerPermissions = {
  setState: true,
  comment: true,
  edit: true,
  labels: true,
  assignees: true,
};

const STATE_TYPE_ORDER = ["unstarted", "started", "done"];

function inWorkflowOrder(
  states: ReadonlyArray<ShortcutApi.ShortcutWorkflowState>,
): ReadonlyArray<ShortcutApi.ShortcutWorkflowState> {
  return states.toSorted(
    (a, b) =>
      STATE_TYPE_ORDER.indexOf(a.type) - STATE_TYPE_ORDER.indexOf(b.type) ||
      (a.position ?? 0) - (b.position ?? 0),
  );
}

function toState(state: ShortcutApi.ShortcutWorkflowState | undefined): IssueState {
  if (state === undefined) return { category: "open", name: "Unknown" };
  return state.type === "done"
    ? { category: "closed", name: state.name, closeReason: "completed" }
    : { category: "open", name: state.name };
}

function isActive(member: ShortcutApi.ShortcutMember): boolean {
  return member.disabled !== true && member.profile.deactivated !== true;
}

/** The one member an id, username or email names, or else everyone with that display name. */
function membersNamed(
  members: ReadonlyArray<ShortcutApi.ShortcutMember>,
  named: string,
): ReadonlyArray<ShortcutApi.ShortcutMember> {
  const direct =
    members.find((member) => member.id === named.trim()) ??
    members.find((member) => sameText(member.profile.mention_name, named)) ??
    members.find((member) => sameText(member.profile.email_address, named));
  return direct === undefined
    ? members.filter((member) => sameText(member.profile.name, named))
    : [direct];
}

function toActor(member: ShortcutApi.ShortcutMember): IssueActor {
  return {
    login: member.profile.mention_name || member.id,
    name: member.profile.name ?? null,
    avatarUrl: member.profile.display_icon?.url ?? null,
  };
}

function actorById(
  membersById: ReadonlyMap<string, ShortcutApi.ShortcutMember>,
  id: string | null | undefined,
): IssueActor | null {
  if (id == null) return null;
  const member = membersById.get(id);
  return member === undefined ? null : toActor(member);
}

function memberLabel(
  membersById: ReadonlyMap<string, ShortcutApi.ShortcutMember>,
  id: string,
): string {
  const member = membersById.get(id);
  return member?.profile.mention_name || member?.profile.name || id;
}

function displayKeyOf(id: number): string {
  return `sc-${id}`;
}

/** Accepts `12345` or `sc-12345` (case-insensitive). */
function parseStoryId(key: string): number | null {
  const match = /^(?:sc-)?([1-9]\d*)$/iu.exec(key.trim());
  if (match === null) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}

function toSummary(
  story: ShortcutApi.ShortcutStory,
  statesById: ReadonlyMap<number, ShortcutApi.ShortcutWorkflowState>,
  membersById: ReadonlyMap<string, ShortcutApi.ShortcutMember>,
  commentCount = story.comment_ids?.length ?? 0,
): TrackerIssueSummary {
  const state = toState(statesById.get(story.workflow_state_id));
  const assignees = (story.owner_ids ?? []).flatMap((id) => {
    const actor = actorById(membersById, id);
    return actor === null ? [] : [actor];
  });
  return {
    key: String(story.id),
    displayKey: displayKeyOf(story.id),
    title: story.name,
    url: story.app_url,
    author: actorById(membersById, story.requested_by_id),
    state,
    createdAt: story.created_at,
    updatedAt: story.updated_at ?? story.created_at,
    closedAt: state.category === "closed" ? (story.completed_at ?? null) : null,
    assignees,
    labels: (story.labels ?? []).map((label) => ({
      name: label.name,
      color: label.color ?? null,
    })),
    commentCount,
  };
}

function toComments(
  comments: ReadonlyArray<ShortcutApi.ShortcutComment>,
  membersById: ReadonlyMap<string, ShortcutApi.ShortcutMember>,
): IssueComment[] {
  return comments
    .filter((comment) => comment.deleted !== true)
    .map((comment) => ({
      id: String(comment.id),
      author: actorById(membersById, comment.author_id),
      body: comment.text ?? "",
      createdAt: comment.created_at,
      url: comment.app_url ?? null,
    }));
}

const PULL_REQUEST_URL =
  /^https:\/\/(?:github\.com\/([^/]+\/[^/]+)\/pull|gitlab\.com\/(.+?)\/-\/merge_requests)\/(\d+)\/?(?:[?#]|$)/u;

function toLinkedPullRequests(
  pullRequests: ReadonlyArray<ShortcutApi.ShortcutPullRequest>,
): IssueLinkedPullRequest[] {
  const seen = new Set<string>();
  return pullRequests.flatMap((pr) => {
    const url = pr.url?.trim();
    if (!url || seen.has(url)) return [];
    const match = PULL_REQUEST_URL.exec(url);
    if (match === null) return [];
    seen.add(url);
    const number = pr.number ?? Number(match[3]);
    if (!Number.isSafeInteger(number) || number <= 0) return [];
    return [
      {
        repository: match[1] ?? match[2]!,
        number,
        title: pr.title?.trim() || url,
        url,
        state: pr.merged === true ? "merged" : pr.closed === true ? "closed" : "open",
        isDraft: pr.draft === true,
        closesIssue: false,
      } as const,
    ];
  });
}

function toEvents(
  history: ReadonlyArray<ShortcutApi.ShortcutHistoryEntry>,
  statesById: ReadonlyMap<number, ShortcutApi.ShortcutWorkflowState>,
  membersById: ReadonlyMap<string, ShortcutApi.ShortcutMember>,
): IssueEvent[] {
  const events: IssueEvent[] = [];
  for (const entry of history) {
    const actor = actorById(membersById, entry.member_id);
    const refNames = new Map<string, string>();
    for (const ref of entry.references ?? []) {
      if (ref.name && (typeof ref.id === "number" || typeof ref.id === "string")) {
        refNames.set(`${ref.entity_type ?? ""}:${String(ref.id)}`, ref.name);
      }
    }
    const add = (kind: IssueEvent["kind"], detail: string | null, suffix: string) =>
      events.push({
        id: `${entry.id}:${suffix}`,
        kind,
        actor,
        createdAt: entry.changed_at,
        detail: detail?.trim() || null,
      });
    for (const [index, action] of (entry.actions ?? []).entries()) {
      if (action.entity_type !== "story" || action.changes === undefined) continue;
      const { changes } = action;
      if (changes.workflow_state_id !== undefined) {
        const oldId =
          typeof changes.workflow_state_id.old === "number"
            ? changes.workflow_state_id.old
            : undefined;
        const newId =
          typeof changes.workflow_state_id.new === "number"
            ? changes.workflow_state_id.new
            : undefined;
        if (newId !== undefined && newId !== oldId) {
          const oldState = oldId === undefined ? undefined : statesById.get(oldId);
          const newState = statesById.get(newId);
          const wasClosed = oldState?.type === "done";
          const isClosed = newState?.type === "done";
          const stateName =
            newState?.name ?? refNames.get(`workflow-state:${String(newId)}`) ?? null;
          add(
            isClosed && !wasClosed
              ? "closed"
              : wasClosed && !isClosed
                ? "reopened"
                : "state-changed",
            stateName,
            `state${index}`,
          );
        }
      }
      if (changes.name !== undefined && typeof changes.name.new === "string") {
        if (changes.name.new !== changes.name.old) {
          add("renamed", changes.name.new, `name${index}`);
        }
      }
      if (changes.owner_ids !== undefined) {
        for (const id of changes.owner_ids.removes ?? []) {
          if (typeof id === "string")
            add("unassigned", memberLabel(membersById, id), `owner-${id}`);
        }
        for (const id of changes.owner_ids.adds ?? []) {
          if (typeof id === "string") add("assigned", memberLabel(membersById, id), `owner+${id}`);
        }
      }
      if (changes.label_ids !== undefined) {
        for (const id of changes.label_ids.adds ?? []) {
          if (typeof id === "number" || typeof id === "string") {
            const name = refNames.get(`label:${String(id)}`);
            if (name !== undefined) add("labeled", name, `label+${String(id)}`);
          }
        }
        for (const id of changes.label_ids.removes ?? []) {
          if (typeof id === "number" || typeof id === "string") {
            const name = refNames.get(`label:${String(id)}`);
            if (name !== undefined) add("unlabeled", name, `label-${String(id)}`);
          }
        }
      }
    }
  }
  return events;
}

function quoteTerm(value: string): string {
  const escaped = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return /\s/u.test(escaped) ? `"${escaped}"` : escaped;
}

function involvementClause(input: IssueInvolvementFilter): string | null {
  switch (input.involvement) {
    case "assigned":
      return `owner:${quoteTerm(input.viewer)}`;
    case "authored":
      return `requester:${quoteTerm(input.viewer)}`;
    case "mentioned":
      return `follower:${quoteTerm(input.viewer)}`;
    case "all":
      return null;
  }
}

function buildStatesMap(workflows: ReadonlyArray<ShortcutApi.ShortcutWorkflow>) {
  const statesById = new Map<number, ShortcutApi.ShortcutWorkflowState>();
  const workflowsById = new Map<number, ShortcutApi.ShortcutWorkflow>();
  for (const workflow of workflows) {
    workflowsById.set(workflow.id, workflow);
    for (const state of workflow.states) {
      statesById.set(state.id, state);
    }
  }
  return { statesById, workflowsById };
}

function sameText(a: string | null | undefined, b: string): boolean {
  return a != null && a.trim().toLowerCase() === b.trim().toLowerCase();
}

function belongsToWorkflow(
  story: ShortcutApi.ShortcutStory,
  workflow: ShortcutApi.ShortcutWorkflow,
): boolean {
  if (story.workflow_id != null) return story.workflow_id === workflow.id;
  return workflow.states.some((state) => state.id === story.workflow_state_id);
}

function storyTime(story: ShortcutApi.ShortcutStory, sort: "created" | "updated") {
  return Date.parse(sort === "created" ? story.created_at : (story.updated_at ?? story.created_at));
}

export const make: Effect.Effect<StandaloneIssueTrackerApi, never, ShortcutApi.ShortcutApi> =
  Effect.gen(function* () {
    const shortcut = yield* ShortcutApi.ShortcutApi;

    const notFound = (operation: string) =>
      ShortcutApi.fail(
        operation,
        "not-found",
        "Shortcut has no story by that id, or this account cannot see it.",
      );

    const requireStoryId = (operation: string, key: string) => {
      const id = parseStoryId(key);
      return id === null ? Effect.fail(notFound(operation)) : Effect.succeed(id);
    };

    const findWorkflow = (
      operation: string,
      workflows: ReadonlyArray<ShortcutApi.ShortcutWorkflow>,
      scope: string,
    ): Effect.Effect<ShortcutApi.ShortcutWorkflow, IssueTrackerError> => {
      const trimmed = scope.trim();
      const byId = workflows.find((workflow) => String(workflow.id) === trimmed);
      if (byId !== undefined) return Effect.succeed(byId);
      const [found, duplicate] = workflows.filter((workflow) => sameText(workflow.name, trimmed));
      if (duplicate !== undefined) {
        return Effect.fail(
          ShortcutApi.fail(
            operation,
            "failed",
            `Multiple Shortcut workflows match "${scope}". Use a workflow ID.`,
          ),
        );
      }
      return found === undefined
        ? Effect.fail(
            ShortcutApi.fail(operation, "failed", `No Shortcut workflow matches "${scope}".`),
          )
        : Effect.succeed(found);
    };

    /** The story a write names, refused unless it sits in the bound workflow. */
    const requireWorkflowStory = Effect.fn("ShortcutIssueTracker.requireWorkflowStory")(function* (
      operation: string,
      input: { readonly scope: string; readonly key: string },
    ) {
      const id = yield* requireStoryId(operation, input.key);
      const [workflows, story] = yield* Effect.all([shortcut.workflows(), shortcut.getStory(id)], {
        concurrency: 2,
      });
      const workflow = yield* findWorkflow(operation, workflows, input.scope);
      if (!belongsToWorkflow(story, workflow)) {
        return yield* ShortcutApi.fail(
          operation,
          "failed",
          `${displayKeyOf(story.id)} does not belong to Shortcut workflow "${workflow.name}".`,
        );
      }
      return { workflow, story };
    });

    const resolveOwnerIds = Effect.fn("ShortcutIssueTracker.resolveOwnerIds")(function* (
      operation: string,
      assignees: ReadonlyArray<string>,
      currentOwnerIds: ReadonlyArray<string> = [],
    ): Effect.fn.Return<ReadonlyArray<string>, IssueTrackerError> {
      if (assignees.length === 0) return [];
      const allMembers = yield* shortcut.members();
      const active = allMembers.filter(isActive);
      // A write replaces every owner, so the ones a story keeps can include deactivated members.
      const kept = allMembers.filter(
        (member) => !isActive(member) && currentOwnerIds.includes(member.id),
      );
      const ids: string[] = [];
      for (const named of assignees) {
        const matches = membersNamed(active, named);
        const [match, duplicate] = matches.length > 0 ? matches : membersNamed(kept, named);
        if (duplicate !== undefined) {
          return yield* ShortcutApi.fail(
            operation,
            "failed",
            `Multiple Shortcut members match "${named}". Use a username or email address.`,
          );
        }
        if (match === undefined) {
          return yield* ShortcutApi.fail(
            operation,
            "failed",
            `"${named}" is not an active member of this Shortcut workspace.`,
          );
        }
        if (!ids.includes(match.id)) ids.push(match.id);
      }
      return ids;
    });

    const api: StandaloneIssueTrackerApi = {
      kind: ShortcutApi.KIND,
      capabilities: CAPABILITIES,
      standalone: DESCRIPTOR,
      workspaceScopedKeys: true,
      parseIssueUrl: parseShortcutIssueUrl,

      probeCredential: ({ token }) =>
        Effect.all([shortcut.member(token), shortcut.workflows(token)], { concurrency: 2 }).pipe(
          Effect.map(([me, workflows]) => ({
            account: me.name?.trim() || me.mention_name || me.id,
            workspace: me.workspace2?.url_slug,
            scopes: workflows.flatMap((workflow) =>
              workflow.name.trim() ? [{ key: String(workflow.id), name: workflow.name }] : [],
            ),
          })),
        ),

      getViewer: () => shortcut.member().pipe(Effect.map((me) => me.mention_name || me.id)),

      listIssues: Effect.fn("ShortcutIssueTracker.listIssues")(function* (input) {
        const refresh = input.refresh === true && input.cursor === undefined;
        const [workflows, members] = yield* Effect.all(
          [shortcut.workflows(undefined, refresh), shortcut.members(refresh)],
          {
            concurrency: 2,
          },
        );
        const workflow = yield* findWorkflow("listIssues", workflows, input.scope);
        const queryParts: string[] = [
          "!is:archived",
          ...(input.state === "closed" ? ["is:done"] : input.state === "open" ? ["!is:done"] : []),
        ];
        const involvement = involvementClause(input);
        if (involvement !== null) queryParts.push(involvement);
        if (input.assignee !== undefined) {
          queryParts.push(`owner:${quoteTerm(input.assignee)}`);
        }
        for (const label of input.labels ?? []) {
          queryParts.push(`label:${quoteTerm(label)}`);
        }
        if (input.query !== undefined) {
          const trimmed = input.query.trim();
          const scRef = /^(?:sc-|#)?([1-9]\d*)$/iu.exec(trimmed);
          queryParts.push(scRef !== null ? `id:${scRef[1]}` : trimmed);
        }
        const query = queryParts.join(" ");
        const stories = yield* shortcut.searchStories(query, refresh);
        const cursor = input.cursor?.match(/^(\d+):(\d+)$/u);
        const before = cursor ? Number(cursor[1]) : Infinity;
        const lastId = cursor ? Number(cursor[2]) : Infinity;
        const matched = stories
          .filter((story) => {
            if (!belongsToWorkflow(story, workflow)) return false;
            const time = storyTime(story, input.sort);
            return time < before || (time === before && story.id < lastId);
          })
          .toSorted((a, b) => storyTime(b, input.sort) - storyTime(a, input.sort) || b.id - a.id);
        const slice = matched.slice(0, input.limit);
        const last = slice.at(-1);
        const { statesById } = buildStatesMap(workflows);
        const membersById = new Map(members.map((member) => [member.id, member]));
        return {
          items: slice.map((story) => toSummary(story, statesById, membersById)),
          nextCursor:
            last && matched.length > slice.length
              ? `${storyTime(last, input.sort)}:${last.id}`
              : null,
        };
      }),

      getIssue: Effect.fn("ShortcutIssueTracker.getIssue")(function* (input) {
        const id = yield* requireStoryId("getIssue", input.key);
        const [story, workflows, members, history, me] = yield* Effect.all(
          [
            shortcut.getStory(id),
            shortcut.workflows(),
            shortcut.members(),
            shortcut.getStoryHistory(id).pipe(Effect.orElseSucceed(() => [])),
            shortcut.member().pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: 5 },
        );
        const { statesById, workflowsById } = buildStatesMap(workflows);
        const membersById = new Map(members.map((member) => [member.id, member]));
        const comments = toComments(story.comments ?? [], membersById);
        const workflow =
          story.workflow_id != null
            ? workflowsById.get(story.workflow_id)
            : workflows.find((candidate) => belongsToWorkflow(story, candidate));
        const states = workflow === undefined ? [] : inWorkflowOrder(workflow.states).map(toState);
        return {
          ...toSummary(story, statesById, membersById, comments.length),
          scope: workflow === undefined ? undefined : String(workflow.id),
          body: story.description ?? "",
          viewer: me === null ? null : me.mention_name || me.id,
          viewerPermissions: VIEWER_PERMISSIONS,
          states,
          comments,
          commentsCursor: null,
          events: toEvents(history, statesById, membersById),
          linkedPullRequests: toLinkedPullRequests(story.pull_requests ?? []),
        };
      }),

      getIssueLink: Effect.fn("ShortcutIssueTracker.getIssueLink")(function* (input) {
        const id = yield* requireStoryId("getIssueLink", input.key);
        const story = yield* shortcut.getStory(id);
        const workflowId =
          story.workflow_id ??
          (yield* shortcut.workflows()).find((workflow) => belongsToWorkflow(story, workflow))?.id;
        return {
          scope: workflowId == null ? undefined : String(workflowId),
          title: story.name,
          url: story.app_url,
          displayKey: displayKeyOf(story.id),
        };
      }),

      getComments: Effect.fn("ShortcutIssueTracker.getComments")(function* (input) {
        yield* requireStoryId("getComments", input.key);
        return { comments: [], nextCursor: null };
      }),

      create: Effect.fn("ShortcutIssueTracker.create")(function* (input) {
        const [workflows, ownerIds] = yield* Effect.all(
          [shortcut.workflows(), resolveOwnerIds("create", input.assignees)],
          { concurrency: 2 },
        );
        const workflow = yield* findWorkflow("create", workflows, input.scope);
        const defaultStateId = workflow.default_state_id ?? inWorkflowOrder(workflow.states)[0]?.id;
        if (defaultStateId === undefined) {
          return yield* ShortcutApi.fail(
            "create",
            "failed",
            `Shortcut workflow "${workflow.name}" has no state to create a story in.`,
          );
        }
        const labels = input.labels
          .map((name) => name.trim())
          .filter((name) => name.length > 0)
          .map((name) => ({ name }));
        const created = yield* shortcut.createStory({
          name: input.title,
          description: input.body,
          workflow_state_id: defaultStateId,
          ...(ownerIds.length === 0 ? {} : { owner_ids: ownerIds }),
          ...(labels.length === 0 ? {} : { labels }),
        });
        return {
          key: String(created.id),
          displayKey: displayKeyOf(created.id),
          url: created.app_url,
        };
      }),

      comment: Effect.fn("ShortcutIssueTracker.comment")(function* (input) {
        const { story } = yield* requireWorkflowStory("comment", input);
        yield* shortcut.createComment(story.id, input.body);
      }),

      update: Effect.fn("ShortcutIssueTracker.update")(function* (input) {
        const { story } = yield* requireWorkflowStory("update", input);
        const ownerIds =
          input.assignees === undefined
            ? undefined
            : yield* resolveOwnerIds("update", input.assignees, story.owner_ids ?? []);
        const labels =
          input.labels === undefined
            ? undefined
            : input.labels
                .map((name) => name.trim())
                .filter((name) => name.length > 0)
                .map((name) => ({ name }));
        yield* shortcut.updateStory(story.id, {
          ...(input.title === undefined ? {} : { name: input.title }),
          ...(input.body === undefined ? {} : { description: input.body }),
          ...(ownerIds === undefined ? {} : { owner_ids: ownerIds }),
          ...(labels === undefined ? {} : { labels }),
        });
      }),

      setState: Effect.fn("ShortcutIssueTracker.setState")(function* (input) {
        const { workflow, story } = yield* requireWorkflowStory("setState", input);
        const wanted = workflow.states.find((state) => state.name === input.state);
        if (wanted === undefined) {
          return yield* ShortcutApi.fail(
            "setState",
            "failed",
            `This story's workflow has no "${input.state}" state.`,
          );
        }
        if (wanted.id === story.workflow_state_id) return;
        yield* shortcut.updateStory(story.id, { workflow_state_id: wanted.id });
      }),

      listCandidates: Effect.fn("ShortcutIssueTracker.listCandidates")(function* () {
        const [allLabels, allMembers] = yield* Effect.all([shortcut.labels(), shortcut.members()], {
          concurrency: 2,
        });
        const assignees = allMembers.filter(isActive).map((member) => ({
          ...toActor(member),
          id: member.id,
        }));
        const labels = allLabels
          .filter((label) => label.archived !== true && label.name.trim().length > 0)
          .map((label) => ({
            name: label.name,
            color: label.color ?? null,
            description: label.description ?? null,
          }));
        return {
          labels,
          assignees,
          truncated: false,
        };
      }),
    };

    return api;
  });
