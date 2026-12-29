import { IssueTrackerKind } from "@t3tools/contracts/issue";

export const SHORTCUT_KIND = IssueTrackerKind.make("shortcut");
export const SHORTCUT_HOST = "app.shortcut.com";

/**
 * `https://app.shortcut.com/<workspace>/story/<id>[/<slug>]`, keeping the workspace.
 * Story URLs do not name a team, so `scope` carries the workspace slug until a team binding resolves it.
 */
export function parseShortcutIssueUrl(url: URL) {
  if (url.protocol !== "https:" || url.host.toLowerCase() !== SHORTCUT_HOST) return null;
  const [, workspace, resource, rawId] = url.pathname.split("/");
  if (!workspace || resource !== "story" || rawId === undefined) return null;
  const id = /^[1-9]\d*$/.exec(rawId)?.[0];
  return id === undefined ? null : { host: SHORTCUT_HOST, workspace, scope: workspace, key: id };
}
