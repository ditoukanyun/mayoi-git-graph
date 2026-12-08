import { loadRepoGraph, type CommitNode, type DiscoveredRepo, type LoadGraphOptions, type RepoGraphData } from "./git";

export interface RepositoryCommit {
  commit: CommitNode;
  repo: DiscoveredRepo;
}

export interface CommitTimeline {
  commits: CommitNode[];
  entries: RepositoryCommit[];
  repositories: RepoGraphData[];
  single: RepoGraphData | undefined;
  merged: boolean;
  headHashes: Set<string>;
  issues: string[];
  commitCount: number | null;
  hasMore: boolean;
}

export function repositoryCommitKey(root: string, hash: string): string {
  return JSON.stringify([root, hash]);
}

export async function loadCommitTimeline(
  selection: DiscoveredRepo[],
  options: Omit<LoadGraphOptions, "repoRoot" | "allowMissingBranch">
): Promise<CommitTimeline> {
  const loaded = new Map<string, RepoGraphData>();
  const failures = new Map<string, string>();
  const pending = selection.values();
  const merged = selection.length > 1;
  await Promise.all(Array.from({ length: Math.min(4, selection.length) }, async () => {
    for (const repo of pending) {
      try {
        const data = await loadRepoGraph({ ...options, repoRoot: repo.root, allowMissingBranch: merged });
        if (data.error) failures.set(repo.root, data.error);
        else loaded.set(repo.root, data);
      } catch (err) {
        failures.set(repo.root, err instanceof Error ? err.message : String(err));
      }
    }
  }));

  const repositories: RepoGraphData[] = [];
  const streams: { repo: DiscoveredRepo; commits: CommitNode[]; index: number }[] = [];
  const issues: string[] = [];
  const headHashes = new Set<string>();
  let totalLoaded = 0;
  let totalCount = 0;
  let countKnown = failures.size === 0;
  for (const repo of selection) {
    const data = loaded.get(repo.root);
    if (!data) {
      issues.push(`${repo.label}: ${failures.get(repo.root)}`);
      continue;
    }
    repositories.push(data);
    streams.push({ repo, commits: data.commits, index: 0 });
    totalLoaded += data.commits.length;
    totalCount += data.commitCount ?? 0;
    countKnown &&= data.commitCount !== null;
    if (data.headHash && merged) headHashes.add(repositoryCommitKey(repo.root, data.headHash));
  }

  const commits: CommitNode[] = [];
  const entries: RepositoryCommit[] = [];
  // Compare the next row from each git log so parents retain Git's ordering.
  while (entries.length < options.limit && entries.length < totalLoaded) {
    let next: (typeof streams)[number] | undefined;
    for (const stream of streams) {
      const candidate = stream.commits[stream.index];
      if (candidate && (!next || candidate.committerDate > next.commits[next.index].committerDate)) next = stream;
    }
    if (!next) break;
    const commit = next.commits[next.index++];
    entries.push({ commit, repo: next.repo });
    commits.push(merged ? {
      ...commit,
      hash: repositoryCommitKey(next.repo.root, commit.hash),
      parents: commit.parents.map((parent) => repositoryCommitKey(next.repo.root, parent)),
    } : commit);
  }

  return {
    commits,
    entries,
    repositories,
    single: merged ? undefined : repositories[0],
    merged,
    headHashes,
    issues,
    commitCount: countKnown ? totalCount : null,
    hasMore: totalLoaded > commits.length || repositories.some((repo) => repo.hasMore),
  };
}
