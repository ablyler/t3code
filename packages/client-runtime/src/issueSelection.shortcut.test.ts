import { describe, expect, it } from "@effect/vitest";
import { IssueTrackerKind } from "@t3tools/contracts/issue";

import {
  issueAssigneesAfterPicks,
  issueAssigneeSelection,
  matchingIssueAssignees,
} from "./issueSelection.ts";

const person = (login: string, id: string) => ({ login, name: null, avatarUrl: null, id });

describe("Shortcut owner picks", () => {
  it("lists deactivated owners so each can be removed without touching the others", () => {
    const [alice, bob] = [person("alice", "u1"), person("bob", "u2")];
    const detail = {
      tracker: IssueTrackerKind.make("shortcut"),
      assignees: [person("old1", "u8"), alice, person("old2", "u9")],
    };
    const listed = matchingIssueAssignees(detail, [alice, bob], [], "");
    expect(listed.map((candidate) => candidate.login)).toEqual(["old1", "old2", "alice", "bob"]);
    expect(
      matchingIssueAssignees(detail, [alice, bob], [], "old2").map((candidate) => candidate.login),
    ).toEqual(["old2"]);
    expect(matchingIssueAssignees(detail, null, [], "")).toEqual([]);

    const removed = issueAssigneeSelection(detail, new Map()).toggle(listed[0]!);
    expect(issueAssigneesAfterPicks(detail, removed)).toEqual(["alice", "old2"]);
    const swapped = issueAssigneeSelection(detail, removed).toggle(bob);
    expect(issueAssigneesAfterPicks(detail, swapped)).toEqual(["alice", "old2", "u2"]);
  });
});
