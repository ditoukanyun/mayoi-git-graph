# mayoi-git-graph

[English](./README.md) | 简体中文

为 Mayoi 打造的 Git Graph 插件，在编辑器区域直接提供交互式提交图谱、多仓库时间线、内联文件树、Diff 查看与常用 Git 操作。

> 要求：Mayoi `>= 0.20.0`

## 功能特性

- **交互式提交图谱**：基于 SVG 绘制分支连线、HEAD / 本地分支 / 远程分支 / Tag / Stash 标签，自动适配明暗主题
- **多仓库支持**：自动发现工作区下的子仓库，支持单仓库切换或多仓库合并时间线查看
- **内联提交详情与文件树**：点击任意提交或未提交改动展开详情抽屉，支持树形 / 列表切换与单子目录折叠
- **Diff 查看**：支持调用 Mayoi 原生 Diff 对比提交变更与工作区修改，二进制文件自动回退为 Patch 视图
- **常用 Git 操作**：Fetch、Checkout、新建分支、新建 Tag、Cherry-Pick、Revert、Reset（`soft` / `mixed` / `hard`）、复制 SHA 与分支名
- **筛选与搜索**：支持按分支筛选、控制远程分支显示以及按提交信息关键字搜索

## 安装

将仓库克隆到 Mayoi 的插件目录即可：

```bash
git clone https://github.com/ditoukanyun/mayoi-git-graph.git ~/.mayoi/plugins/git-graph
```

然后重启 Mayoi（或在插件管理中启用 **Git Graph**）。

## 使用方式

- **快捷键**：`Cmd + Option + G`（macOS） / `Ctrl + Alt + G`（Windows / Linux）
- **状态栏**：点击左下角 `Git Graph` 入口
- **插件菜单 / 命令面板**：
  - `View Git Graph`（`git-graph.open`）：打开 Git Graph
  - `Refresh Git Graph`（`git-graph.refresh`）：刷新视图与仓库列表
  - `Select Git Repository`（`git-graph.selectRepo`）：切换 / 选择 Git 仓库

## 配置项

在 Mayoi 的 `settings.json` 中通过 `plugins.git-graph.*` 配置：

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `maxDepthOfRepoSearch` | `number` | `2` | 搜索子目录 Git 仓库的最大深度（`0` 表示仅检查工作区根目录） |
| `maxCommits` | `number` | `100` | 每次加载的提交数量 |
| `showRemoteBranches` | `boolean` | `true` | 是否在图谱中显示远程分支 |
| `showTags` | `boolean` | `true` | 是否在提交上显示 Tag |
| `dateFormat` | `"datetime" \| "relative"` | `"datetime"` | 提交时间显示格式 |
| `compactFolders` | `boolean` | `true` | 文件树中是否折叠单子目录（如 `src / pages / basic`） |

## License

[MIT](./LICENSE)
