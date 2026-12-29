import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { IssueTrackerConnectionList } from "@t3tools/contracts/issue";
import { SHORTCUT_HOST, SHORTCUT_KIND } from "@t3tools/issue-tracker-shortcut/shared/issueUrl";

const SHORTCUT_STORY = /(?<![\p{L}\p{N}_./\\@-])sc-([1-9]\d*)(?![\p{L}\p{N}_/@-]|\.\w)/iu;
const SHORTCUT_STORIES = new RegExp(SHORTCUT_STORY, "giu");

export function mayContainShortcutStory(text: string) {
  return SHORTCUT_STORY.test(text);
}

export function shortcutStoryBase(projectId: ProjectId, trackers: IssueTrackerConnectionList) {
  const added = trackers.accountBindings?.[projectId];
  if (added && trackers.bindings[projectId]) return null;
  const binding = added ?? trackers.bindings[projectId];
  if (binding?.tracker !== SHORTCUT_KIND) return null;
  const connections = binding.accountId === undefined ? trackers.trackers : trackers.accounts;
  const matches = connections?.filter(
    (connection) =>
      connection.tracker === SHORTCUT_KIND && connection.accountId === binding.accountId,
  );
  if (matches?.length !== 1) return null;
  const connection = matches[0]!;
  const workspace = connection.workspace;
  if (!connection.connected || !connection.account || !workspace || !/^[\w-]+$/.test(workspace))
    return null;
  return `https://${SHORTCUT_HOST}/${workspace}/story/`;
}

export function shortcutStoryReferences(text: string, base: string) {
  return Array.from(text.matchAll(SHORTCUT_STORIES), (match) => ({
    index: match.index,
    text: match[0],
    label: match[0],
    url: base + match[1],
  }));
}
