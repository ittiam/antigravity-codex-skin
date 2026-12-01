# antigravity-codex-skin

给 [antigravity-codex-theme](https://github.com/nkjDSLcvanv/antigravity-codex-theme) 增加两套皮肤，并移植上游 [chuanban-antigravity-theme-patch](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) 的字体引擎与指标胶囊配色。

| 皮肤 | 模式 | 主色 | 背景 |
|---|---|---|---|
| 草墨石砚 meadow | 日间 | `#386B4B` | `#F4F7F2` + 石灰岩纹理 |
| 幽林深色 forest-night | 夜间 | `#469155` | `#181B18`（侧栏 `#112820`） |

幽林深色的侧栏取值对齐 Qoder `mint-dark`：底色 `#112820`、主文字 `#EAF3EF`、会话行 `#788F85`、
选中胶囊 `#18362E`、导航悬浮 `#2B3731`、会话行悬浮 `#18362E`、强调绿 `#62C9A8`、边框 `#27332E`。
设置面板分段控件同样对齐
Antigravity 原生胶囊分段：容器 `#171A17`、选中块 `#313E33`、选中文字 `#EAEFEA`、未选中文字
`#C5CEC6`，32px 外高 / 26px 内块；设置面板左侧菜单悬浮复用选中底色 `#18362E`。
会话「更多」、标题栏「更多」、概览「自定义显示模块」、插件可见性、项目选项、模型/权限选择器、
设置面板选择器、活动视图筛选菜单与对话搜索弹窗等浮层统一为概览面板底色 `#112820` 与边框/分割线 `#27332E`。
概览行与所有菜单项悬浮同会话行 `#18362E`；会话行悬浮时右侧归档/置顶/更多按钮的渐隐遮罩同步为该底色，
避免露出灰块。活动视图选中卡片同样使用 `#18362E`，标题取选中绿 `#62C9A8`。新建对话悬浮为主题色文字 `#62C9A8`，配 12% 主题底与 38% 主题描边。

草墨石砚沿用同一组语义变量：上述浮层底色 `--sidebar` `#EBF0EA`、边框/分割线 `--sidebar-border`
`#D4DCD4`、菜单项与概览行悬浮 `--sidebar-secondary` `#D5E2D5`；活动视图选中卡片同步
`#D5E2D5`，标题取选中行主题绿 `#2D593D`，工作区 `#222723`、摘要 `#3A403B`。
活动视图开关选中态与「新建对话」悬浮统一为主题绿：浅绿底（`--color-green-400` 22% 混侧栏色）、
`--primary` `#386B4B` 文字与 50% 主题描边，替换原生蓝色开关。

所有 tooltip 统一为黑底白字：`#181818` 底、白色正文、12% 白描边，快捷键文字用 72% 白，
与原生提示条一致（覆盖 `.compact-tooltip` 的白色 bg-card 变体）。

## 安装

```powershell
pwsh ./install.ps1
```

手动方式：把 `theme/custom.css`、`theme/custom.js` 复制到
`%USERPROFILE%\.gemini\antigravity\codex-theme\user\`，再在 `codex-theme` 目录执行
`node install.mjs install`（或直接重启 Antigravity）。

## 为什么能扛住升级

皮肤只写进 `user/custom.css` 与 `user/custom.js`——这是 codex-theme 的官方扩展点，`core/` 升级不会覆盖它。
皮肤状态挂在自有的 `html[data-ag-skin]` / `html[data-ag-skin-mode]` 上，不复用 core 的 `data-ag-preset`，
因此 core 侧没有任何必须保留的改动。

`codex-theme` 升级后重跑一次 `install.ps1` 即可；即使不重跑，`user/` 里的两个文件通常也还在，皮肤会继续生效。

## 切换

设置 → Codex 主题 → 外观，四选一（Codex 纯白 / 草墨石砚 / Codex 炭灰 / 幽林深色）。

分组由 `custom.js` 注入到设置面板，core 没有这段 UI 时皮肤仍然工作，只是没有这个入口——改 `custom.js` 顶部的常量即可。

```js
const DEFAULT_LIGHT = 'meadow';
const DEFAULT_DARK  = 'forest-night';
```

默认值写在常量而不是读配置文件：Antigravity 的页面 origin 随调试端口变化，localStorage 会被隔离/清空，配置文件的 `preset` 又会被 core 归一化回 `codex-pure-white`，只有常量可靠。

## 字体

`custom.css` 的字体引擎依赖本机已安装的字体，缺哪个就退到栈里的下一个：

- `Anthropic Serif` / `Anthropic Mono` —— 正文与代码
- `Sarasa UI SC`（更纱黑体 UI SC）—— 中文
- `Google Sans Flex` —— 可选，未装则走 Sarasa

Windows 下走防冻结字体栈：`--font-sans` 里剔除了 `AgSarasaUI` 与 SuperTTC 同义族名，避免每遇到新字号就重新阻塞加载字形。

字体引擎会清空 codex-theme 生成的 `#ag-user-fonts`，所以设置面板里的「字体设置」不再生效，字体以 `custom.css` 为准。

## 与上游的差异

不是为了好看而改，都是为了在本机成立：

| 项 | 上游 | 这里 | 原因 |
|---|---|---|---|
| 宿主属性 | `data-ag-preset` / `data-ag-dark-preset` | `data-ag-skin` | 不跟 core 争 preset 归属 |
| 正文 | 实际计算为无衬线（`--font-sans !important` 盖掉了 serif 规则） | 保留 `Anthropic Serif` | 迁移 @font-face 的显式要求 |
| 侧栏底 | `#E9EDE9` | `#EBF0EA` | 与参考预览图的侧栏明度对齐 |
| 主画布 | 纹理直接铺 | 纹理 + `multiply` 底色 `#FBFDFA` | 纹理不透明，只改 `--background` 不会变暗 |
| 选中行文字 | 不变色 | `#2D593D`（暗色 `#62C9A8`） | 主题色 `#386B4B` 在胶囊底上只有 4.4:1；暗色取 Qoder mint |
| 会话行 hover | Tailwind 类解析成中性灰 | `var(--sidebar-muted)`（幽林深色与选中同底 `#18362E`） | 对齐企业微信的 12 阶色差与选中层级 |

## 窗口边框

Windows 的 1px 窗口边框不是网页画的，是 DWM 画的（Electron 的 `titleBarOverlay` 只管标题栏按钮区），
CSS 改不到。`tools/window-border.ps1` 用 `DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR=34)` 直接改：

| 皮肤 | 边框色 |
|---|---|
| 草墨石砚 | `#EBF0EA` |
| 幽林深色 | `#112820` |

明暗靠 `PrintWindow` 抓窗口自身像素判断（取左侧侧栏 x=60,y=300），所以窗口被遮挡或在屏幕外也能判断，
不依赖 CDP 端口。窗口重建后 HWND 会变，脚本常驻每 3 秒对一次。

```powershell
# 立刻生效一次
pwsh -File tools/window-border.ps1 -Once

# 注册开机自启（HKCU\...\Run，隐藏窗口）
pwsh -File tools/install-startup.ps1

# 取消
pwsh -File tools/install-startup.ps1 -Uninstall
```

不注册自启时，重启后边框会回到系统默认（白色）——网页部分的皮肤不受影响。

## 文件结构

`custom.css` 按段组织，改哪段看注释编号：

1. 字体引擎（@font-face、字体栈、win32 字重补偿、字重阶梯、正文 serif）
2. 草墨石砚
3. 幽林深色
4. 指标胶囊皮肤变体
5. 字体盾（压过 core 的字体规则）
6. 上游补齐规则（输入框 1px 蜡封线、行高、字重）
7. 兼容补丁（表格表头、滚动按钮、设置界面变量、侧栏三态）

## 说明

- 只在 Windows + Antigravity 2.x 上验证过。
- 滚动到底部按钮用了 `backdrop-filter` 液态玻璃，Electron 关闭合成时会退化成半透明纯色。
- 参考图底部那条橙红 `#D84A2F` 在 DOM 里查不到，属于 Electron 层，未处理。
