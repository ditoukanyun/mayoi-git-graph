import { platform, process as hostProcess, workspace } from "mayoi";

export interface DiscoveredRepo {
  root: string;
  name: string;
  relativePath: string;
  label: string;
}

export type RefKind = "head" | "local" | "remote" | "tag" | "stash";

export interface RefBadge {
  name: string;
  kind: RefKind;
}

export interface CommitNode {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorDate: number;
  committerDate: number;
  subject: string;
  refs: RefBadge[];
}

export interface UncommittedFile {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
}

export interface UncommittedSummary {
  staged: number;
  unstaged: number;
  untracked: number;
  total: number;
  files: UncommittedFile[];
}

export interface RepoGraphData {
  root: string;
  repoName: string;
  headBranch: string;
  headHash: string;
  branches: string[];
  remoteBranches: string[];
  commits: CommitNode[];
  commitCount: number | null;
  hasMore: boolean;
  uncommitted: UncommittedSummary;
  error?: string;
}

export interface CommitFileChange {
  status: string;
  path: string;
  oldPath?: string;
  additions: number | null;
  deletions: number | null;
}

export interface CommitDetails {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorDate: number;
  committerName: string;
  committerEmail: string;
  committerDate: number;
  subject: string;
  body: string;
  files: CommitFileChange[];
}

export interface LoadGraphOptions {
  repoRoot?: string;
  branch: string;
  search: string;
  limit: number;
  skip: number;
  showRemoteBranches: boolean;
  showTags: boolean;
  allowMissingBranch?: boolean;
}

export type ResetMode = "soft" | "mixed" | "hard";

const RECORD_SEP = "\x1e";
const FIELD_SEP = "\x1f";
const MAX_DISCOVERED_REPOS = 200;
const REPO_CHECK_CONCURRENCY = 8;
const PRUNE_DIRS = [
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "Pods",
  "DerivedData",
  ".gradle",
];

export async function runGit(args: string[], cwd?: string, timeout = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return hostProcess.run("git", ["-c", "core.quotepath=false", ...args], { cwd, timeout });
}

function stripTrailingSlash(p: string): string {
  if (p === "/" || /^[A-Za-z]:[\\/]?$/.test(p)) return p;
  return p.replace(/[\\/]+$/, "");
}

function stripRemotePrefix(p: string): string {
  return p.replace(/^\/(?:ssh|wsl):[^/]+/, "");
}

function normalizePathForCompare(p: string): string {
  return stripTrailingSlash(p.replace(/\\/g, "/"));
}

function computeRelativePath(workspaceRoot: string, repoRoot: string): string {
  const normWs = normalizePathForCompare(stripRemotePrefix(workspaceRoot));
  const normRepo = normalizePathForCompare(stripRemotePrefix(repoRoot));
  if (normRepo === normWs) return ".";
  if (normRepo.startsWith(`${normWs}/`)) {
    return normRepo.slice(normWs.length + 1);
  }
  return ".";
}

export function parseFindGitOutput(stdout: string): string[] {
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    let line = rawLine.trim().replace(/\\/g, "/");
    if (!line) continue;
    if (line.startsWith("./")) line = line.slice(2);
    let relDir: string | null = null;
    if (line === ".git") {
      relDir = "";
    } else if (line.endsWith("/.git")) {
      relDir = line.slice(0, -5);
    }
    if (relDir !== null && !seen.has(relDir)) {
      seen.add(relDir);
      dirs.push(relDir);
    }
  }
  return dirs;
}

export interface RawRepoCandidate {
  root: string;
  relativePath?: string;
}

export function finalizeDiscoveredRepos(
  workspaceRoot: string,
  repoRoots: (string | RawRepoCandidate)[]
): DiscoveredRepo[] {
  const seen = new Set<string>();
  const raw: { root: string; name: string; relativePath: string }[] = [];

  for (const item of repoRoots) {
    const rootRaw = typeof item === "string" ? item : item.root;
    const hint = typeof item === "string" ? undefined : item.relativePath;
    const clean = stripTrailingSlash(rootRaw.trim());
    if (!clean) continue;
    const key = normalizePathForCompare(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    raw.push({
      root: clean,
      name: repoBaseName(clean),
      relativePath: hint || computeRelativePath(workspaceRoot, clean),
    });
  }

  raw.sort((a, b) => {
    const aIsRoot = a.relativePath === ".";
    const bIsRoot = b.relativePath === ".";
    if (aIsRoot !== bIsRoot) return aIsRoot ? -1 : 1;
    const cmp = a.relativePath.localeCompare(b.relativePath, undefined, { sensitivity: "base" });
    return cmp !== 0 ? cmp : a.root.localeCompare(b.root);
  });

  const nameCounts = new Map<string, number>();
  for (const r of raw) {
    nameCounts.set(r.name, (nameCounts.get(r.name) || 0) + 1);
  }

  const initialLabels = raw.map((r) => {
    if ((nameCounts.get(r.name) || 0) === 1) return r.name;
    return r.relativePath === "." ? `${r.name} (.)` : r.relativePath;
  });

  const labelCounts = new Map<string, number>();
  for (const l of initialLabels) {
    labelCounts.set(l, (labelCounts.get(l) || 0) + 1);
  }

  return raw.map((r, i) => {
    const base = initialLabels[i];
    const label = (labelCounts.get(base) || 0) > 1 ? `${base} (${r.root})` : base;
    return { ...r, label };
  });
}

async function resolveRepoAt(dir: string): Promise<string | null> {
  const res = await runGit(["rev-parse", "--show-toplevel"], dir, 10000);
  if (res.code !== 0) return null;
  const top = res.stdout.trim();
  return top || dir;
}

async function findCandidateRepoDirs(workspaceRoot: string, maxDepth: number, isRemote: boolean): Promise<string[]> {
  if (!isRemote && platform === "windows") {
    const skipList = PRUNE_DIRS.map((d) => `'${d}'`).join(",");
    const psScript = [
      `$skip = @(${skipList})`,
      "function Walk($dir, $rel, $depth) {",
      "  if (Test-Path (Join-Path $dir '.git')) { if ($rel) { Write-Output \"$rel/.git\" } else { Write-Output '.git' } }",
      "  if ($depth -le 0) { return }",
      "  Get-ChildItem -LiteralPath $dir -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object {",
      "    if ($_.Name -eq '.git' -or $skip -contains $_.Name) { return }",
      "    $nextRel = if ($rel) { \"$rel/$($_.Name)\" } else { $_.Name }",
      "    Walk $_.FullName $nextRel ($depth - 1)",
      "  }",
      "}",
      `Walk '.' '' ${maxDepth}`,
    ].join("; ");
    const res = await hostProcess.run("powershell", ["-NoProfile", "-Command", psScript], {
      cwd: workspaceRoot,
      timeout: 15000,
    });
    return res.stdout.trim() ? parseFindGitOutput(res.stdout) : [];
  }

  const pruneExpr: string[] = [];
  for (let i = 0; i < PRUNE_DIRS.length; i++) {
    if (i > 0) pruneExpr.push("-o");
    pruneExpr.push("-name", PRUNE_DIRS[i]);
  }
  const args = [
    ".",
    "-maxdepth",
    String(maxDepth + 1),
    "(",
    ...pruneExpr,
    ")",
    "-prune",
    "-o",
    "-name",
    ".git",
    "(",
    "-type",
    "d",
    "-o",
    "-type",
    "f",
    ")",
    "-print",
    "-prune",
  ];
  const res = await hostProcess.run("find", args, { cwd: workspaceRoot, timeout: 15000 });
  return res.stdout.trim() ? parseFindGitOutput(res.stdout) : [];
}

export async function discoverRepos(workspaceRoot: string, maxDepth: number): Promise<DiscoveredRepo[]> {
  if (!workspaceRoot) return [];

  const cleanWs = stripTrailingSlash(workspaceRoot);
  const depth = Number.isFinite(maxDepth) && maxDepth > 0 ? Math.min(Math.floor(maxDepth), 10) : 0;

  const foundRoots: RawRepoCandidate[] = [];
  const rootRepo = await resolveRepoAt(cleanWs);
  if (rootRepo) foundRoots.push({ root: rootRepo, relativePath: "." });

  if (depth > 0) {
    const isRemote = await workspace.isRemote();
    const relDirs = await findCandidateRepoDirs(cleanWs, depth, isRemote);
    const candidates = relDirs.slice(0, MAX_DISCOVERED_REPOS).map((rel) => ({
      rel,
      dir: rel ? `${cleanWs}/${rel}` : cleanWs,
    }));

    for (let i = 0; i < candidates.length; i += REPO_CHECK_CONCURRENCY) {
      const batch = candidates.slice(i, i + REPO_CHECK_CONCURRENCY);
      const resolved = await Promise.all(
        batch.map(async (c) => ({ rel: c.rel, root: await resolveRepoAt(c.dir) }))
      );
      for (const { rel, root } of resolved) {
        if (!root) continue;
        const normRoot = normalizePathForCompare(root);
        const matchesRel = !rel || normRoot.endsWith(`/${rel}`);
        foundRoots.push({
          root,
          relativePath: matchesRel ? rel || "." : computeRelativePath(cleanWs, root),
        });
      }
    }
  }

  return finalizeDiscoveredRepos(cleanWs, foundRoots);
}

export async function resolveRepoRoot(): Promise<string | null> {
  const root = await workspace.root();
  if (!root) return null;
  return resolveRepoAt(root);
}

function repoBaseName(root: string): string {
  const clean = root.replace(/[\\/]+$/, "");
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function parseStatus(stdout: string): UncommittedSummary {
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  const files: UncommittedFile[] = [];

  const records = stdout.split("\0");
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.length < 4) continue;
    const x = record[0];
    const y = record[1];
    const filePath = record.slice(3);
    // With -z, a rename or copy lists its destination first, then its source.
    if (x === "R" || x === "C" || y === "R" || y === "C") i++;

    if (x === "?" && y === "?") {
      untracked++;
    } else {
      if (x !== " " && x !== "?") staged++;
      if (y !== " " && y !== "?") unstaged++;
    }
    files.push({ path: filePath, indexStatus: x, workTreeStatus: y });
  }

  return { staged, unstaged, untracked, total: files.length, files };
}

function parseDecorations(
  raw: string,
  localSet: Set<string>,
  remoteSet: Set<string>,
  showRemoteBranches: boolean,
  showTags: boolean
): RefBadge[] {
  if (!raw.trim()) return [];
  const badges: RefBadge[] = [];

  for (const token of raw.split(", ")) {
    const t = token.trim();
    if (!t) continue;
    if (t.startsWith("HEAD -> ")) {
      badges.push({ name: t.slice(8), kind: "head" });
    } else if (t === "HEAD") {
      badges.push({ name: "HEAD", kind: "head" });
    } else if (t.startsWith("tag: ")) {
      if (showTags) badges.push({ name: t.slice(5), kind: "tag" });
    } else if (t === "refs/stash") {
      badges.push({ name: "stash", kind: "stash" });
    } else if (t.includes(" -> ")) {
      continue;
    } else if (remoteSet.has(t)) {
      if (showRemoteBranches) badges.push({ name: t, kind: "remote" });
    } else if (localSet.has(t)) {
      badges.push({ name: t, kind: "local" });
    } else if (t.includes("/")) {
      if (showRemoteBranches) badges.push({ name: t, kind: "remote" });
    } else {
      badges.push({ name: t, kind: "local" });
    }
  }
  return badges;
}

export async function loadRepoGraph(opts: LoadGraphOptions): Promise<RepoGraphData> {
  const root = opts.repoRoot || (await resolveRepoRoot());
  if (!root) {
    return {
      root: "",
      repoName: "",
      headBranch: "",
      headHash: "",
      branches: [],
      remoteBranches: [],
      commits: [],
      commitCount: 0,
      hasMore: false,
      uncommitted: { staged: 0, unstaged: 0, untracked: 0, total: 0, files: [] },
      error: "No Git repository found in the current workspace.",
    };
  }

  const format = `${RECORD_SEP}%H${FIELD_SEP}%h${FIELD_SEP}%P${FIELD_SEP}%an${FIELD_SEP}%ae${FIELD_SEP}%at${FIELD_SEP}%ct${FIELD_SEP}%D${FIELD_SEP}%s`;
  const historyArgs: string[] = [];
  const search = opts.search.trim();
  if (search) {
    historyArgs.push("--regexp-ignore-case", `--grep=${search}`);
  }

  const showAll = !opts.branch || opts.branch === "__all__";
  if (showAll) {
    historyArgs.push("--branches");
    if (opts.showRemoteBranches) historyArgs.push("--remotes");
    if (opts.showTags) historyArgs.push("--tags");
  } else {
    historyArgs.push(opts.branch);
  }

  const headHashTask = runGit(["rev-parse", "HEAD"], root)
    .then((res) => res.code === 0 ? res.stdout.trim() : "");
  const refsTask = runGit(["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"], root);
  const logTask = Promise.all([
    showAll ? headHashTask : Promise.resolve(""),
    opts.allowMissingBranch && !showAll ? refsTask : Promise.resolve(undefined),
  ]).then(([headHash, refs]) => {
    if (headHash) historyArgs.push("HEAD");
    if (refs?.code === 0) {
      const names = new Set(refs.stdout.split(/\r?\n/));
      const branchRef = [`refs/heads/${opts.branch}`, `refs/remotes/${opts.branch}`].find((ref) => names.has(ref));
      if (!branchRef) return { code: 0, stdout: "", stderr: "" };
      historyArgs[historyArgs.length - 1] = branchRef;
    }
    const args = ["log", `--format=${format}`, "--date-order", `--max-count=${opts.limit + 1}`];
    if (opts.skip > 0) args.push(`--skip=${opts.skip}`);
    return runGit([...args, ...historyArgs, "--"], root);
  });
  const [refsRes, headBranchRes, headHash, statusRes, logRes] = await Promise.all([
    refsTask,
    runGit(["symbolic-ref", "--short", "HEAD"], root),
    headHashTask,
    runGit(["status", "--porcelain=v1", "-z", "-uall"], root),
    logTask,
  ]);

  const branches: string[] = [];
  const remoteBranches: string[] = [];
  const localSet = new Set<string>();
  const remoteSet = new Set<string>();

  if (refsRes.code === 0) {
    for (const line of refsRes.stdout.split("\n")) {
      const ref = line.trim();
      if (!ref) continue;
      if (ref.startsWith("refs/heads/")) {
        const name = ref.slice(11);
        branches.push(name);
        localSet.add(name);
      } else if (ref.startsWith("refs/remotes/")) {
        const name = ref.slice(13);
        if (name.endsWith("/HEAD")) continue;
        remoteBranches.push(name);
        remoteSet.add(name);
      }
    }
  }

  const headBranch = headBranchRes.code === 0 ? headBranchRes.stdout.trim() : "";
  const uncommitted = statusRes.code === 0 ? parseStatus(statusRes.stdout) : { staged: 0, unstaged: 0, untracked: 0, total: 0, files: [] };

  if (logRes.code !== 0) {
    const stderr = logRes.stderr.trim();
    const emptyRepo = stderr.includes("does not have any commits yet") || stderr.includes("bad default revision");
    return {
      root,
      repoName: repoBaseName(root),
      headBranch,
      headHash,
      branches,
      remoteBranches,
      commits: [],
      commitCount: emptyRepo ? 0 : null,
      hasMore: false,
      uncommitted,
      error: emptyRepo ? undefined : stderr || "Failed to load git log.",
    };
  }

  const commits: CommitNode[] = [];
  for (const record of logRes.stdout.split(RECORD_SEP)) {
    const trimmed = record.replace(/^\r?\n|\r?\n$/g, "");
    if (!trimmed) continue;
    const parts = trimmed.split(FIELD_SEP);
    if (parts.length < 9) continue;
    const [hash, shortHash, parentsRaw, authorName, authorEmail, authorDateRaw, committerDateRaw, decoRaw, ...subjectParts] = parts;
    commits.push({
      hash,
      shortHash,
      parents: parentsRaw ? parentsRaw.split(" ").filter(Boolean) : [],
      authorName,
      authorEmail,
      authorDate: Number(authorDateRaw) || 0,
      committerDate: Number(committerDateRaw) || 0,
      subject: subjectParts.join(FIELD_SEP),
      refs: parseDecorations(decoRaw, localSet, remoteSet, opts.showRemoteBranches, opts.showTags),
    });
  }

  const hasMore = commits.length > opts.limit;
  if (hasMore) commits.length = opts.limit;
  let commitCount: number | null = !hasMore && opts.skip === 0 ? commits.length : null;
  if (commitCount === null) {
    const count = await runGit(["rev-list", "--count", ...historyArgs, "--"], root);
    const value = Number.parseInt(count.stdout.trim(), 10);
    if (count.code === 0 && Number.isSafeInteger(value) && value >= opts.skip + commits.length + Number(hasMore)) {
      commitCount = value;
    }
  }

  return {
    root,
    repoName: repoBaseName(root),
    headBranch,
    headHash,
    branches,
    remoteBranches,
    commits,
    commitCount,
    hasMore,
    uncommitted,
  };
}

export async function loadCommitDetails(root: string, hash: string): Promise<CommitDetails> {
  const format = `%H${FIELD_SEP}%h${FIELD_SEP}%P${FIELD_SEP}%an${FIELD_SEP}%ae${FIELD_SEP}%at${FIELD_SEP}%cn${FIELD_SEP}%ce${FIELD_SEP}%ct${FIELD_SEP}%s${FIELD_SEP}%b`;
  const [metaRes, statusRes, statRes] = await Promise.all([
    runGit(["show", "--no-patch", `--format=${format}`, hash], root),
    runGit(["diff-tree", "--no-commit-id", "--name-status", "-r", "-m", "--first-parent", "--root", "-M", hash], root),
    runGit(["diff-tree", "--no-commit-id", "--numstat", "-r", "-m", "--first-parent", "--root", "-M", hash], root),
  ]);

  if (metaRes.code !== 0) {
    throw new Error(metaRes.stderr.trim() || `Failed to load commit ${hash}`);
  }

  const parts = metaRes.stdout.split(FIELD_SEP);
  const [fullHash, shortHash, parentsRaw, authorName, authorEmail, authorDateRaw, committerName, committerEmail, committerDateRaw, subject, ...bodyParts] = parts;

  const statsByPath = new Map<string, { additions: number | null; deletions: number | null }>();
  if (statRes.code === 0) {
    for (const line of statRes.stdout.split("\n")) {
      if (!line.trim()) continue;
      const cols = line.split("\t");
      if (cols.length < 3) continue;
      const additions = cols[0] === "-" ? null : Number(cols[0]);
      const deletions = cols[1] === "-" ? null : Number(cols[1]);
      const targetPath = cols.length >= 4 ? cols[3] : cols[2];
      statsByPath.set(targetPath, { additions, deletions });
    }
  }

  const files: CommitFileChange[] = [];
  const seenPaths = new Set<string>();
  if (statusRes.code === 0) {
    for (const line of statusRes.stdout.split("\n")) {
      if (!line.trim()) continue;
      const cols = line.split("\t");
      if (cols.length < 2) continue;
      const rawStatus = cols[0];
      const status = rawStatus[0];
      const isRenameOrCopy = status === "R" || status === "C";
      const oldPath = isRenameOrCopy ? cols[1] : undefined;
      const filePath = isRenameOrCopy && cols[2] ? cols[2] : cols[1];
      if (seenPaths.has(filePath)) continue;
      seenPaths.add(filePath);
      const stat = statsByPath.get(filePath);
      files.push({
        status,
        path: filePath,
        oldPath,
        additions: stat ? stat.additions : null,
        deletions: stat ? stat.deletions : null,
      });
    }
  }

  return {
    hash: fullHash.trim(),
    shortHash: shortHash.trim(),
    parents: parentsRaw ? parentsRaw.split(" ").filter(Boolean) : [],
    authorName,
    authorEmail,
    authorDate: Number(authorDateRaw) || 0,
    committerName,
    committerEmail,
    committerDate: Number(committerDateRaw) || 0,
    subject,
    body: bodyParts.join(FIELD_SEP).trim(),
    files,
  };
}

export async function getFileAtRevision(root: string, rev: string, filePath: string): Promise<string> {
  if (!rev || !filePath) return "";
  const res = await runGit(["show", `${rev}:${filePath}`], root);
  if (res.code !== 0) return "";
  return res.stdout;
}

export async function getCommitFileDiff(root: string, hash: string, filePath?: string): Promise<string> {
  const args = ["show", "--first-parent", "--patch", hash];
  if (filePath) args.push("--", filePath);
  const res = await runGit(args, root);
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || "Failed to load diff");
  }
  return res.stdout || "(No textual diff for this selection)";
}

export async function getUncommittedFileDiff(root: string, filePath: string, staged: boolean): Promise<string> {
  const args = staged ? ["diff", "--cached", "--", filePath] : ["diff", "--", filePath];
  const res = await runGit(args, root);
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || "Failed to load working tree diff");
  }
  if (res.stdout.trim()) return res.stdout;
  const fallback = await runGit(["diff", "HEAD", "--", filePath], root);
  return fallback.stdout || "(Untracked or unchanged file — open file directly to inspect)";
}

export async function gitCheckout(root: string, target: string): Promise<void> {
  const res = await runGit(["checkout", target], root);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `git checkout ${target} failed`);
}

export async function gitCreateBranch(root: string, name: string, startPoint: string, checkout: boolean): Promise<void> {
  const args = checkout ? ["checkout", "-b", name, startPoint] : ["branch", name, startPoint];
  const res = await runGit(args, root);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `Failed to create branch ${name}`);
}

export async function gitCreateTag(root: string, name: string, target: string, message?: string): Promise<void> {
  const args = message ? ["tag", "-a", name, "-m", message, target] : ["tag", name, target];
  const res = await runGit(args, root);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `Failed to create tag ${name}`);
}

export async function gitCherryPick(root: string, hash: string): Promise<void> {
  const res = await runGit(["cherry-pick", hash], root);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `git cherry-pick ${hash} failed`);
}

export async function gitRevert(root: string, hash: string): Promise<void> {
  const res = await runGit(["revert", "--no-edit", hash], root);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `git revert ${hash} failed`);
}

export async function gitReset(root: string, hash: string, mode: ResetMode): Promise<void> {
  const res = await runGit(["reset", `--${mode}`, hash], root);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `git reset --${mode} ${hash} failed`);
}

export async function gitFetchAll(root: string): Promise<void> {
  const res = await runGit(["fetch", "--all", "--prune"], root, 60000);
  if (res.code !== 0) throw new Error(res.stderr.trim() || "git fetch failed");
}
