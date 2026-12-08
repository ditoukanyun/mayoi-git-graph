import type { CommitNode, RefBadge } from "./git";

export const GRAPH_COLORS = [
  "#0085d9",
  "#d9008f",
  "#00a650",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#e11d48",
  "#65a30d",
  "#ea580c",
  "#0d9488",
];

const LANE_W = 12;
const PAD_X = 10;
const GRAPH_PAD_RIGHT = 8;

export interface LaneSlot {
  hash: string;
  color: number;
}

export interface CurveEdge {
  from: number;
  to: number;
  color: number;
}

export interface GraphRowLayout {
  col: number;
  color: number;
  hasTop: boolean;
  passThrough: { col: number; color: number }[];
  inCurves: CurveEdge[];
  outCurves: CurveEdge[];
  after: (LaneSlot | null)[];
}

export interface GraphLayout {
  rows: GraphRowLayout[];
  maxCols: number;
}

export interface GroupedRef {
  name: string;
  kind: "head" | "local" | "remote" | "tag" | "stash";
  remotes: string[];
}

export function graphWidth(maxCols: number): number {
  return Math.max(52, PAD_X + Math.max(1, maxCols) * LANE_W + GRAPH_PAD_RIGHT);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function measureTextWidth(text: string, fontSize: number, bold = false): number {
  let w = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code > 0x2e7f) {
      w += fontSize * 1.02;
    } else if ("ilI1.,:;'|! /()-".includes(ch)) {
      w += fontSize * 0.34;
    } else if ("ftjr".includes(ch)) {
      w += fontSize * 0.42;
    } else if ("WMmw@".includes(ch)) {
      w += fontSize * 0.85;
    } else if (code >= 65 && code <= 90) {
      w += fontSize * 0.68;
    } else {
      w += fontSize * 0.56;
    }
  }
  return Math.ceil(w * (bold ? 1.07 : 1.0) + 2);
}

function renderBranchGlyph(x: number, y: number, color: string): string {
  const xL = x + 5.5;
  const xR = x + 12.5;
  const yTop = y + 5;
  const yMid = y + 9.5;
  const yBot = y + 13;
  return [
    `<line x1="${xL}" y1="${yTop + 1.5}" x2="${xL}" y2="${yBot - 1.5}" stroke="${color}" stroke-width="1.5"/>`,
    `<path d="M ${xR} ${yTop + 1.5} C ${xR} ${yMid}, ${xL} ${yMid}, ${xL} ${yBot - 1.5}" fill="none" stroke="${color}" stroke-width="1.5"/>`,
    `<circle cx="${xL}" cy="${yTop}" r="1.7" fill="${color}"/>`,
    `<circle cx="${xR}" cy="${yTop}" r="1.7" fill="${color}"/>`,
    `<circle cx="${xL}" cy="${yBot}" r="1.7" fill="${color}"/>`,
  ].join("");
}

function renderTagGlyph(x: number, y: number, color: string): string {
  const cy = y + 9;
  return [
    `<path d="M ${x + 4} ${y + 5} L ${x + 9.5} ${y + 5} L ${x + 14} ${cy} L ${x + 9.5} ${y + 13.5} L ${x + 4} ${y + 9} Z" fill="none" stroke="${color}" stroke-width="1.4"/>`,
    `<circle cx="${x + 7}" cy="${y + 8}" r="1.2" fill="${color}"/>`,
  ].join("");
}

function measureRefTextWidth(text: string, fontSize: number, bold = false): number {
  // SVG font substitution can make ref names wider than the text estimate.
  const fallbackGlyphs = text.match(/[\u0080-\u2e7f]/g)?.length ?? 0;
  return Math.ceil(measureTextWidth(text, fontSize, bold) * 1.1 + fallbackGlyphs * fontSize * 0.35);
}

export function renderRefPillsSvg(
  refs: RefBadge[],
  laneColorHex: string,
  dark: boolean,
  rowHeight = 22
): string {
  const grouped = groupRefBadges(refs);

  const pillH = 18;
  const pillY = Math.round((rowHeight - pillH) / 2);
  const r = 3.5;
  const capW = 18;
  const padding = 2;
  const pillGap = 5;

  const pillBg = dark ? "#272b33" : "#f3f4f6";
  const defaultBorder = dark ? "#525866" : "#8b949e";
  const sepColor = dark ? "#4b5263" : "#cbd5e1";
  const textColor = dark ? "#f3f4f6" : "#111827";
  const remoteColor = dark ? "#cbd5e1" : "#374151";

  const parts: string[] = [];
  let x = padding;

  for (const g of grouped) {
    const isHeadBadge = g.kind === "head";
    const isTag = g.kind === "tag";
    const isRemoteOnly = g.kind === "remote";
    const isStash = g.kind === "stash";

    const capColor = isTag ? "#d97706" : isStash ? "#6b7280" : laneColorHex;
    const borderColor = isHeadBadge ? laneColorHex : isTag ? (dark ? "#b45309" : "#d97706") : defaultBorder;
    const borderW = isHeadBadge ? 1.35 : 1;

    const nameFontSize = 11.5;
    const remotes = g.remotes.join(", ");
    const nameSectionW = measureRefTextWidth(g.name, nameFontSize, isHeadBadge) + 11;
    const remoteSectionW = remotes ? measureRefTextWidth(remotes, 11) + 10 : 0;

    const pillW = capW + nameSectionW + remoteSectionW;

    parts.push(`<rect x="${x}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${r}" fill="${pillBg}"/>`);

    const capPath = `M ${x + r} ${pillY} L ${x + capW} ${pillY} L ${x + capW} ${pillY + pillH} L ${x + r} ${pillY + pillH} Q ${x} ${pillY + pillH} ${x} ${pillY + pillH - r} L ${x} ${pillY + r} Q ${x} ${pillY} ${x + r} ${pillY} Z`;
    if (isRemoteOnly) {
      parts.push(`<path d="${capPath}" fill="${capColor}" fill-opacity="0.16"/>`);
      parts.push(renderBranchGlyph(x, pillY, capColor));
      parts.push(`<line x1="${x + capW}" y1="${pillY + 0.5}" x2="${x + capW}" y2="${pillY + pillH - 0.5}" stroke="${sepColor}" stroke-width="1"/>`);
    } else if (isTag) {
      parts.push(`<path d="${capPath}" fill="${capColor}"/>`);
      parts.push(renderTagGlyph(x, pillY, "#ffffff"));
    } else {
      parts.push(`<path d="${capPath}" fill="${capColor}"/>`);
      parts.push(renderBranchGlyph(x, pillY, "#ffffff"));
    }

    const nameX = x + capW + 5.5;
    const nameY = pillY + 13;
    const fontWeight = isHeadBadge ? "700" : "500";
    const fontStyleAttr = isRemoteOnly ? ` font-style="italic"` : "";
    parts.push(
      `<text x="${nameX}" y="${nameY}" font-family="-apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif" font-size="${nameFontSize}" font-weight="${fontWeight}"${fontStyleAttr} fill="${textColor}">${escapeXml(g.name)}</text>`
    );

    if (remotes) {
      const sepX = x + capW + nameSectionW;
      parts.push(`<line x1="${sepX}" y1="${pillY + 0.5}" x2="${sepX}" y2="${pillY + pillH - 0.5}" stroke="${sepColor}" stroke-width="1"/>`);
      parts.push(
        `<text x="${sepX + 5}" y="${pillY + 12.8}" font-family="-apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif" font-size="11" font-style="italic" fill="${remoteColor}">${escapeXml(remotes)}</text>`
      );
    }

    parts.push(
      `<rect x="${x + 0.5}" y="${pillY + 0.5}" width="${pillW - 1}" height="${pillH - 1}" rx="${r}" fill="none" stroke="${borderColor}" stroke-width="${borderW}"/>`
    );

    x += pillW + pillGap;
  }

  const width = Math.max(padding * 2, x - pillGap + padding);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${rowHeight}" viewBox="0 0 ${width} ${rowHeight}">${parts.join("")}</svg>`;
}

export function renderGraphHeaderSvg(maxCols: number, dark: boolean): { svg: string; width: number; height: number } {
  const width = graphWidth(maxCols);
  const height = 22;
  const textColor = dark ? "#d1d5db" : "#374151";
  const borderColor = dark ? "#374151" : "#d1d5db";
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<text x="${Math.round(width / 2)}" y="15" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif" font-size="11.5" font-weight="600" fill="${textColor}">Graph</text>`,
    `<line x1="${width - 0.5}" y1="3" x2="${width - 0.5}" y2="${height - 3}" stroke="${borderColor}" stroke-width="1"/>`,
    `</svg>`,
  ].join("");
  return { svg, width, height };
}

function laneX(col: number): number {
  return PAD_X + col * LANE_W;
}

export function groupRefBadges(refs: RefBadge[]): GroupedRef[] {
  const localIndex = new Map<string, GroupedRef>();
  const out: GroupedRef[] = [];

  for (const r of refs) {
    if (r.kind === "head" || r.kind === "local") {
      const item: GroupedRef = { name: r.name, kind: r.kind, remotes: [] };
      localIndex.set(r.name, item);
      out.push(item);
    }
  }

  for (const r of refs) {
    if (r.kind === "remote") {
      const slash = r.name.indexOf("/");
      if (slash > 0) {
        const remoteName = r.name.slice(0, slash);
        const branchName = r.name.slice(slash + 1);
        const match = localIndex.get(branchName);
        if (match) {
          if (!match.remotes.includes(remoteName)) match.remotes.push(remoteName);
          continue;
        }
      }
      out.push({ name: r.name, kind: "remote", remotes: [] });
    } else if (r.kind === "tag" || r.kind === "stash") {
      out.push({ name: r.name, kind: r.kind, remotes: [] });
    }
  }

  return out;
}

export function computeGraphLayout(commits: CommitNode[]): GraphLayout {
  const active: (LaneSlot | null)[] = [];
  let nextColor = 0;
  const rows: GraphRowLayout[] = [];
  let globalMaxCols = 1;

  function allocLane(hash: string): number {
    for (let i = 0; i < active.length; i++) {
      if (active[i] === null) {
        active[i] = { hash, color: nextColor++ % GRAPH_COLORS.length };
        return i;
      }
    }
    active.push({ hash, color: nextColor++ % GRAPH_COLORS.length });
    return active.length - 1;
  }

  function trimTrailingNulls() {
    while (active.length > 0 && active[active.length - 1] === null) {
      active.pop();
    }
  }

  for (let idx = 0; idx < commits.length; idx++) {
    const c = commits[idx];
    const before = active.map((l) => (l ? { ...l } : null));

    const matchingCols: number[] = [];
    for (let i = 0; i < active.length; i++) {
      if (active[i] && active[i]!.hash === c.hash) {
        matchingCols.push(i);
      }
    }

    let col: number;
    let color: number;
    if (matchingCols.length > 0) {
      col = matchingCols[0];
      color = active[col]!.color;
    } else {
      col = allocLane(c.hash);
      color = active[col]!.color;
    }

    const inCurves: CurveEdge[] = [];
    for (let k = 1; k < matchingCols.length; k++) {
      const fromCol = matchingCols[k];
      inCurves.push({ from: fromCol, to: col, color: active[fromCol]!.color });
      active[fromCol] = null;
    }

    const outCurves: CurveEdge[] = [];
    const parents = c.parents || [];

    if (parents.length === 0) {
      active[col] = null;
    } else {
      const p0 = parents[0];
      const existingP0 = active.findIndex((l, i) => i !== col && l !== null && l.hash === p0);
      if (existingP0 >= 0) {
        outCurves.push({ from: col, to: existingP0, color });
        active[col] = null;
      } else {
        active[col] = { hash: p0, color };
        outCurves.push({ from: col, to: col, color });
      }

      for (let pIdx = 1; pIdx < parents.length; pIdx++) {
        const pk = parents[pIdx];
        const existingPk = active.findIndex((l) => l !== null && l.hash === pk);
        if (existingPk >= 0) {
          outCurves.push({ from: col, to: existingPk, color: active[existingPk]!.color });
        } else {
          const newCol = allocLane(pk);
          outCurves.push({ from: col, to: newCol, color: active[newCol]!.color });
        }
      }
    }

    const passThrough: { col: number; color: number }[] = [];
    for (let i = 0; i < before.length; i++) {
      if (!before[i]) continue;
      if (i === col || matchingCols.includes(i)) continue;
      passThrough.push({ col: i, color: before[i]!.color });
    }

    const hasTop = matchingCols.length > 0;
    const afterSnapshot = active.map((l) => (l ? { ...l } : null));
    const rowCols = Math.max(before.length, active.length, col + 1);
    if (rowCols > globalMaxCols) globalMaxCols = rowCols;

    rows.push({
      col,
      color,
      hasTop,
      passThrough,
      inCurves,
      outCurves,
      after: afterSnapshot,
    });

    trimTrailingNulls();
  }

  return { rows, maxCols: globalMaxCols };
}

export interface ChunkSvgOptions {
  commits: CommitNode[];
  layout: GraphLayout;
  startIndex: number;
  endIndex: number;
  includeUncommitted: boolean;
  hasUncommitted?: boolean;
  headHash: string;
  headHashes?: ReadonlySet<string>;
  dark: boolean;
  rowHeight?: number;
  rowGap?: number;
}

export function renderChunkSvg(opts: ChunkSvgOptions): { svg: string; width: number; height: number } {
  const rowH = opts.rowHeight ?? 22;
  const rowGap = opts.rowGap ?? 1;
  const pitch = rowH + rowGap;
  const width = graphWidth(opts.layout.maxCols);
  const totalRows = (opts.includeUncommitted ? 1 : 0) + (opts.endIndex - opts.startIndex);
  const height = Math.max(pitch, totalRows * pitch);
  const bgFill = opts.dark ? "#181a1f" : "#ffffff";
  const parts: string[] = [];

  const showDashedToHead = Boolean(opts.hasUncommitted || opts.includeUncommitted);
  const headIdx = showDashedToHead ? opts.commits.findIndex((c) => c.hash === opts.headHash) : -1;
  const headCol = headIdx >= 0 ? opts.layout.rows[headIdx].col : 0;
  const headLaneX = laneX(headCol);

  let visualRow = 0;

  if (opts.includeUncommitted) {
    const yMid = Math.floor(rowH / 2);
    if (headIdx >= 0) {
      parts.push(`<line x1="${headLaneX}" y1="${yMid}" x2="${headLaneX}" y2="${pitch}" stroke="#9ca3af" stroke-width="2" stroke-dasharray="3 2"/>`);
    }
    parts.push(`<circle cx="${headLaneX}" cy="${yMid}" r="4.2" fill="${bgFill}" stroke="#d97706" stroke-width="2"/>`);
    visualRow = 1;
  }

  for (let i = opts.startIndex; i < opts.endIndex; i++) {
    const c = opts.commits[i];
    const lr = opts.layout.rows[i];
    const yTop = visualRow * pitch;
    const yMid = yTop + Math.floor(rowH / 2);
    const yBot = Math.min(height, yTop + pitch);
    const cx = laneX(lr.col);
    const colHex = GRAPH_COLORS[lr.color];

    if (showDashedToHead && headIdx >= 0) {
      if (i < headIdx) {
        parts.push(`<line x1="${headLaneX}" y1="${yTop}" x2="${headLaneX}" y2="${yBot}" stroke="#9ca3af" stroke-width="2" stroke-dasharray="3 2"/>`);
      } else if (i === headIdx) {
        parts.push(`<line x1="${headLaneX}" y1="${yTop}" x2="${headLaneX}" y2="${yMid}" stroke="#9ca3af" stroke-width="2" stroke-dasharray="3 2"/>`);
      }
    }

    for (const pt of lr.passThrough) {
      const x = laneX(pt.col);
      parts.push(`<line x1="${x}" y1="${yTop}" x2="${x}" y2="${yBot}" stroke="${GRAPH_COLORS[pt.color]}" stroke-width="2"/>`);
    }

    if (lr.hasTop) {
      parts.push(`<line x1="${cx}" y1="${yTop}" x2="${cx}" y2="${yMid}" stroke="${colHex}" stroke-width="2"/>`);
    }

    for (const ic of lr.inCurves) {
      const x1 = laneX(ic.from);
      const x2 = laneX(ic.to);
      const cy1 = yTop + Math.round((yMid - yTop) * 0.8);
      const cy2 = yTop + Math.round((yMid - yTop) * 0.2);
      parts.push(`<path d="M ${x1} ${yTop} C ${x1} ${cy1}, ${x2} ${cy2}, ${x2} ${yMid}" fill="none" stroke="${GRAPH_COLORS[ic.color]}" stroke-width="2"/>`);
    }

    for (const oc of lr.outCurves) {
      const x1 = laneX(oc.from);
      const x2 = laneX(oc.to);
      if (x1 === x2) {
        parts.push(`<line x1="${x1}" y1="${yMid}" x2="${x2}" y2="${yBot}" stroke="${GRAPH_COLORS[oc.color]}" stroke-width="2"/>`);
      } else {
        const cy1 = yMid + Math.round((yBot - yMid) * 0.75);
        const cy2 = yMid + Math.round((yBot - yMid) * 0.2);
        parts.push(`<path d="M ${x1} ${yMid} C ${x1} ${cy1}, ${x2} ${cy2}, ${x2} ${yBot}" fill="none" stroke="${GRAPH_COLORS[oc.color]}" stroke-width="2"/>`);
      }
    }

    const isHead = c.hash === opts.headHash || opts.headHashes?.has(c.hash);
    const isMerge = c.parents.length > 1;
    if (isHead) {
      parts.push(`<circle cx="${cx}" cy="${yMid}" r="4.5" fill="${bgFill}" stroke="${colHex}" stroke-width="2.2"/>`);
      parts.push(`<circle cx="${cx}" cy="${yMid}" r="1.7" fill="${colHex}"/>`);
    } else if (isMerge) {
      parts.push(`<circle cx="${cx}" cy="${yMid}" r="3.6" fill="${bgFill}" stroke="${colHex}" stroke-width="2"/>`);
    } else {
      parts.push(`<circle cx="${cx}" cy="${yMid}" r="3.2" fill="${colHex}"/>`);
    }

    visualRow++;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height };
}

export function renderRailsSvg(
  afterLanes: (LaneSlot | null)[],
  maxCols: number,
  height: number,
  dashedCol?: number
): { svg: string; width: number; height: number } {
  const width = graphWidth(maxCols);
  const h = Math.max(40, Math.round(height));
  const parts: string[] = [];

  if (typeof dashedCol === "number") {
    const x = laneX(dashedCol);
    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#9ca3af" stroke-width="2" stroke-dasharray="3 2"/>`);
  }
  for (let i = 0; i < afterLanes.length; i++) {
    const slot = afterLanes[i];
    if (!slot) continue;
    const x = laneX(i);
    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="${GRAPH_COLORS[slot.color]}" stroke-width="2"/>`);
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}">${parts.join("")}</svg>`;
  return { svg, width, height: h };
}

export function renderRailsChunks(
  afterLanes: (LaneSlot | null)[],
  maxCols: number,
  totalHeight: number,
  dashedCol?: number
): { svg: string; width: number; height: number }[] {
  const maxSegment = 1000;
  const target = Math.max(40, Math.round(totalHeight));
  const chunks: { svg: string; width: number; height: number }[] = [];
  let remaining = target;
  while (remaining > 0) {
    const h = Math.min(maxSegment, remaining);
    chunks.push(renderRailsSvg(afterLanes, maxCols, h, dashedCol));
    remaining -= h;
  }
  return chunks;
}

export function renderSpacerSvg(height: number, width = 1): string {
  const h = Math.max(1, Math.round(height));
  const w = Math.max(1, Math.round(width));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#000000" fill-opacity="0"/></svg>`;
}

export function wrapLine(text: string, maxCols: number): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    if (!raw) {
      out.push("");
      continue;
    }
    let line = "";
    let cols = 0;
    for (const ch of raw) {
      const w = ch.charCodeAt(0) > 0x2e7f ? 2 : 1;
      if (cols + w > maxCols && line.length > 0) {
        out.push(line);
        line = ch;
        cols = w;
      } else {
        line += ch;
        cols += w;
      }
    }
    if (line.length > 0) out.push(line);
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatCommitDate(unixSec: number, mode: string): string {
  if (!unixSec) return "";
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (mode === "relative") {
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
    if (diff < 60) return "now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 2592000) return `${Math.floor(diff / 86400)}d ago`;
  }
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatFullDate(unixSec: number): string {
  if (!unixSec) return "";
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export type FileTreeNode<T> = {
  name: string;
  fullPath: string;
} & ({ isDir: true; children: FileTreeNode<T>[] } | { isDir: false; file: T });

export function buildFileTree<T extends { path: string }>(
  files: T[],
  compactFolders = true
): FileTreeNode<T>[] {
  const root: FileTreeNode<T> = { name: "", fullPath: "", isDir: true, children: [] };

  for (const f of files) {
    const segments = f.path.split("/").filter(Boolean);
    let cur = root;
    let acc = "";
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      acc = acc ? `${acc}/${seg}` : seg;
      const isLast = i === segments.length - 1;
      if (isLast) {
        cur.children.push({ name: seg, fullPath: f.path, isDir: false, file: f });
      } else {
        let next = cur.children.find((c) => c.isDir && c.name === seg);
        if (!next?.isDir) {
          next = { name: seg, fullPath: acc, isDir: true, children: [] };
          cur.children.push(next);
        }
        cur = next;
      }
    }
  }

  function sortTree(node: Extract<FileTreeNode<T>, { isDir: true }>): void {
    for (const ch of node.children) {
      if (ch.isDir) sortTree(ch);
    }
    node.children.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  function compactTree(nodes: FileTreeNode<T>[]): void {
    for (const node of nodes) {
      if (!node.isDir) continue;
      while (node.children.length === 1 && node.children[0].isDir) {
        const only = node.children[0];
        node.name = `${node.name} / ${only.name}`;
        node.fullPath = only.fullPath;
        node.children = only.children;
      }
      compactTree(node.children);
    }
  }

  sortTree(root);
  if (compactFolders) compactTree(root.children);
  return root.children;
}

export interface FlatTreeRow<T> {
  node: FileTreeNode<T>;
  ancestorHasNext: readonly boolean[];
  hasNext: boolean;
}

export function flattenFileTree<T>(nodes: FileTreeNode<T>[], collapsed: ReadonlySet<string>): FlatTreeRow<T>[] {
  const rows: FlatTreeRow<T>[] = [];
  function visit(siblings: FileTreeNode<T>[], ancestorHasNext: readonly boolean[]) {
    siblings.forEach((node, index) => {
      const hasNext = index < siblings.length - 1;
      rows.push({ node, ancestorHasNext, hasNext });
      if (node.isDir && !collapsed.has(node.fullPath)) {
        visit(node.children, [...ancestorHasNext, hasNext]);
      }
    });
  }
  visit(nodes, []);
  return rows;
}

export const FILE_TREE_INDENT = 20;

export function renderFileTreePrefix<T>(
  row: FlatTreeRow<T>,
  expanded: boolean,
  dark: boolean,
  height: number,
  status?: string
): { svg: string; width: number } {
  const indent = FILE_TREE_INDENT;
  const depth = row.ancestorHasNext.length;
  const x = depth * indent;
  const width = x + (row.node.isDir ? 5 : 16);
  const mid = Math.floor(height / 2);
  const guideColor = dark ? "#4b5563" : "#d0d5dd";
  const guides: string[] = [];

  for (const [level, hasNext] of row.ancestorHasNext.entries()) {
    const guideX = level * indent + 3.5;
    const isParent = level === depth - 1;
    if (isParent) {
      guides.push(`M ${guideX} 0 V ${row.hasNext || hasNext ? height : mid} M ${guideX} ${mid} H ${x + 2}`);
    } else if (hasNext) {
      guides.push(`M ${guideX} 0 V ${height}`);
    }
  }
  if (expanded) guides.push(`M ${x + 3.5} ${mid + 4} V ${height}`);

  const icon = status ? fileStatusIcon(status, dark, x, mid) : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <path d="${guides.join(" ")}" fill="none" stroke="${guideColor}"/>
    ${icon}
  </svg>`;
  return { svg, width };
}

const FILE_STATUS_COLORS: Record<string, readonly [label: string, light: string, dark: string]> = {
  A: ["Added", "#166534", "#86efac"],
  M: ["Modified", "#174ea6", "#93c5fd"],
  D: ["Deleted", "#991b1b", "#fca5a5"],
  R: ["Renamed", "#6b21a8", "#d8b4fe"],
  C: ["Copied", "#6b21a8", "#d8b4fe"],
  T: ["Type changed", "#854d0e", "#fde68a"],
  U: ["Untracked", "#0f766e", "#5eead4"],
  "!": ["Conflict", "#9a3412", "#fdba74"],
};

export interface FileRowStatus {
  status: string;
  detail: string | { additions: number; deletions: number };
}

function fileStatusColor(status: string, dark: boolean): string {
  const colors = FILE_STATUS_COLORS[status];
  return colors?.[dark ? 2 : 1] ?? (dark ? "#cbd5e1" : "#475569");
}

function fileStatusIcon(status: string, dark: boolean, x: number, mid: number): string {
  const color = fileStatusColor(status, dark);
  return `<path transform="translate(${x} ${mid - 11})" d="M 4 5.5 H 10.5 L 14 9 V 17 H 4 Z M 10.5 5.5 V 9 H 14"
    fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="1.2" stroke-linejoin="round"/>`;
}

export function renderFileStatusIcon(status: string, dark: boolean, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="${height}" viewBox="0 0 16 ${height}">${fileStatusIcon(status, dark, 0, Math.floor(height / 2))}</svg>`;
}

export function renderFileStatusColumn(
  rows: (FileRowStatus | undefined)[],
  dark: boolean,
  rowHeight: number
): { svg: string; height: number }[] {
  if (!rows.some(Boolean)) return [];
  const badgeWidth = 20;
  const detailX = badgeWidth + 6;
  let addedWidth = 0;
  let removedWidth = 0;
  let labelWidth = 0;
  for (const row of rows) {
    if (!row) continue;
    if (typeof row.detail === "string") {
      labelWidth = Math.max(labelWidth, measureTextWidth(row.detail, 11));
    } else {
      addedWidth = Math.max(addedWidth, measureTextWidth(`+${row.detail.additions}`, 11, true));
      removedWidth = Math.max(removedWidth, measureTextWidth(`-${row.detail.deletions}`, 11, true));
    }
  }
  const removedX = detailX + addedWidth + 8;
  const width = detailX + Math.max(labelWidth, addedWidth + 8 + removedWidth) + 10;
  const detailColor = dark ? "#cbd5e1" : "#667085";
  const top = Math.floor((rowHeight - 16) / 2);
  const baseline = top + 12;
  const chunks: { svg: string; height: number }[] = [];
  const rowsPerChunk = Math.max(1, Math.floor(920 / rowHeight));
  for (let start = 0; start < rows.length; start += rowsPerChunk) {
    const chunk = rows.slice(start, start + rowsPerChunk);
    const height = chunk.length * rowHeight;
    const badges = chunk.map((row, index) => {
      if (!row) return "";
      const label = FILE_STATUS_COLORS[row.status]?.[0] ?? "Changed";
      const color = fileStatusColor(row.status, dark);
      const stats = row.detail;
      const detail = typeof stats === "string"
        ? `<text x="${detailX}" y="${baseline}" fill="${detailColor}">${escapeXml(stats)}</text>`
        : `<text x="${detailX}" y="${baseline}" font-weight="${stats.additions ? 600 : 400}" fill="${stats.additions ? fileStatusColor("A", dark) : detailColor}">+${stats.additions}</text>
           <text x="${removedX}" y="${baseline}" font-weight="${stats.deletions ? 600 : 400}" fill="${stats.deletions ? fileStatusColor("D", dark) : detailColor}">-${stats.deletions}</text>`;
      return `<g transform="translate(0 ${index * rowHeight})">
        <title>${label}</title>
        <rect y="${top}" width="${badgeWidth}" height="16" rx="4" fill="${color}" fill-opacity="${dark ? 0.16 : 0.10}"/>
        <text x="${badgeWidth / 2}" y="${baseline}" text-anchor="middle" font-weight="700" fill="${color}">${escapeXml(row.status)}</text>
        ${detail}
      </g>`;
    }).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <g font-family="-apple-system, Helvetica, sans-serif" font-size="11">${badges}</g>
    </svg>`;
    chunks.push({ svg, height });
  }
  return chunks;
}
