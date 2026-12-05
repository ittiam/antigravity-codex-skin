# antigravity-forest-skin

幽林深色与草墨石砚两套皮肤的独立 Antigravity 主题插件。

它自带 CDP 注入 daemon 与运行时，不依赖 `antigravity-codex-theme` 的 CSS、JS 或注入器；安装到
`%LOCALAPPDATA%\AntigravityForestSkin`，通过独立自启动项运行。

## 皮肤

| 皮肤 | 模式 | 主色 | 背景 |
|---|---|---|---|
| 默认 default | 日间 / 夜间 | 恢复 Antigravity 原生配色 | 跟随宿主 |
| 草墨石砚 meadow | 日间 | `#386B4B` | `#F4F7F2` |
| 幽林深色 forest-night | 夜间 | `#469155` | `#082614` |

幽林深色按三级层次取色：工作区 `#082614` 最深，侧栏 `#16352A`，头部 `#1D4033` 最亮。
侧栏主文字 `#EAF3EF`，会话行 `#B0C3BA`，选中/悬浮 `#21463A`，新建对话 `#26503F`，
强调绿 `#62C9A8`，边框 `#2E5142`。

两套皮肤同时覆盖系统设置、概览与更多菜单、对话列表、活动视图、工具提示、Markdown 预览、
蜂群协作面板，以及 Amark MCP App iframe 的调色板、滚动条与 Markdown 分隔线。

## 侧边栏增强

完整移植 [`wysxxx/antigravity-sidebar-enhance`](https://github.com/wysxxx/antigravity-sidebar-enhance)
1.1.0 的侧边栏能力，只注入 Antigravity 主窗口，不进入插件 iframe：

- **最近任务**：在「项目管理」标题右侧新增小铃铛，原位切换为按「进行中 / 今天 / 昨天 / 更早」
  分组的最近 15 条对话；标题与所属项目名同排显示，悬停浮现归档/停止、置顶、更多三个操作。
- **原生操作菜单**：右键或 `⋮` 打开重命名、置顶/取消置顶、标记已读/未读、复制名称/ID/项目名、
  向右/向下分屏、归档、删除（带确认弹窗）；支持 `Enter` / `Space` 打开当前行。
- **折叠项目角标**：项目折叠时，在项目名右侧显示待处理、运行中（四点动画/后台计时）和已完成未读角标。
- **独立开关**：系统设置 → 外观界面底部新增「侧边栏最近任务切换」和「折叠项目状态角标」，
  偏好保存在 `localStorage` 的 `ag-forest-sidebar-prefs`，多窗口同步。

运行时可通过主窗口控制台检查或切换：

```js
window.__agForestSidebar.get()
window.__agForestSidebar.setRecent(true) // 切到最近任务
window.__agForestSidebar.setRecent(false) // 回到项目管理
window.__agForestSidebar.set({ folderStatus: false })
```

## 会话分支与原位编辑

移植 [`WhiteBr1ck/agy-powertools`](https://github.com/WhiteBr1ck/agy-powertools) 的会话分支与
原位编辑能力（MIT License，行为对齐 v2.19.16），使用宿主自身会话服务，不新增后端：

- **回答分支**：每条已完成的回答底部提供「分支到新聊天」，按该轮结束步点创建分支。
- **会话分支**：原生会话 `⋮` 菜单与最近任务菜单新增「分支会话」，从对话末尾创建分支。
- **自动命名**：新会话沿用原名称并追加递增编号，例如 `接口梳理 (1)`、`接口梳理 (2)`。
- **子智能体回退**：宿主拒绝直接从含子智能体轨迹的步点分支时，使用临时 side-question
  cascade 提升后再创建分支，随后清理临时会话。
- **原位编辑**：用户消息的复制按钮旁新增铅笔按钮；点击后把原生输入框移动到该消息下方，
  恢复原消息的文字、附件与评论，发送时用 `conversationOnly` 回退并从该轮重新生成。
- **编辑生命周期**：支持 `Enter` / 设置中的 `Ctrl/Cmd+Enter`、`Shift+Enter` 换行、`Esc`
  取消、发送中锁定、失败草稿保留，以及切换会话时挂起并在返回后恢复编辑。
- **轮次守卫**：宿主仍在运行同一会话时拒绝回退与重发，并提示等待当前轮次结束，避免撕裂轨迹。
- **输入框恢复**：流式结束时宿主可能替换输入框；插件会找回新挂载的输入框恢复草稿与附件，
  找不到时暂存并在后续挂载时重试，不再把旧输入框插回已卸载的位置。
- **失败保留**：回退成功后发送失败，编辑内容回到底部输入框；回退失败则保留编辑记录，可继续修改或取消。
- **独立开关**：系统设置 → 外观界面底部新增「会话分支」与「消息原位编辑」，偏好保存在
  `localStorage` 的 `ag-forest-powertools-prefs`，多窗口同步。

运行时可通过主窗口控制台检查或切换：

```js
window.__agForestPowerTools.get()
window.__agForestPowerTools.set({ edit: false })
window.__agForestPowerTools.sync()
window.__agForestNativeBridge.getSymbols() // 查看宿主压缩符号解析结果
```

宿主把 protobuf schema 与 Lexical 转换函数压缩成短全局名，名称会随版本变化。插件在首次执行
分支或编辑时按函数特征解析，不使用固定变量名；宿主结构不匹配时按钮静默降级，不影响原生会话。

## 输入效率

移植 `agy-powertools` 的输入增强能力，全部在主窗口内运行，不改写宿主的输入组件：

- **长文本粘贴**：粘贴 2000 字符以上的文本时，收起为 `pasted-N.txt` 原生附件，不占用输入框；
  超过 1 MiB 的文本改由本机文件桥落盘，并以原生文件引用插入。
- **大文件拖入 / 粘贴**：拖入或粘贴超过 20 MiB 的文件时，不把内容塞进对话，而是插入原生文件引用；
  宿主可读取本机路径时，非媒体大文件仍交给原生上传，避免重复转存。
- **并行分流**：普通文件转发与大文件引用同时进行，且转发前校验输入框仍是同一会话的同一个编辑器。
- **侧边栏拖入文件夹**：把文件夹拖到侧边栏即用宿主项目服务创建项目；已存在同名同路径项目时
  直接定位，可选置顶并高亮。
- **文件右键菜单**：文件链接与文件树节点提供「引用到输入框 / 打开方式 / 打开所在文件夹 /
  复制文件 / 复制路径」，打开方式会列出本机检测到的编辑器与终端。
- **SSH 粘贴**：粘贴形如 `ssh user@host -p 22` 的命令时，只把 `user@host:port` 交给宿主
  连接面板，密码与后续命令不会进入对话。
- **独立开关**：系统设置 → 外观界面底部新增「长文本粘贴」「大文件拖入」「侧边栏文件夹」
  「文件右键菜单」「SSH 粘贴」五个开关，偏好保存在 `localStorage` 的 `ag-forest-input-prefs`。

运行时接口：

```js
window.__agForestInputTools.get()
window.__agForestInputTools.set({ paste: false })
window.__agForestInputTools.sync()
```

**文件桥安全性**：输入效率需要把粘贴文本落到本机磁盘、调用系统「打开方式」和剪贴板，因此
daemon 会启动一个只能从 `127.0.0.1` 访问的随机端口 HTTP RPC，并用 48 位随机 token
（请求头 `x-ag-forest-token`）校验；仅允许 `POST` / `OPTIONS`，只把地址和 token 注入
主窗口，plugin:// 与 Amark iframe 拿不到。落盘目录为
`%LOCALAPPDATA%\AntigravityForestSkin\data\pasted-text`，单文件上限 32 MiB，自动清理到
最多 50 个 / 128 MiB；可执行文件不会直接执行，批处理敏感字符会被拒绝。

## 工作原理

```
Antigravity (--remote-debugging-port=0)
        │  DevToolsActivePort
        ▼
daemon/forest-skin.mjs ── /json/list ──► 主窗口 page + plugin:// / blob: iframe
        │
        ├─ Page.addScriptToEvaluateOnNewDocument  新文档自动注入
        └─ Runtime.evaluate                        当前文档立即注入
```

注入内容按目标拆分：

1. `skin/skin.css` + `skin/settings.css`：主窗口的两套皮肤与系统设置弹窗样式，所有颜色变量自带
   `!important`，不依赖任何主题插件的基座样式。
2. `skin/plugin.css`：只进入 `plugin://` iframe，保留蜂群页需要的字体轴、主题变量与 `--sw-*`
   调色板，不加载主窗口的布局、菜单和弹窗规则。
3. `skin/skin.js`：只维护自有属性 `data-ag-os`、`data-ag-skin`、`data-ag-skin-mode`，
   不读写 `data-ag-preset` / `data-ag-theme-mode`，因此不会被其它主题插件的清理逻辑干扰。
   CSS 选择器同样只匹配自有属性，不要求 codex-theme 安装或运行。
4. `skin/amark.css` + `skin/amark.js`：Amark 是 MCP App 的 `blob:` iframe，target 标题在
   加载时不稳定。daemon 会对所有非 `plugin://` iframe 注入识别脚本，只有页面标题或
   `vmark` 根结构确认是 Amark 时，才打上 `data-ag-amark` 并挂载样式。
5. `skin/sidebar-enhance.css` + `skin/sidebar-enhance.js`：只随主窗口 page 注入，读取
   React Fiber / Redux 中的会话状态，复用宿主自身的路由与会话服务；plugin:// 与 Amark
   iframe 不加载这部分运行时。
6. `skin/native-bridge.js` + `skin/power-tools.css` + `skin/power-tools.js`：同样只进入
   主窗口 page，负责宿主压缩符号探测、会话分支与原位编辑状态机；plugin:// 与 Amark
   iframe 不加载。
7. `skin/input-tools.js` + daemon 的文件桥：同样只进入主窗口 page，负责长文本粘贴、
   大文件拖入、侧边栏文件夹、文件右键菜单与 SSH 粘贴；plugin:// 与 Amark iframe 不加载，
   也不持有文件桥地址。

明暗判断优先读取 Antigravity 自身的 `body` class 与 `color-scheme`；`plugin://` iframe
由 daemon 把主窗口当前模式写入 `__AG_FOREST_SKIN_FORCED_MODE__` 后跟随。

Amark 样式只依赖它的公共调色板变量（`--bg-primary`、`--border-primary` 等）与
`vmark` / `ProseMirror` 结构，不再改写 `~/.gemini/config/plugins/amark/ui/app.html`。
因此 Amark 升级覆盖自身文件后，只要插件结构没有变化，daemon 就会自动恢复皮肤样式。

## 安装

要求 Node.js 22+（使用全局 `WebSocket`）与带调试端口的 Antigravity。

```powershell
pwsh -File install.ps1
```

安装脚本会：

1. 复制 `skin/`、`daemon/` 与 `tools/verify-standalone.mjs` 到
   `%LOCALAPPDATA%\AntigravityForestSkin\current`。
2. 生成隐藏窗口启动器 `run-daemon.vbs`。
3. 注册 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\AntigravityForestSkin`。
4. 立即启动 daemon，并检查 `%APPDATA%\Antigravity\DevToolsActivePort`。

如果 Antigravity 的快捷方式还没有调试参数，用以下任一方式补上：

```powershell
# 自动给桌面/开始菜单/任务栏的 Antigravity 快捷方式追加参数
pwsh -File install.ps1 -PatchShortcuts
```

或手动在快捷方式属性的“目标”末尾加：

```
 --remote-debugging-port=0
```

重启 Antigravity 后 daemon 会自动发现端口，不需要再次安装。

## 与 codex-theme 共存

本插件不依赖 codex-theme，也不会修改它的文件。两者同时开启皮肤会重复注入，建议把
`~/.gemini/antigravity/codex-theme/user/config.json` 的以下模块关掉：

```json
{
  "modules": {
    "theme": false,
    "customCss": false,
    "customJs": false
  }
}
```

中文、遥测、额度、活动视图等模块可以继续保留。修改后重启一次 codex-theme daemon，
它会重新注入不带主题的样式；皮肤由本插件接管。

如果只想验证独立插件，可临时停止 codex-theme daemon 并移除页面上的
`#ag-codex-theme`、`#ag-user-custom-style`，皮肤仍然完整生效。

## 热更新与切换

daemon 每 800ms 检查 `skin.css`、`settings.css`、`plugin.css`、`skin.js`、
`sidebar-enhance.css`、`sidebar-enhance.js`、`native-bridge.js`、`power-tools.css`、
`power-tools.js`、`input-tools.js`、`amark.css` 与 `amark.js` 的修改时间，保存后自动重注入，
不需要重启 Antigravity。文件桥代码
`daemon/file-bridge.mjs` 属于 daemon 进程，修改后需要重启 daemon。

皮肤入口在 Antigravity 的「系统设置 → 外观界面」卡片底部（日间皮肤 / 夜间皮肤），
每行都有「默认」选项，选中后停用皮肤样式表并恢复 Antigravity 原生明暗配色。
不再放在 Codex 主题设置面板。需要在运行时切换时，也可以在主窗口控制台执行：

```js
// 查看当前状态
window.__agForestSkin.get()

// 切换到 Antigravity 原生配色
window.__agForestSkin.set('light', 'default')
window.__agForestSkin.set('dark', 'default')

// 切换回皮肤（只有这两套）
window.__agForestSkin.set('light', 'meadow')
window.__agForestSkin.set('dark', 'forest-night')

// 重新按宿主明暗应用
window.__agForestSkin.refresh()
```

皮肤值同时写入 `localStorage` 的 `ag-skin-light` / `ag-skin-dark`，旧版设置可以直接沿用。

## 验证

Antigravity 运行且带调试端口时执行：

```powershell
npm run verify
```

脚本会通过 CDP 检查：

1. 主窗口自有属性与暗色计算样式（`#082614` / `#1D4033`）。
2. 移除 `#ag-codex-theme`、`#ag-user-custom-style` 后颜色仍由本插件提供。
3. 临时切到亮色时草墨石砚变量生效（`#F4F7F2` / `#EBF0EA`）。
4. `plugin://` iframe 跟随主窗口明暗。
5. Amark MCP App iframe 的运行时标记、调色板与编辑器背景。

验证过程会临时切换宿主亮色 class。需要额外验证页面 reload 后的自动注入时，
显式执行 `npm run verify -- --reload`；这会让 Antigravity 重载主窗口，可能触发重新登录，
执行前请先保存未保存内容。

## 字体

字体栈在 `skin/skin.css` 的字体引擎段：

- `Anthropic Serif` / `Anthropic Mono`：正文与代码
- `Sarasa UI SC`（更纱黑体 UI SC）：中文
- `Google Sans Flex`：可选

文件查看器代码区固定 `Maple Mono NF CN` 14px / 18px 行高，行号同步。
如果机器未安装对应字体，会按栈顺序回退。

## 文件结构

```
antigravity-codex-skin/
├─ install.ps1                 安装到 LOCALAPPDATA 并注册自启动
├─ uninstall.ps1               停止 daemon、移除自启动与安装目录
├─ package.json
├─ skin/
│  ├─ skin.css                 主窗口两套皮肤的基础样式
│  ├─ settings.css             系统设置弹窗、dialog 与设置页控件样式（仅主窗口）
│  ├─ plugin.css               plugin:// iframe 的字体轴、主题变量与蜂群调色板
│  ├─ skin.js                  frame 属性、标题栏同步、概览菜单打标
│  ├─ sidebar-enhance.css      侧边栏最近任务、操作菜单与折叠角标样式
│  ├─ sidebar-enhance.js       侧边栏增强运行时（仅主窗口）
│  ├─ native-bridge.js         宿主 Fiber / 压缩符号 / 分支与编辑器桥
│  ├─ power-tools.css          分支按钮、原位编辑与设置开关样式
│  ├─ power-tools.js           会话分支、原位编辑与设置运行时（仅主窗口）
│  ├─ input-tools.js           长文本粘贴、大文件拖入、文件夹项目、文件菜单（仅主窗口）
│  ├─ amark.css                Amark MCP App 调色板、滚动条与 Markdown 规则
│  └─ amark.js                 Amark blob iframe 识别与样式挂载
├─ daemon/
│  ├─ forest-skin.mjs          CDP 发现、注入、热更新、PID 管理
│  └─ file-bridge.mjs          127.0.0.1 文件桥（落盘 / 打开方式 / 剪贴板）
├─ theme/                      旧版来源，供 codex-theme/user 兼容对照；新安装不使用
├─ tests/
│  ├─ sidebar-enhance.test.mjs 侧边栏增强单元测试（node:test，零依赖）
│  ├─ power-tools.test.mjs     分支、原位编辑与设置单元测试
│  ├─ input-tools.test.mjs     输入效率单元测试
│  └─ file-bridge.test.mjs     文件桥单元测试
└─ tools/
   ├─ verify-standalone.mjs     CDP 运行时校验（主窗口 / iframe / 亮暗 / 刷新）
   ├─ window-border.ps1        Windows DWM 1px 窗口边框（可选）
   ├─ window-border.vbs
   ├─ install-startup.ps1      窗口边框自启（可选，与本插件 daemon 无关）
   └─ patch-amark-theme.ps1    旧版 Amark 文件补丁清理入口（不再修改 app.html）
```

`daemon/forest-skin.mjs` 刻意不叫 `daemon.mjs`：codex-theme 的旧实例扫描会把路径中含
`antigravity...\daemon.mjs` 的 Node 进程当成自己的 daemon 终止，改名后两者互不影响。

## 卸载

```powershell
pwsh -File uninstall.ps1
```

只停止本插件 daemon、移除 `AntigravityForestSkin` 自启动项并删除
`%LOCALAPPDATA%\AntigravityForestSkin`。工作区源码、codex-theme 配置与 Antigravity 安装包都不会被改动。
卸载后重启 Antigravity 恢复原生主题。

## 常见问题

**页面没有变化**

查看 `%LOCALAPPDATA%\AntigravityForestSkin\current\daemon.log`。若日志没有 `CDP port`，说明
Antigravity 没有以 `--remote-debugging-port=0` 启动；若日志有 `CDP port` 但没有
`injected page`，检查是否有其它主题插件在覆盖样式。

**窗口按钮颜色不对**

标题栏按钮区由 Electron `titleBarOverlay` 绘制，`skin.js` 会在每次明暗变化时读取
`--ag-titlebar-bg` 与 `--foreground` 同步。若仍不一致，确认 Antigravity 暴露了
`window.electronNative.setTitleBarOverlay`。

**Amark 面板仍是旧色**

Amark 跑在 `blob:` iframe 中，本插件会在识别到页面标题 `Amark` 或 `vmark` 根结构后
注入 `amark.css`。先确认 daemon 正在运行并重新打开 Amark 面板；不再需要修改或重打
Amark 的 `ui/app.html`。如果 Amark 后续更改了调色板变量名或 Markdown 根结构，才需要
同步调整 `skin/amark.css` / `skin/amark.js`。
