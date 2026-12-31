import { type IssueTrackerKind, normalizeIssueKey } from "@t3tools/contracts/issue";

interface Binding {
  readonly tracker: IssueTrackerKind;
  readonly scope: string;
  readonly standalone: boolean;
}

export function threadIssueHints(title: string, branch: string | null) {
  const hints = new Set<string>();
  for (const text of [title, branch ?? ""]) {
    for (const match of text.matchAll(
      /(?:^|[^a-z0-9])([a-z][a-z0-9_]*-[1-9]\d*|AB#[1-9]\d*|#[1-9]\d*)(?![a-z0-9])/gi,
    )) {
      const key = match[1]!.toUpperCase();
      if (
        key.startsWith("#") &&
        /(?:\b(?:pr|pull request|mr|merge request)\s*|[\w./-])$/i.test(
          text.slice(0, match.index + match[0].length - key.length),
        )
      )
        continue;
      hints.add(key);
    }
  }
  return hints;
}

function keyForBinding(hint: string, { tracker, scope, standalone }: Binding) {
  if (standalone) {
    const prefix = tracker === "shortcut" ? "SC" : scope.toUpperCase();
    return hint.startsWith(prefix + "-") ? normalizeIssueKey(tracker, hint) : null;
  }
  if (hint.startsWith("#")) return hint.slice(1);
  if (hint.startsWith("ISSUE-")) return hint.slice(6);
  if (tracker === "github" && hint.startsWith("GH-")) return hint.slice(3);
  if (tracker === "azure-devops" && hint.startsWith("AB#")) return hint.slice(3);
  return null;
}

export function matchThreadIssue<T extends Binding>(
  hints: ReadonlySet<string>,
  bindings: ReadonlyArray<T>,
) {
  let match: { binding: T; key: string } | undefined;
  for (const hint of hints) {
    for (const binding of bindings) {
      const { tracker } = binding;
      const key = keyForBinding(hint, binding);
      if (key === null) continue;
      // Shortcut story numbers span workflows. Resolve the actual workflow on the read.
      if (
        match &&
        (match.key !== key ||
          match.binding.tracker !== tracker ||
          (tracker !== "shortcut" && match.binding !== binding))
      )
        return null;
      match = { binding, key };
    }
  }
  return match ?? null;
}
