import {
  commands,
  editor,
  events,
  log,
  platform,
  previews,
  process as hostProcess,
  settings,
  statusItem,
  storage,
  window,
  workspace,
  type ViewListItem,
  type ViewNode,
} from "mayoi";
import {
  discoverRepos,
  getCommitFileDiff,
  getFileAtRevision,
  getUncommittedFileDiff,
  gitCheckout,
  gitCherryPick,
  gitCreateBranch,
  gitCreateTag,
  gitFetchAll,
  gitReset,
  gitRevert,
  loadCommitDetails,
  type CommitDetails,
  type CommitFileChange,
  type CommitNode,
  type DiscoveredRepo,
  type RepoGraphData,
  type ResetMode,
  type UncommittedFile,
} from "./git";
import {
  FILE_TREE_INDENT,
  GRAPH_COLORS,
  buildFileTree,
  computeGraphLayout,
  flattenFileTree,
  formatCommitDate,
  formatFullDate,
  measureTextWidth,
  renderChunkSvg,
  renderFileStatusColumn,
  renderFileStatusIcon,
  renderFileTreePrefix,
  renderGraphHeaderSvg,
  renderRailsChunks,
  renderRefPillsSvg,
  renderSpacerSvg,
  wrapLine,
  type FileRowStatus,
  type GraphLayout,
} from "./graph";
import { loadCommitTimeline, repositoryCommitKey, type CommitTimeline, type RepositoryCommit } from "./timeline";

interface ViewQuery {
  branch: string;
  search: string;
  showRemoteBranches: boolean;
}

type RepoSelection = "all" | string[];

const CHUNK_SIZE = 40;
const DEFAULT_MAX_COMMITS = 100;
const ZERO_GAP = 0.01;
// Mayoi substitutes its default spacing for 0. This value does not move SVG edges.
const GRAPH_STACK_GAP = Number.EPSILON;
const GRAPH_ROW_HEIGHT = 22;
const GRAPH_ROW_GAP = 1;
const FILE_ROW_HEIGHT = 22;
const GRAPH_COLUMN_GAP = 4;
const DEFAULT_BODY_LINES = 14;
const INFO_COL_WIDTH = 440;
const MAX_DETAILS_CACHE = 20;
const STUB_FILE = "Git Graph.gitgraph";
const SELECTED_REPO_STORAGE_KEY = "selectedRepoRoot";
const REPO_SELECTION_STORAGE_KEY = "selectedRepoRoots";
const ALL_REPOS_OPTION = "All";
const REPO_PLACEHOLDER_OPTION = "Select Repo…";
const CHECKED_PREFIX = "✓ ";
const TAG_FONT_SIZE = 12;
const TAG_PADDING_X = 28;
const TAG_GAP = 6;
const TAG_ROW_MAX_WIDTH = 820;
const status = statusItem("git-graph.status");

let editorPreviewActive = false;
let activeStubPath = "";
let activeWorkspaceRoot: string | undefined;
let discoveredRepos: DiscoveredRepo[] = [];
let reposLoaded = false;
let reposInFlight: Promise<DiscoveredRepo[]> | null = null;
let repoSelection: RepoSelection | null = null;
let refreshTimer: unknown = null;
let lastThemeDark: boolean | null = null;
let searchOpen = false;

let query: ViewQuery = {
  branch: "__all__",
  search: "",
  showRemoteBranches: true,
};

let editorLimit = DEFAULT_MAX_COMMITS;
let editorData: { key: string; request: Promise<CommitTimeline> } | null = null;
let editorSelectedKey: string | null = null;
let expandedBodyCommit: string | null = null;
let fileViewMode: FileViewMode = "tree";
let uncommittedViewMode: FileViewMode = "list";
let fileTreeState = { owner: "", collapsed: new Set<string>() };
const detailsCache = new Map<string, CommitDetails>();
const historyCache = new WeakMap<CommitTimeline, {
  layout: GraphLayout;
  dark: boolean;
  dateFormat: string;
  ranges: Map<string, ViewNode[]>;
}>();

function cacheCommitDetails(hash: string, details: CommitDetails) {
  if (detailsCache.has(hash)) detailsCache.delete(hash);
  detailsCache.set(hash, details);
  while (detailsCache.size > MAX_DETAILS_CACHE) {
    const oldest = detailsCache.keys().next().value;
    if (!oldest) break;
    detailsCache.delete(oldest);
  }
}

function buildRailsColumn(
  afterLanes: GraphLayout["rows"][number]["after"],
  maxCols: number,
  height: number,
  dashedCol?: number
): ViewNode {
  const chunks = renderRailsChunks(afterLanes, maxCols, height, dashedCol);
  if (chunks.length === 1) {
    return { type: "svg", svg: chunks[0].svg, height: chunks[0].height };
  }
  return {
    type: "stack",
    gap: GRAPH_STACK_GAP,
    children: chunks.map((ch) => ({ type: "svg" as const, svg: ch.svg, height: ch.height })),
  };
}

function readPluginConfig() {
  const rawMax = Number(settings.get("maxCommits"));
  const rawDepth = settings.get("maxDepthOfRepoSearch");
  const parsedDepth =
    rawDepth === undefined || rawDepth === null || rawDepth === ""
      ? 2
      : Number(rawDepth);
  return {
    maxCommits: Number.isFinite(rawMax) && rawMax > 0
      ? Math.max(1, Math.min(Math.floor(rawMax), 1000))
      : DEFAULT_MAX_COMMITS,
    maxDepthOfRepoSearch:
      Number.isFinite(parsedDepth) && parsedDepth >= 0
        ? Math.min(Math.floor(parsedDepth), 10)
        : 2,
    showRemoteBranches: settings.get<boolean>("showRemoteBranches") !== false,
    showTags: settings.get<boolean>("showTags") !== false,
    dateFormat: settings.get<string>("dateFormat") === "relative" ? "relative" : "datetime",
    compactFolders: settings.get<boolean>("compactFolders") !== false,
  };
}

async function syncWorkspace(): Promise<string> {
  const root = await workspace.root();
  if (root === activeWorkspaceRoot) return root;

  activeWorkspaceRoot = root;
  editorPreviewActive = false;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  reposLoaded = false;
  reposInFlight = null;
  discoveredRepos = [];
  repoSelection = null;
  const cfg = readPluginConfig();
  query = { branch: "__all__", search: "", showRemoteBranches: cfg.showRemoteBranches };
  editorLimit = cfg.maxCommits;
  editorSelectedKey = null;
  expandedBodyCommit = null;
  fileTreeState = { owner: "", collapsed: new Set() };
  detailsCache.clear();
  editorData = null;
  return root;
}

function restoreRepoSelection(
  found: DiscoveredRepo[],
  saved: unknown,
  legacyPrevious?: string
): RepoSelection {
  if (saved === "all") return "all";
  const roots = new Set(found.map((repo) => repo.root));
  if (Array.isArray(saved)) {
    const valid = [...new Set(saved.filter((path): path is string => typeof path === "string" && roots.has(path)))];
    if (valid.length > 0) return valid;
  }
  if (legacyPrevious && roots.has(legacyPrevious)) return [legacyPrevious];
  return found.length > 0 ? [found[0].root] : [];
}

async function ensureRepos(force = false, workspaceRoot?: string): Promise<DiscoveredRepo[]> {
  const root = workspaceRoot ?? await syncWorkspace();
  if (reposLoaded && !force) return discoveredRepos;
  if (reposInFlight && !force) return reposInFlight;

  const task: Promise<DiscoveredRepo[]> = discoverRepos(root, readPluginConfig().maxDepthOfRepoSearch).then((found) => {
    if (reposInFlight !== task) return ensureRepos();
    discoveredRepos = found;
    reposLoaded = true;

    if (repoSelection === null && found.length > 0) {
      repoSelection = restoreRepoSelection(
        found,
        storage.get<unknown>(REPO_SELECTION_STORAGE_KEY, { folder: true }),
        storage.get<string>(SELECTED_REPO_STORAGE_KEY, { folder: true })
      );
    }
    return discoveredRepos;
  });

  reposInFlight = task;
  try {
    return await task;
  } finally {
    if (reposInFlight === task) {
      reposInFlight = null;
    }
  }
}

function selectedRepositories(repos: DiscoveredRepo[]): DiscoveredRepo[] {
  return repoSelection === "all" ? repos : repos.filter((repo) => repoSelection?.includes(repo.root));
}

async function setRepoSelection(selection: RepoSelection) {
  repoSelection = selection;
  if (selection === "all" || selection.length > 0) {
    storage.set(REPO_SELECTION_STORAGE_KEY, selection, { folder: true });
  }

  query.branch = "__all__";
  editorSelectedKey = null;
  expandedBodyCommit = null;
  editorLimit = readPluginConfig().maxCommits;
  detailsCache.clear();
  editorData = null;

  await previews.refresh("git-graph.editor");
}

async function promptSelectRepo() {
  const repos = await ensureRepos(true);
  if (repos.length === 0) {
    const cfg = readPluginConfig();
    await window.fail(
      `No Git repository found within depth ${cfg.maxDepthOfRepoSearch}. You can increase "plugins.git-graph.maxDepthOfRepoSearch" in settings.`
    );
    return;
  }
  const picked = await window.pick(
    [
      { label: ALL_REPOS_OPTION, description: `${repos.length} repositories`, root: "all" as const },
      ...repos.map((repo) => ({ label: repo.label, description: repo.relativePath, root: repo.root })),
    ],
    { placeholder: "Select repository" }
  );
  if (!picked) return;
  await setRepoSelection(picked.root === "all" ? "all" : [picked.root]);
  await openEditorGraph();
}

function isDarkMode(): boolean {
  if (lastThemeDark !== null) return lastThemeDark;
  return String(settings.mayoi("appearance") || "system").toLowerCase() === "dark";
}

async function resolveStubPath(): Promise<string> {
  const isRemote = await workspace.isRemote();
  if (isRemote) {
    const root = await workspace.root();
    const match = root.match(/^(\/(?:ssh|wsl):[^/]+)/);
    if (match) return `${match[1]}/tmp/${STUB_FILE}`;
  }
  if (platform === "windows") {
    const root = await workspace.root();
    return root ? `${root}/.git/${STUB_FILE}` : STUB_FILE;
  }
  return `/tmp/${STUB_FILE}`;
}

async function updateStatusBar() {
  try {
    const repos = await ensureRepos();
    if (repos.length === 0) {
      await status.hide();
      return;
    }
    const tooltip = repos.length > 1 ? `Open Git Graph (${repos.length} repos)` : "Open Git Graph";
    await status.set({
      text: repos.length > 1 ? `Git Graph (${repos.length})` : "Git Graph",
      icon: "branch",
      tooltip,
      command: "git-graph.open",
    });
  } catch {
    await status.hide();
  }
}

async function copyToClipboard(text: string, label: string) {
  try {
    const isRemote = await workspace.isRemote();
    if (!isRemote && platform === "darwin") {
      await hostProcess.run("pbcopy", [], { input: text });
    }
    await window.notify(`Copied ${label}: ${text}`);
  } catch {
    await window.notify(text);
  }
}

const EXT_LANGUAGE: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  css: "css",
  less: "less",
  scss: "scss",
  sass: "sass",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  vue: "vue",
  md: "markdown",
  mdx: "markdown",
  go: "go",
  py: "python",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  sql: "sql",
  graphql: "graphql",
  proto: "protobuf",
};

function inferLanguage(filePath: string): string {
  const base = filePath.split("/").pop() || filePath;
  const dot = base.lastIndexOf(".");
  if (dot < 0) return "plaintext";
  return EXT_LANGUAGE[base.slice(dot + 1).toLowerCase()] || "plaintext";
}

function baseFileName(filePath: string): string {
  return filePath.split("/").pop() || filePath;
}

async function openCommitDiffTab(root: string, hash: string, shortHash?: string, filePath?: string) {
  try {
    const diff = await getCommitFileDiff(root, hash, filePath);
    const short = shortHash || hash.slice(0, 7);
    const title = filePath ? `${filePath} (${short}).diff` : `commit-${short}.diff`;
    await window.openText(diff, { title, language: "diff", key: "git-graph.diff" });
  } catch (err) {
    await window.fail(err instanceof Error ? err.message : String(err));
  }
}

async function closeTemporaryDiffHelpers(leftId: number, rightId?: number) {
  try {
    const targets = rightId !== undefined ? [rightId, leftId] : [leftId];
    for (const targetId of targets) {
      let cur = await editor.active();
      if (!cur || cur.document.id !== targetId) {
        await commands.run("go.prevTab");
        cur = await editor.active();
      }
      if (cur && cur.document.id === targetId && cur.document.isUntitled && !cur.document.isDirty) {
        await commands.run("file.close");
      } else {
        await commands.run("go.nextTab");
        break;
      }
    }
    const activeAfter = await editor.active();
    if (activeAfter !== null) {
      await commands.run("go.nextTab");
    }
  } catch (err) {
    log.warn("cleanup temporary diff helpers skipped:", err);
  }
}

async function openCommitFileNativeDiff(root: string, commit: CommitNode, file: CommitFileChange) {
  try {
    const parentHash = commit.parents[0] || "";
    const shortCur = commit.hash.slice(0, 8);
    const shortPrev = parentHash ? parentHash.slice(0, 8) : "empty";
    const beforePath = file.oldPath || file.path;

    const [beforeText, afterText] = await Promise.all([
      file.status === "A" || !parentHash ? Promise.resolve("") : getFileAtRevision(root, parentHash, beforePath),
      file.status === "D" ? Promise.resolve("") : getFileAtRevision(root, commit.hash, file.path),
    ]);

    if (beforeText.includes("\u0000") || afterText.includes("\u0000")) {
      await openCommitDiffTab(root, commit.hash, commit.shortHash, file.path);
      return;
    }

    const lang = inferLanguage(file.path);
    const name = baseFileName(file.path);
    const leftTitle = `${name} (${shortPrev})`;
    const rightTitle = `${name} (${shortCur})`;

    await window.openText(beforeText, { title: leftTitle, language: lang, key: "git-graph.before" });
    await window.openText(afterText, { title: rightTitle, language: lang, key: "git-graph.after" });

    const docs = await workspace.documents();
    const leftDoc = docs.find((d) => d.isUntitled && d.name === leftTitle);
    const rightDoc = docs.find((d) => d.isUntitled && d.name === rightTitle);

    if (!leftDoc || !rightDoc) {
      await openCommitDiffTab(root, commit.hash, commit.shortHash, file.path);
      return;
    }

    await window.showDiff(leftDoc.ref, rightDoc.ref, { layout: "auto" });
    await closeTemporaryDiffHelpers(leftDoc.id, rightDoc.id);
  } catch (err) {
    log.warn("native showDiff fallback to patch:", err);
    await openCommitDiffTab(root, commit.hash, commit.shortHash, file.path);
  }
}

async function openUncommittedDiffTab(root: string, filePath: string, staged: boolean) {
  try {
    const fullPath = filePath.startsWith("/") ? filePath : `${root}/${filePath}`;
    const baseText = await getFileAtRevision(root, "HEAD", filePath);
    if (baseText.includes("\u0000")) {
      const diff = await getUncommittedFileDiff(root, filePath, staged);
      await window.openText(diff, {
        title: `${filePath} (${staged ? "staged" : "working"}).diff`,
        language: "diff",
        key: "git-graph.diff",
      });
      return;
    }

    const lang = inferLanguage(filePath);
    const leftTitle = `${baseFileName(filePath)} (HEAD)`;
    await window.openText(baseText, { title: leftTitle, language: lang, key: "git-graph.before" });
    await workspace.open(fullPath);

    const docs = await workspace.documents();
    const leftDoc = docs.find((d) => d.isUntitled && d.name === leftTitle);
    const rightDoc = docs.find((d) => d.path === fullPath);

    if (leftDoc && rightDoc) {
      await window.showDiff(leftDoc.ref, rightDoc.ref, { layout: "auto" });
      return;
    }

    const diff = await getUncommittedFileDiff(root, filePath, staged);
    await window.openText(diff, {
      title: `${filePath} (${staged ? "staged" : "working"}).diff`,
      language: "diff",
      key: "git-graph.diff",
    });
  } catch (err) {
    await window.fail(err instanceof Error ? err.message : String(err));
  }
}

async function openRepoFile(root: string, filePath: string) {
  try {
    const fullPath = filePath.startsWith("/") ? filePath : `${root}/${filePath}`;
    await workspace.open(fullPath);
  } catch (err) {
    await window.fail(err instanceof Error ? err.message : String(err));
  }
}

async function refreshView(rescanRepos = false) {
  if (rescanRepos) {
    reposLoaded = false;
  }
  detailsCache.clear();
  editorData = null;
  if (editorPreviewActive) {
    await previews.refresh("git-graph.editor");
  }
}

async function runGitAction(label: string, fn: () => Promise<void>) {
  try {
    await window.progress(label, fn);
    await refreshView();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error(label, msg);
    await window.fail(msg);
  }
}

async function actionFetch(repos: DiscoveredRepo[]) {
  await runGitAction("Git Fetch…", async () => {
    const errors: string[] = [];
    for (const repo of repos) {
      try {
        await gitFetchAll(repo.root);
      } catch (err) {
        errors.push(`${repo.label}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (errors.length > 0) await window.fail(errors.join("\n"));
    else await window.notify("Fetched all remotes.");
  });
}

async function actionCheckout(root: string, target: string) {
  await runGitAction(`Checking out ${target}…`, async () => {
    await gitCheckout(root, target);
    await window.notify(`Checked out ${target}`);
  });
}

async function actionCreateBranch(root: string, hash: string, shortHash?: string) {
  const short = shortHash || hash.slice(0, 7);
  const name = await window.prompt({ title: `Create branch from ${short}`, placeholder: "feature/my-branch" });
  if (!name || !name.trim()) return;
  const clean = name.trim();
  await runGitAction(`Creating branch ${clean}…`, async () => {
    await gitCreateBranch(root, clean, hash, true);
    await window.notify(`Created and switched to ${clean}`);
  });
}

async function actionCreateTag(root: string, hash: string, shortHash?: string) {
  const short = shortHash || hash.slice(0, 7);
  const name = await window.prompt({ title: `Create tag on ${short}`, placeholder: "v1.0.0" });
  if (!name || !name.trim()) return;
  const clean = name.trim();
  await runGitAction(`Creating tag ${clean}…`, async () => {
    await gitCreateTag(root, clean, hash);
    await window.notify(`Created tag ${clean}`);
  });
}

async function actionCherryPick(root: string, hash: string, shortHash?: string) {
  const short = shortHash || hash.slice(0, 7);
  await runGitAction(`Cherry-picking ${short}…`, async () => {
    await gitCherryPick(root, hash);
    await window.notify(`Cherry-picked ${short}`);
  });
}

async function actionRevert(root: string, hash: string, shortHash?: string) {
  const short = shortHash || hash.slice(0, 7);
  await runGitAction(`Reverting ${short}…`, async () => {
    await gitRevert(root, hash);
    await window.notify(`Reverted ${short}`);
  });
}

async function actionReset(root: string, hash: string, shortHash?: string) {
  const short = shortHash || hash.slice(0, 7);
  const picked = await window.pick(
    [
      { label: "soft", description: "Keep changes staged", detail: `git reset --soft ${short}` },
      { label: "mixed", description: "Keep changes in working tree", detail: `git reset --mixed ${short}` },
      { label: "hard", description: "Discard all local changes", detail: `git reset --hard ${short}` },
    ],
    { placeholder: `Reset current branch to ${short}` }
  );
  if (!picked) return;
  const mode = picked.label as ResetMode;
  await runGitAction(`Resetting (${mode}) to ${short}…`, async () => {
    await gitReset(root, hash, mode);
    await window.notify(`Reset (${mode}) to ${short}`);
  });
}

type FileViewMode = "tree" | "list";

interface PresentedFile extends FileRowStatus {
  item: ViewListItem;
}

interface DrawerFilesOptions<T> {
  owner: string;
  files: T[];
  mode: FileViewMode;
  setMode: (mode: FileViewMode) => void;
  present: (file: T, name: string) => PresentedFile;
  close: () => void;
  dark: boolean;
  compactFolders: boolean;
  title?: string;
}

function presentCommitFile(file: CommitFileChange, name: string, commit: CommitNode, root: string): PresentedFile {
  return {
    item: {
      label: file.oldPath ? `${name} ← ${file.oldPath}` : name,
      onClick: () => openCommitFileNativeDiff(root, commit, file),
      actions: file.status === "D" ? [] : [
        { icon: "external", tooltip: "Open Working File", onClick: () => openRepoFile(root, file.path) },
      ],
    },
    status: file.status,
    detail: file.additions !== null && file.deletions !== null
      ? { additions: file.additions, deletions: file.deletions }
      : "binary",
  };
}

function presentUncommittedFile(file: UncommittedFile, name: string, root: string): PresentedFile {
  const { path, indexStatus, workTreeStatus } = file;
  const untracked = indexStatus === "?" && workTreeStatus === "?";
  const conflicted = indexStatus === "U" || workTreeStatus === "U" ||
    (indexStatus === workTreeStatus && (indexStatus === "A" || indexStatus === "D"));
  const staged = !untracked && indexStatus !== " ";
  const stagedOnly = staged && workTreeStatus === " ";
  const status = conflicted ? "!" : untracked ? "U" : stagedOnly ? indexStatus : workTreeStatus;
  const deleted = status === "D";
  return {
    item: {
      label: name,
      onClick: () => openUncommittedDiffTab(root, path, stagedOnly),
      actions: deleted ? [] : [{ icon: "external", tooltip: "Open File", onClick: () => openRepoFile(root, path) }],
    },
    status,
    detail: conflicted ? "unmerged" : untracked ? "untracked" : stagedOnly ? "staged" : staged ? "staged + unstaged" : "unstaged",
  };
}

function buildDrawerFiles<T extends { path: string }>(options: DrawerFilesOptions<T>) {
  const { owner, files, mode, setMode, present, close, dark, compactFolders, title } = options;
  const refresh = () => previews.refresh("git-graph.editor");
  if (fileTreeState.owner !== owner) {
    fileTreeState = { owner, collapsed: new Set() };
  }
  const { collapsed } = fileTreeState;
  const treeRows = mode === "tree" ? flattenFileTree(buildFileTree(files, compactFolders), collapsed) : null;
  const nameColumnWidth = treeRows?.reduce((width, row) => Math.max(width, Math.min(
    560,
    row.ancestorHasNext.length * FILE_TREE_INDENT + measureTextWidth(row.node.name, 13) + 52
  )), 0) ?? 0;

  const headerControls: ViewNode[] = [];
  if (title) {
    headerControls.push({ type: "text", text: `${title} (${files.length})`, bold: true, size: 12 });
  }
  for (const choice of ["tree", "list"] as const) {
    headerControls.push({
      type: "button",
      label: choice === "tree" ? "⎇" : "☰",
      primary: mode === choice,
      onClick: () => {
        if (mode === choice) return;
        setMode(choice);
        return refresh();
      },
    });
  }
  headerControls.push({ type: "button", label: "×", onClick: close });

  function renderName(
    key: string,
    item: ViewListItem,
    prefix: { svg: string; width: number },
    directory = false
  ): ViewNode {
    const name: ViewNode = { type: "list", items: [{ ...item, key }] };
    return {
      type: "row",
      key,
      gap: ZERO_GAP,
      children: [
        { type: "svg", svg: prefix.svg, height: FILE_ROW_HEIGHT },
        directory ? {
          type: "stack",
          // The spacer widens the native button without adding to its height.
          gap: -1,
          children: [
            name,
            { type: "svg", svg: renderSpacerSvg(1, nameColumnWidth - prefix.width), height: 1 },
          ],
        } : name,
      ],
    };
  }

  const rows = treeRows
    ? treeRows.map((row, index) => {
        const { node } = row;
        const key = `${owner}:tree:${node.fullPath}:${index}`;
        if (!node.isDir) {
          const file = present(node.file, node.name);
          const prefix = renderFileTreePrefix(row, false, dark, FILE_ROW_HEIGHT, file.status);
          return { name: renderName(key, file.item, prefix), status: file };
        }
        const expanded = !collapsed.has(node.fullPath);
        const item: ViewListItem = {
          label: `${expanded ? "▾" : "▸"}  ${node.name}`,
          icon: "folder",
          onClick: () => {
            if (collapsed.has(node.fullPath)) collapsed.delete(node.fullPath);
            else collapsed.add(node.fullPath);
            return refresh();
          },
        };
        const prefix = renderFileTreePrefix(row, expanded, dark, FILE_ROW_HEIGHT);
        return { name: renderName(key, item, prefix, true), status: undefined };
      })
    : files.map((source, index) => {
        const file = present(source, source.path);
        const prefix = { svg: renderFileStatusIcon(file.status, dark, FILE_ROW_HEIGHT), width: 16 };
        return { name: renderName(`${owner}:list:${source.path}:${index}`, file.item, prefix), status: file };
      });

  const names: ViewNode = { type: "stack", gap: ZERO_GAP, children: rows.map((row) => row.name) };
  const statuses = renderFileStatusColumn(rows.map((row) => row.status), dark, FILE_ROW_HEIGHT);
  const list: ViewNode = {
    type: "row",
    gap: 8,
    children: [
      names,
      { type: "stack", gap: ZERO_GAP, children: statuses.map(({ svg, height }) => ({ type: "svg", svg, height })) },
    ],
  };
  return {
    children: [{ type: "row", gap: 6, children: headerControls } satisfies ViewNode, list],
    rowCount: rows.length,
  };
}

function buildInlineUncommittedDrawer(
  data: RepoGraphData,
  layout: GraphLayout | undefined,
  dark: boolean,
  compactFolders: boolean
): ViewNode {
  const unc = data.uncommitted;
  const headIdx = data.commits.findIndex((c) => c.hash === data.headHash);
  const headCol = headIdx >= 0 ? layout?.rows[headIdx].col : undefined;

  const closeDrawer = () => {
    editorSelectedKey = null;
    previews.refresh("git-graph.editor");
  };

  const workingTreeActions: ViewNode = {
    type: "row",
    gap: 4,
    children: [
      {
        type: "button",
        label: "Open All Diffs",
        onClick: async () => {
          try {
            await commands.run("git.openAllChanges");
          } catch (err) {
            await window.fail(err instanceof Error ? err.message : String(err));
          }
        },
      },
      {
        type: "button",
        label: "Source Control",
        onClick: async () => {
          try {
            await commands.run("view.scm");
          } catch (err) {
            await window.fail(err instanceof Error ? err.message : String(err));
          }
        },
      },
    ],
  };

  const fileList = buildDrawerFiles({
    owner: `${data.root}:__uncommitted__`,
    files: unc.files,
    mode: uncommittedViewMode,
    setMode: (mode) => { uncommittedViewMode = mode; },
    present: (file, name) => presentUncommittedFile(file, name, data.root),
    close: closeDrawer,
    dark,
    compactFolders,
  });
  if (!layout) {
    return { type: "stack", children: fileList.children, gap: 4 };
  }
  const railHeight = 58 + fileList.rowCount * FILE_ROW_HEIGHT;

  return {
    type: "row",
    gap: GRAPH_COLUMN_GAP,
    children: [
      buildRailsColumn([], layout.maxCols, railHeight, headCol),
      {
        type: "stack",
        gap: 4,
        children: [...fileList.children, workingTreeActions, { type: "divider" }],
      },
    ],
  };
}

function buildInlineCommitDrawer(
  entry: RepositoryCommit,
  key: string,
  commitIdx: number,
  layout: GraphLayout,
  dark: boolean,
  compactFolders: boolean,
  dashedCol?: number
): ViewNode {
  const { commit, repo: { root } } = entry;
  const details = detailsCache.get(repositoryCommitKey(root, commit.hash));
  const committerLine = details
    ? `${details.committerName}${details.committerEmail ? ` <${details.committerEmail}>` : ""}`
    : `${commit.authorName}${commit.authorEmail ? ` <${commit.authorEmail}>` : ""}`;

  const shortParents = commit.parents.length
    ? commit.parents.map((p) => p.slice(0, 12)).join(", ")
    : "(root)";

  const closeDrawer = () => {
    editorSelectedKey = null;
    expandedBodyCommit = null;
    previews.refresh("git-graph.editor");
  };

  const wrappedSubject = wrapLine(commit.subject, 54);
  const refLines = commit.refs.length
    ? wrapLine(`Refs: ${commit.refs.map((ref) => ref.name).join(", ")}`, 54)
    : [];
  const branchName = commit.refs.find(({ kind, name }) => kind === "head" && name !== "HEAD")?.name
    ?? commit.refs.find(({ kind }) => kind === "local")?.name
    ?? commit.refs.find(({ kind, name }) => kind === "remote" && !/^[^/]+\/HEAD$/.test(name))?.name.replace(/^[^/]+\//, "");
  const copyActions: ViewNode[] = [
    { type: "button", label: "❐ SHA", onClick: () => copyToClipboard(commit.hash, "SHA") },
  ];
  if (branchName) {
    copyActions.push({
      type: "button",
      label: "❐ Branch",
      onClick: () => copyToClipboard(branchName, "branch name"),
    });
  }
  const infoChildren: ViewNode[] = [
    {
      type: "row",
      gap: 6,
      children: [
        { type: "text", text: "Commit:", bold: true, size: 12 },
        { type: "text", text: commit.hash, size: 12 },
      ],
    },
    {
      type: "row",
      gap: 6,
      children: [
        { type: "text", text: "Parents:", bold: true, size: 12 },
        { type: "text", text: shortParents, muted: !commit.parents.length, size: 12 },
      ],
    },
    {
      type: "row",
      gap: 6,
      children: [
        { type: "text", text: "Author:", bold: true, size: 12 },
        { type: "text", text: `${commit.authorName}${commit.authorEmail ? ` <${commit.authorEmail}>` : ""}`, size: 12 },
      ],
    },
    {
      type: "row",
      gap: 6,
      children: [
        { type: "text", text: "Committer:", bold: true, size: 12 },
        { type: "text", text: committerLine, size: 12 },
      ],
    },
    {
      type: "row",
      gap: 6,
      children: [
        { type: "text", text: "Date:", bold: true, size: 12 },
        { type: "text", text: formatFullDate(commit.authorDate), size: 12 },
      ],
    },
    ...wrappedSubject.map((line) => ({ type: "text" as const, text: line, bold: true, size: 12.5 })),
    ...refLines.map((line) => ({ type: "text" as const, text: line, muted: true, size: 12 })),
  ];

  let bodyHeight = (Math.max(0, wrappedSubject.length - 1) + refLines.length) * 19;
  if (details && details.body) {
    const allLines = wrapLine(details.body, 54);
    const showFullBody = expandedBodyCommit === key;
    const isLongBody = allLines.length > DEFAULT_BODY_LINES;
    const shownLines = showFullBody || !isLongBody ? allLines : allLines.slice(0, DEFAULT_BODY_LINES);
    const bodyText = showFullBody || !isLongBody ? shownLines.join("\n") : `${shownLines.join("\n")}\n… (+${allLines.length - DEFAULT_BODY_LINES} lines)`;
    infoChildren.push({ type: "code", text: bodyText, language: "plaintext" });
    bodyHeight += shownLines.length * 17 + 22;
    if (isLongBody) {
      infoChildren.push({
        type: "button",
        label: showFullBody ? "Collapse message" : `Show full message (${allLines.length} lines)`,
        onClick: () => {
          expandedBodyCommit = showFullBody ? null : key;
          previews.refresh("git-graph.editor");
        },
      });
      bodyHeight += 28;
    }
  }

  infoChildren.push(
    {
      type: "row",
      gap: 4,
      children: [
        { type: "button", label: "± Diff", primary: true, onClick: () => openCommitDiffTab(root, commit.hash, commit.shortHash) },
        { type: "button", label: "⇄ Checkout", onClick: () => actionCheckout(root, commit.hash) },
        { type: "button", label: "+ Branch", onClick: () => actionCreateBranch(root, commit.hash, commit.shortHash) },
        { type: "button", label: "🏷︎ Tag", onClick: () => actionCreateTag(root, commit.hash, commit.shortHash) },
      ],
    },
    {
      type: "row",
      gap: 4,
      children: [
        { type: "button", label: "↪ Cherry-Pick", onClick: () => actionCherryPick(root, commit.hash, commit.shortHash) },
        { type: "button", label: "↶ Revert", onClick: () => actionRevert(root, commit.hash, commit.shortHash) },
        { type: "button", label: "⟲ Reset", onClick: () => actionReset(root, commit.hash, commit.shortHash) },
        ...copyActions,
      ],
    }
  );

  const fileChildren: ViewNode[] = [];
  let visibleRowCount = 2;
  if (!details) {
    fileChildren.push(
      {
        type: "row",
        gap: 6,
        children: [
          { type: "progress" },
          { type: "text", text: "Loading changed files…", muted: true },
          { type: "button", label: "×", onClick: closeDrawer },
        ],
      }
    );
  } else if (details.files.length === 0) {
    fileChildren.push({
      type: "row",
      gap: 8,
      children: [
        { type: "text", text: "No changed files in this commit.", muted: true, size: 12 },
        { type: "button", label: "×", onClick: closeDrawer },
      ],
    });
  } else {
    const fileList = buildDrawerFiles({
      owner: key,
      files: details.files,
      mode: fileViewMode,
      setMode: (mode) => { fileViewMode = mode; },
      present: (file, name) => presentCommitFile(file, name, commit, root),
      close: closeDrawer,
      dark,
      compactFolders,
      title: "Changed Files",
    });
    fileChildren.push(...fileList.children);
    visibleRowCount = fileList.rowCount;
  }

  const infoHeight = 204 + bodyHeight;
  const treeHeight = 32 + visibleRowCount * FILE_ROW_HEIGHT;
  const contentHeight = Math.max(infoHeight, treeHeight);

  const infoSpacerH = Math.max(1, treeHeight - infoHeight);
  infoChildren.push({
    type: "svg",
    svg: renderSpacerSvg(infoSpacerH, INFO_COL_WIDTH),
    height: infoSpacerH,
  });

  if (infoHeight > treeHeight + 12) {
    const spacerH = infoHeight - treeHeight;
    fileChildren.push({ type: "svg", svg: renderSpacerSvg(spacerH, 1), height: spacerH });
  }

  const railHeight = contentHeight + 36;

  return {
    type: "row",
    gap: 4,
    children: [
      buildRailsColumn(layout.rows[commitIdx].after, layout.maxCols, railHeight, dashedCol),
      {
        type: "stack",
        gap: 4,
        children: [
          { type: "divider" },
          {
            type: "row",
            gap: 24,
            children: [
              { type: "stack", gap: 4, padding: 4, children: infoChildren },
              { type: "stack", gap: 4, padding: 4, children: fileChildren },
            ],
          },
          { type: "divider" },
        ],
      },
    ],
  };
}

function makeCommitListItem(data: CommitTimeline, index: number, cfg: ReturnType<typeof readPluginConfig>): ViewListItem {
  const { commit: c, repo } = data.entries[index];
  const key = data.commits[index].hash;
  const detailKey = repositoryCommitKey(repo.root, c.hash);
  const dateStr = formatCommitDate(data.merged ? c.committerDate : c.authorDate, cfg.dateFormat);
  return {
    key,
    label: data.merged ? `[${repo.label}] ${c.subject}` : c.subject,
    description: `${dateStr} · ${c.authorName} · ${c.hash.slice(0, 8)}`,
    onClick: async () => {
      if (editorSelectedKey === key) {
        editorSelectedKey = null;
        expandedBodyCommit = null;
        await previews.refresh("git-graph.editor");
        return;
      }
      editorSelectedKey = key;
      expandedBodyCommit = null;
      const showingSelection = previews.refresh("git-graph.editor");
      if (detailsCache.has(detailKey)) {
        await showingSelection;
        return;
      }
      try {
        const [, det] = await Promise.all([showingSelection, loadCommitDetails(repo.root, c.hash)]);
        if (editorSelectedKey === key) {
          cacheCommitDetails(detailKey, det);
          await previews.refresh("git-graph.editor");
        }
      } catch (err) {
        log.error("loadCommitDetails failed:", err);
      }
    },
    actions: [
      { icon: "file", tooltip: "Full Diff", onClick: () => openCommitDiffTab(repo.root, c.hash, c.shortHash) },
      { icon: "branch", tooltip: "Checkout", onClick: () => actionCheckout(repo.root, c.hash) },
      { icon: "plus", tooltip: "Create Branch", onClick: () => actionCreateBranch(repo.root, c.hash, c.shortHash) },
      { icon: "copy", tooltip: "Copy SHA", onClick: () => copyToClipboard(c.hash, "SHA") },
    ],
  };
}

function makeUncommittedListItem(data: RepoGraphData, key = "__uncommitted__"): ViewListItem {
  const { uncommitted } = data;
  return {
    key,
    label: `Uncommitted Changes (${uncommitted.total})`,
    description: [
      data.headBranch || "Detached HEAD",
      uncommitted.staged && `${uncommitted.staged} staged`,
      uncommitted.unstaged && `${uncommitted.unstaged} unstaged`,
      uncommitted.untracked && `${uncommitted.untracked} untracked`,
    ].filter(Boolean).join(" · "),
    onClick: () => {
      editorSelectedKey = editorSelectedKey === key ? null : key;
      return previews.refresh("git-graph.editor");
    },
  };
}

function buildCommitRangeBlocks(
  data: CommitTimeline,
  layout: GraphLayout,
  startIdx: number,
  endIdx: number,
  includeUncommitted: boolean,
  cfg: ReturnType<typeof readPluginConfig>,
  dark: boolean
): ViewNode[] {
  const blocks: ViewNode[] = [];
  const { commits, single, headHashes } = data;

  const hasUncommitted = Boolean(single?.uncommitted.total);
  const headHash = single?.headHash ?? "";
  let cursor = startIdx;
  let uncPending = includeUncommitted && Boolean(single);

  while (cursor < endIdx || uncPending) {
    if (uncPending && single) {
      const uncChunk = renderChunkSvg({
        commits,
        layout,
        startIndex: cursor,
        endIndex: cursor,
        includeUncommitted: true,
        hasUncommitted: true,
        headHash,
        dark,
        rowHeight: GRAPH_ROW_HEIGHT,
        rowGap: GRAPH_ROW_GAP,
      });
      blocks.push({
        type: "row",
        gap: GRAPH_COLUMN_GAP,
        children: [
          { type: "svg", svg: uncChunk.svg, height: uncChunk.height },
          { type: "list", items: [makeUncommittedListItem(single)] },
        ],
      });
      uncPending = false;
      if (cursor >= endIdx) break;
    }

    const c = commits[cursor];
    if (c.refs.length > 0) {
      const rowChunk = renderChunkSvg({
        commits,
        layout,
        startIndex: cursor,
        endIndex: cursor + 1,
        includeUncommitted: false,
        hasUncommitted,
        headHash,
        headHashes,
        dark,
        rowHeight: GRAPH_ROW_HEIGHT,
        rowGap: GRAPH_ROW_GAP,
      });
      const laneHex = GRAPH_COLORS[layout.rows[cursor].color];
      blocks.push({
        type: "row",
        gap: GRAPH_COLUMN_GAP,
        children: [
          { type: "svg", svg: rowChunk.svg, height: rowChunk.height },
          { type: "svg", svg: renderRefPillsSvg(c.refs, laneHex, dark, GRAPH_ROW_HEIGHT), height: GRAPH_ROW_HEIGHT },
          { type: "list", items: [makeCommitListItem(data, cursor, cfg)] },
        ],
      });
      cursor++;
      continue;
    }

    let chunkEnd = cursor;
    while (chunkEnd < endIdx && chunkEnd - cursor < CHUNK_SIZE) {
      const next = commits[chunkEnd];
      if (next.refs.length > 0) break;
      chunkEnd++;
    }

    const chunk = renderChunkSvg({
      commits,
      layout,
      startIndex: cursor,
      endIndex: chunkEnd,
      includeUncommitted: false,
      hasUncommitted,
      headHash,
      headHashes,
      dark,
      rowHeight: GRAPH_ROW_HEIGHT,
      rowGap: GRAPH_ROW_GAP,
    });

    const items: ViewListItem[] = [];
    for (let i = cursor; i < chunkEnd; i++) {
      items.push(makeCommitListItem(data, i, cfg));
    }

    blocks.push({
      type: "row",
      gap: GRAPH_COLUMN_GAP,
      children: [
        { type: "svg", svg: chunk.svg, height: chunk.height },
        { type: "list", items },
      ],
    });

    cursor = chunkEnd;
  }

  return blocks;
}

async function renderEditorPreview(): Promise<ViewNode> {
  const root = await syncWorkspace();
  editorPreviewActive = true;
  const cfg = readPluginConfig();
  const repos = await ensureRepos(false, root);
  if (activeWorkspaceRoot !== root) return renderEditorPreview();

  if (repos.length === 0) {
    return {
      type: "stack",
      gap: 8,
      children: [
        {
          type: "empty",
          icon: "branch",
          text: `No Git repository found within depth ${cfg.maxDepthOfRepoSearch}. Increase plugins.git-graph.maxDepthOfRepoSearch in settings if your repos are nested deeper.`,
        },
        {
          type: "button",
          label: "Retry",
          onClick: () => {
            reposLoaded = false;
            editorData = null;
            previews.refresh("git-graph.editor");
          },
        },
      ],
    };
  }

  const selected = selectedRepositories(repos);
  const loadOptions = { ...query, limit: editorLimit, skip: 0, showTags: cfg.showTags };
  const loadKey = JSON.stringify([root, selected, loadOptions]);
  if (editorData?.key !== loadKey) {
    editorData = { key: loadKey, request: loadCommitTimeline(selected, loadOptions) };
  }
  const requested = editorData;
  const data = await requested.request;
  if (editorData !== requested || activeWorkspaceRoot !== root) return renderEditorPreview();

  const localBranches = new Set<string>();
  const remoteBranches = new Set<string>();
  for (const repo of data.repositories) {
    if (repo.branches.includes(repo.headBranch)) localBranches.add(repo.headBranch);
    repo.branches.forEach((branch) => localBranches.add(branch));
    repo.remoteBranches.forEach((branch) => remoteBranches.add(branch));
  }
  const branchOptions = [...new Set(["Show All", ...localBranches, ...(query.showRemoteBranches ? remoteBranches : [])])];
  const selectedBranchLabel = query.branch === "__all__" ? "Show All" : query.branch;

  const allSelected = repos.length > 0 && selected.length === repos.length;
  const selectedRoots = new Set(selected.map((repo) => repo.root));
  const toolbarChildren: ViewNode[] = [];
  if (repos.length > 1 || selected.length === 0) {
    const repoLabels = new Set(repos.map((repo) => repo.label));
    const allOption = repoLabels.has(ALL_REPOS_OPTION) ? `All (${repos.length})` : ALL_REPOS_OPTION;
    const repoSelectValue = allSelected
      ? allOption
      : selected.length === 0
        ? REPO_PLACEHOLDER_OPTION
        : `${selected.length} selected`;
    const repoOptions: string[] = [];
    const repoSelectActions = new Map<string, () => Promise<void>>();
    if (!allSelected) repoOptions.push(repoSelectValue);
    repoOptions.push(allOption);
    repoSelectActions.set(allOption, () => setRepoSelection("all"));
    for (const repo of repos) {
      const option = !allSelected && selectedRoots.has(repo.root)
        ? `${CHECKED_PREFIX}${repo.label}`
        : repo.label;
      repoOptions.push(option);
      repoSelectActions.set(option, () => {
        if (allSelected) return setRepoSelection([repo.root]);
        const nextRoots = new Set(selectedRoots);
        if (nextRoots.has(repo.root)) nextRoots.delete(repo.root);
        else nextRoots.add(repo.root);
        return setRepoSelection(nextRoots.size === repos.length ? "all" : [...nextRoots]);
      });
    }
    toolbarChildren.push(
      { type: "text", text: "Repo:", bold: true, size: 12 },
      {
        type: "select",
        value: repoSelectValue,
        options: repoOptions,
        onChange: (val) => repoSelectActions.get(val)?.(),
      }
    );
  }

  toolbarChildren.push(
    { type: "text", text: "Branches:", bold: true, size: 12 },
    {
      type: "select",
      value: branchOptions.includes(selectedBranchLabel) ? selectedBranchLabel : "Show All",
      options: branchOptions,
      onChange: (val) => {
        query.branch = val === "Show All" ? "__all__" : val;
        editorLimit = cfg.maxCommits;
        editorSelectedKey = null;
        editorData = null;
        previews.refresh("git-graph.editor");
      },
    },
    {
      type: "checkbox",
      label: "Show Remote Branches",
      checked: query.showRemoteBranches,
      onChange: (checked) => {
        query.showRemoteBranches = checked;
        if (!checked && remoteBranches.has(query.branch) && !localBranches.has(query.branch)) {
          query.branch = "__all__";
          editorSelectedKey = null;
        }
        editorLimit = cfg.maxCommits;
        editorData = null;
        previews.refresh("git-graph.editor");
      },
    },
    {
      type: "button",
      label: query.search ? `Search: ${query.search}` : "Search",
      primary: searchOpen || Boolean(query.search),
      onClick: () => {
        searchOpen = !searchOpen;
        previews.refresh("git-graph.editor");
      },
    },
    ...(selected.length ? [{ type: "button" as const, label: "Fetch", onClick: () => actionFetch(selected) }] : []),
    {
      type: "button",
      label: "Refresh",
      onClick: () => {
        reposLoaded = false;
        detailsCache.clear();
        editorData = null;
        updateStatusBar();
        previews.refresh("git-graph.editor");
      },
    }
  );

  if (repos.length === 1 && data.single?.repoName) {
    toolbarChildren.push({ type: "text", text: data.single.repoName, muted: true, size: 11.5 });
  }
  const shownCommits = data.commits.length.toLocaleString();
  const totalCommits = data.commitCount?.toLocaleString();
  const countLabel = data.hasMore
    ? totalCommits ? `${shownCommits} of ${totalCommits} commits` : `${shownCommits} commits shown`
    : `${shownCommits} ${data.commits.length === 1 ? "commit" : "commits"}`;
  toolbarChildren.push({ type: "text", text: countLabel, muted: true, size: 11.5 });

  const toolbar: ViewNode = {
    type: "row",
    gap: 8,
    children: toolbarChildren,
  };

  const rootChildren: ViewNode[] = [toolbar];

  if (repos.length > 1 && selected.length > 0 && !allSelected) {
    const tagButtons: Array<ViewNode & { type: "button" }> = selected.map((repo) => ({
      type: "button",
      label: `${repo.label} ×`,
      onClick: () => setRepoSelection(selected.filter((r) => r.root !== repo.root).map((r) => r.root)),
    }));
    if (selected.length > 1) {
      tagButtons.push({
        type: "button",
        label: "Clear",
        onClick: () => setRepoSelection([]),
      });
    }
    let rowItems: ViewNode[] = [];
    let rowWidth = 0;
    for (const tag of tagButtons) {
      const tagWidth = measureTextWidth(tag.label, TAG_FONT_SIZE) + TAG_PADDING_X;
      const nextWidth = rowItems.length > 0 ? rowWidth + TAG_GAP + tagWidth : tagWidth;
      if (rowItems.length > 0 && nextWidth > TAG_ROW_MAX_WIDTH) {
        rootChildren.push({ type: "row", gap: TAG_GAP, children: rowItems });
        rowItems = [tag];
        rowWidth = tagWidth;
      } else {
        rowItems.push(tag);
        rowWidth = nextWidth;
      }
    }
    if (rowItems.length > 0) {
      rootChildren.push({ type: "row", gap: TAG_GAP, children: rowItems });
    }
  }

  if (searchOpen || query.search) {
    const searchRowChildren: ViewNode[] = [
      { type: "text", text: "Find:", muted: true, size: 12 },
      {
        type: "input",
        value: query.search,
        placeholder: "Filter commits by message (Enter)…",
        onSubmit: (val) => {
          query.search = val.trim();
          editorLimit = cfg.maxCommits;
          editorSelectedKey = null;
          editorData = null;
          previews.refresh("git-graph.editor");
        },
      },
    ];
    if (query.search) {
      searchRowChildren.push({
        type: "button",
        label: "Clear",
        onClick: () => {
          query.search = "";
          editorLimit = cfg.maxCommits;
          editorSelectedKey = null;
          editorData = null;
          previews.refresh("git-graph.editor");
        },
      });
    }
    searchRowChildren.push({
      type: "button",
      label: "×",
      onClick: () => {
        searchOpen = false;
        if (query.search) {
          query.search = "";
          editorLimit = cfg.maxCommits;
          editorSelectedKey = null;
          editorData = null;
        }
        previews.refresh("git-graph.editor");
      },
    });
    rootChildren.push({ type: "row", gap: 6, children: searchRowChildren });
  }

  rootChildren.push({ type: "divider" });

  const { commits, single } = data;
  const hasUncommitted = Boolean(single?.uncommitted.total);
  const mergedWorkingTrees = data.merged ? data.repositories.filter((repo) => repo.uncommitted.total > 0) : [];
  for (const issue of data.issues) rootChildren.push({ type: "text", text: issue, muted: true });
  for (const repo of mergedWorkingTrees) {
    const key = repositoryCommitKey(repo.root, "__uncommitted__");
    const item = makeUncommittedListItem(repo, key);
    const label = selected.find((source) => source.root === repo.root)?.label ?? repo.repoName;
    rootChildren.push({ type: "list", items: [{ ...item, label: `[${label}] ${item.label}` }] });
    if (editorSelectedKey === key) {
      rootChildren.push(buildInlineUncommittedDrawer(repo, undefined, isDarkMode(), cfg.compactFolders));
    }
  }

  if (commits.length === 0 && !hasUncommitted) {
    let text = "No commits match the current filter.";
    if (selected.length === 0) text = "Select at least one repository.";
    else if (data.issues.length === selected.length) text = "Could not load commit history.";
    rootChildren.push({ type: "empty", icon: "branch", text });
    return { type: "stack", gap: 6, children: rootChildren };
  }

  const dark = isDarkMode();
  let history = historyCache.get(data);
  if (!history || history.dark !== dark || history.dateFormat !== cfg.dateFormat) {
    history = { layout: computeGraphLayout(commits), dark, dateFormat: cfg.dateFormat, ranges: new Map() };
    historyCache.set(data, history);
  }
  const { layout, ranges } = history;
  const historyBlocks = (start: number, end: number, includeUncommitted: boolean) => {
    const key = `${start}:${end}:${includeUncommitted}`;
    const cached = ranges.get(key);
    if (cached) return cached;
    const blocks = buildCommitRangeBlocks(data, layout, start, end, includeUncommitted, cfg, dark);
    if (cfg.dateFormat !== "relative") {
      if (ranges.size >= 6) ranges.clear();
      ranges.set(key, blocks);
    }
    return blocks;
  };
  const headerGraph = renderGraphHeaderSvg(layout.maxCols, dark);
  rootChildren.push(
    {
      type: "row",
      gap: GRAPH_COLUMN_GAP + 8,
      children: [
        { type: "svg", svg: headerGraph.svg, height: headerGraph.height },
        {
          type: "row",
          gap: 10,
          children: [
            { type: "text", text: "Description", bold: true, size: 11.5 },
            { type: "text", text: "·  Date  ·  Author  ·  Commit", muted: true, size: 11 },
          ],
        },
      ],
    },
    { type: "divider" }
  );

  const graphSections: ViewNode[] = [];

  if (editorSelectedKey === "__uncommitted__" && single && hasUncommitted) {
    graphSections.push(...historyBlocks(0, 0, true));
    graphSections.push(buildInlineUncommittedDrawer(single, layout, dark, cfg.compactFolders));
    if (commits.length > 0) {
      graphSections.push(...historyBlocks(0, commits.length, false));
    }
  } else {
    const selIdx = editorSelectedKey ? commits.findIndex((c) => c.hash === editorSelectedKey) : -1;
    if (selIdx >= 0) {
      const headIdx = single ? commits.findIndex((c) => c.hash === single.headHash) : -1;
      const drawerDashedCol = hasUncommitted && headIdx >= 0 && selIdx < headIdx ? layout.rows[headIdx].col : undefined;
      graphSections.push(...historyBlocks(0, selIdx + 1, hasUncommitted));
      graphSections.push(buildInlineCommitDrawer(data.entries[selIdx], commits[selIdx].hash, selIdx, layout, dark, cfg.compactFolders, drawerDashedCol));
      if (selIdx + 1 < commits.length) {
        graphSections.push(...historyBlocks(selIdx + 1, commits.length, false));
      }
    } else {
      graphSections.push(...historyBlocks(0, commits.length, hasUncommitted));
    }
  }

  rootChildren.push({ type: "stack", gap: GRAPH_STACK_GAP, children: graphSections });

  if (data.hasMore) {
    rootChildren.push({
      type: "row",
      gap: 8,
      children: [
        {
          type: "button",
          label: "Load More Commits",
          onClick: () => {
            editorLimit += cfg.maxCommits;
            editorData = null;
            previews.refresh("git-graph.editor");
          },
        },
      ],
    });
  }

  return { type: "stack", gap: 4, children: rootChildren };
}

async function openEditorGraph() {
  await syncWorkspace();
  const cfg = readPluginConfig();
  if (editorData === null) {
    query.showRemoteBranches = cfg.showRemoteBranches;
    editorLimit = cfg.maxCommits;
  }
  const stubPath = await resolveStubPath();
  activeStubPath = stubPath;

  const [existingDocs, st] = await Promise.all([workspace.documents(), workspace.stat(stubPath)]);
  const alreadyOpen = existingDocs.some((d) => d.path === stubPath);
  if (!alreadyOpen) editorPreviewActive = false;

  if (!st) {
    await workspace.writeFile(stubPath, "Git Graph tab for Mayoi.\n");
  }

  await workspace.open(stubPath);

  if (alreadyOpen && !editorPreviewActive) {
    await previews.refresh("git-graph.editor");
    if (!editorPreviewActive) {
      await new Promise((resolve) => setTimeout(resolve, 340));
    }
    if (editorPreviewActive) return;
  }

  if (!editorPreviewActive) {
    await commands.run("view.togglePreview");
  } else {
    await previews.refresh("git-graph.editor");
  }
}

function scheduleRefresh() {
  if (!editorPreviewActive) return;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refreshView();
  }, 250);
}

previews.register("git-graph.editor", () => renderEditorPreview());

commands.register("git-graph.open", openEditorGraph);
commands.register("git-graph.refresh", async () => {
  await syncWorkspace();
  if (editorPreviewActive) {
    await refreshView(true);
    await updateStatusBar();
  } else {
    await openEditorGraph();
  }
});
commands.register("git-graph.selectRepo", promptSelectRepo);

events.on("editor.close", (e) => {
  if (activeStubPath && e.path === activeStubPath) {
    editorPreviewActive = false;
    editorData = null;
    editorSelectedKey = null;
    expandedBodyCommit = null;
    detailsCache.clear();
  }
});

events.on("git.changed", () => {
  scheduleRefresh();
});

events.on("workspace.changed", () => {
  updateStatusBar();
});

events.on("theme.changed", (e) => {
  lastThemeDark = !!e.dark;
  if (editorPreviewActive) previews.refresh("git-graph.editor");
});

events.on("settings.changed", () => {
  reposLoaded = false;
  updateStatusBar();
  scheduleRefresh();
});

export function activate() {
  query.showRemoteBranches = readPluginConfig().showRemoteBranches;
  updateStatusBar();
}
