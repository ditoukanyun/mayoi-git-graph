# mayoi-git-graph

English | [简体中文](./README.zh-CN.md)

An interactive Git Graph plugin for Mayoi, bringing a commit graph, multi-repository timeline, inline file tree, native diffs, and common Git actions directly into the editor area.

> Requires Mayoi `>= 0.20.0`

## Features

- **Interactive Commit Graph**: SVG branch graph with HEAD, local/remote branch, tag, and stash badges, adapting to light and dark themes
- **Multi-Repo Support**: Automatically discovers nested Git repositories in your workspace with single-repo switching and merged multi-repo timeline views
- **Inline Commit Details & File Tree**: Click any commit or uncommitted changes row to inspect details and changed files in tree or list view (with compact folders)
- **Diff Viewer**: Opens Mayoi's native diff for commit and working tree changes, with automatic fallback to patch view for binary files
- **Git Actions**: Fetch, Checkout, Create Branch, Create Tag, Cherry-Pick, Revert, Reset (`soft` / `mixed` / `hard`), and Copy SHA / Branch
- **Filter & Search**: Filter by branch, toggle remote branches, and search commits by message

## Installation

Clone this repository into Mayoi's plugins directory:

```bash
git clone https://github.com/ditoukanyun/mayoi-git-graph.git ~/.mayoi/plugins/git-graph
```

Restart Mayoi or enable **Git Graph** in the Plugins manager.

## Usage

- **Shortcut**: `Cmd + Option + G` (macOS) / `Ctrl + Alt + G` (Windows / Linux)
- **Status Bar**: Click the `Git Graph` item in the bottom-left status bar
- **Plugins Menu / Command Palette**:
  - `View Git Graph` (`git-graph.open`): Open Git Graph
  - `Refresh Git Graph` (`git-graph.refresh`): Refresh graph and rescan repositories
  - `Select Git Repository` (`git-graph.selectRepo`): Switch or select Git repositories

## Settings

Configure under `plugins.git-graph.*` in Mayoi's `settings.json`:

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `maxDepthOfRepoSearch` | `number` | `2` | Maximum depth of subfolders to search for Git repositories (`0` = workspace root only) |
| `maxCommits` | `number` | `100` | Number of commits to load per page |
| `showRemoteBranches` | `boolean` | `true` | Show remote branches in the graph |
| `showTags` | `boolean` | `true` | Show tags on commits |
| `dateFormat` | `"datetime" \| "relative"` | `"datetime"` | Commit date display format |
| `compactFolders` | `boolean` | `true` | Compact single-child directories in the file tree (e.g. `src / pages / basic`) |

## License

[MIT](./LICENSE)
