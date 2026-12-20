# 角色计算器 1E 界面开发指南

适用于 `/character-calculator/damage?layout=1e` 的全局栏、六个模块及其弹窗、菜单和说明。去掉 `layout=1e` 可对照经典版。两套界面共用角色、方案和计算结果。本文只说明界面呈现与交互，计算、存储和导入规则由各自的功能规格维护。

**1E 的辨识点是深色框架、浅色内容、亮黄重点。** 深色区域交代当前位置和操作范围，浅色区域承载连续阅读和编辑，亮黄色标出当前选择、主要动作或关键结果。切换内容时，让用户刚刚看着的行和准备点击的按钮留在原位。

[布局入口](#新增功能先找落点) · [颜色与字体](#视觉基准与样式来源) · [控件](#控件怎样组合) · [浮层](#说明与弹窗) · [布局稳定性](#让布局在操作前后保持稳定) · [六模块与断点](#六个模块的布局与例外) · [验收](#提交前怎样检查)

## 新增功能先找落点

| 要做的事 | 选择的入口 | 保持稳定的部分 |
|---|---|---|
| 切换编辑角色、查看当前面板、保存或更新方案 | 复用顶部全局栏 | 角色槽、页面导航、当前模块 |
| 切换同一模块的工作方式 | 模块工具栏里的页签或分段选择 | 工具栏高度、右侧操作起点 |
| 筛选、排序、切换统计维度 | 放在所控制卡片的标题或已预留的筛选区 | 表头、数字列、图表中心 |
| 解释一项指标或显示数值来源 | 标题旁的问号、数值对应的说明浮层 | 原行高度、相邻操作的点击区域 |
| 查看逐招明细、编辑增益、调整配装条件 | 复用抽屉或居中弹窗 | 背景列宽、滚动位置、返回目标 |
| 长时间独立编辑 | 由用户主动进入专注模式，参考流程编排 | 数据、当前选择和退出后的普通模式布局 |

[页面入口][view] 判定 `arcade`，根节点为 `main.calculator-page.calc-arcade`。[计算器主页][page] 负责全局栏、`.arcade-rail` 和 `.calculator-workspace-scroll[data-section]`。[calculatorWorkspace.ts][workspace] 定义模块 ID、导航与现有操作。跨模块跳转用 `workspace.navigate(...)`，切换流程与打开方案库分别用 `workspace.selectFlow(...)`、`workspace.openLibrary()`。

- 全局栏第一排放角色槽、保存或更新、方案库与收起入口。第二排跟随编辑中角色，放面板摘要、影画、精炼、编辑、移除和单独隔开的清空全部配置。保留用户手动收起状态。
- 「编辑」进入角色编辑器。「面板导入」「词条导入」描述数据来源。「移除」作用于一个槽位，「清空全部配置」作用于当前工作区的整套配置。沿用现有确认交互，文案写清操作范围。
- 共享组件用现有 `arcade` 或 `workspace` 判断界面分支。修改样式先限定在 1E 根节点或专用弹层类里。切换布局后核对经典版的名称、按钮、浮层和滚动行为。

## 视觉基准与样式来源

[calculatorArcade.css][base] 管页面框架、导航、基础控件、菜单和浮层变量。[calculatorStatistics.css][shared] 还定义了六个模块共用的纸面、文字、弹窗和方案库样式。新控件优先引用下表变量。表里的取值方便辨认，变更时以对应样式表为准。

| 用途 | 直接复用 | 当前呈现 |
|---|---|---|
| 页面框架 | `--arc-black`、`--arc-rim`、`--arc-steel` | 近黑底 `#101113`、黑色轮廓 `#080909`、深灰斜向渐变 |
| 标题与正文 | `--arc-head`、`--arc-paper` | 深灰斜切叠细网点，正文由 `#f9f8f3` 过渡到 `#e7e8e4` |
| 正文与次要信息 | `--arc-ink`、`--arc-secondary`、`--arc-rule` | 主字 `#17191c`，辅助字 `#505359`，分隔线 `#181a1d25` |
| 主强调 | `--arc-yellow`、`--arc-solid` | 纯黄 `#ffe425` 画线、图标或数字。三段斜切黄底配深字，用于主按钮与明确选中态 |
| 浅底次操作 | `--arc-control`、`--arc-control-border`、`--arc-control-shadow` | 暖白 `#fffefa`、灰边 `#9a9da2`、轻微下投影 |
| 成片选中 | `--arc-selected`、`--arc-selected-border` | 浅黄 `#fff3b2`、金色 `#ae840c`，叠加勾选、标记或边线 |
| 主卡与内层 | `--arc-edge`、`--arc-shadow`、`--arc-panel-edge`、`--arc-panel-shadow` | 主卡 3 px 黑边、4 px 下投影，内层 2 px 深边、2 px 下投影 |
| 说明与下拉 | `--arc-popup-bg`、`--arc-popup-text`、`--arc-popup-border`、`--arc-popup-shadow` | `#1c1e21` 底、`#f6f6f3` 字、2 px 黄边，外加黑色轮廓和阴影 |
| 浮层选项 | `--arc-popup-radius`、`--arc-popup-item-radius`、`--arc-popup-hover`、`--arc-popup-selected-text` | 外框 16 px、选项 11 px 圆角，悬停深灰 `#43464b`，选中用黄底、`#141518` 字 |

**先查继承范围。** `--arc-paper`、`--arc-ink` 等挂在各模块根节点及部分独立弹层上。通过 `Teleport` 挂到 `body` 的元素可能只继承到公共浮层变量。新增独立弹窗时对照 `.arc-preset`、`.arc-team-effects`、`.arc-scheme-library` 的作用域，避免用全站 `button` 或 `dialog` 选择器补色。

### 卡片、字形与图标

- **卡片**　工作区底纹和装饰斜纹留在内容后方，装饰层设 `pointer-events: none`。主卡常用 18–28 px 圆角。统计总览和排行有更重的外框，内层列表用细分隔线。页面常规留白用 `--arc-pad`，当前为 `clamp(12px, 1.5vw, 26px)`。紧凑列表使用所在模块的间距。
- **标题**　深色卡头左侧用黄色圆形图标和白色粗斜标题，右侧放本卡操作。`--arc-heading-size` 为 18 px，共用弹窗标题基准为 19 px。正文用 Inter、Microsoft YaHei、PingFang SC 和系统无衬线字体。`--arc-display` 以 Archivo Black 为首选，主要用于总伤、排名和醒目数字。
- **数据**　普通标签与辅助文字分别用 `--arc-label-size` 13 px、`--arc-caption-size` 12 px。同列数字保持同一对齐边，使用 `font-variant-numeric: tabular-nums`。宽度至少 1680 px 且高度至少 900 px 时，统计排行和词条收益使用 `--arc-data-size`、`--arc-data-caption`，上限分别为 16 和 14 px。流程行高继续由编排密度控制。
- **图标**　操作图标复用 [ArcadeIcon][icon] 的 `currentColor` 线条图形，纯图标按钮由按钮自身提供 `aria-label`。招式图标用 [skillTypeIcon][skillIcon] 与 [FlowSkillEmblem][emblem]。分类沿用伤害构成的招式类型，特殊技可细分普通与强化，连携技和终结技各自用图，异常图标跟随招式元素。
- **头像**　角色默认使用 [CalculatorAvatar][avatar] 的圆形裁切。战斗条件里的怪物使用 [ArcadeEnemyAvatar][enemyAvatar]，方形黑边，圆角 `min(12px, 18%)`。图片加载前后和加载失败时保持外框尺寸。竖版海报有文字遮挡时在头像组件内针对该素材调整取景。
- **业务颜色**　失衡、伤害构成、收益正负等沿用所属模块的颜色与图例。状态还要有名称、正负号、勾选或图形，避免仅凭颜色区分状态。
- **驱动盘**　套装图标和名称同时显示。已有套装数据的卡片用 [CalculatorAvatar][avatar]，组合名称和历史记录用 [DiscSetText](../../zzz-hp/src/components/calculator/DiscSetText.vue)。下拉框用 [discChoiceStyle](../../zzz-hp/src/components/calculator/discDisplay.ts)，保留选中底色，系统原生菜单可回退到文字。缺少图片时保留名称。
- **副词条**　调整窗口每行两组，窄屏把强化次数放在名称下方。汇总按项展示条数与加成，汇总标题和配置预览均不显示合计条数。[commonDiscStat](../../zzz-hp/src/components/calculator/discDisplay.ts) 判断职业常用项，所有入口共用 `--arc-common-stat-bg` 轻微加深底色。条数为零和已有词条用同一底色，顺序和尺寸保持固定。求解预算和收益分析独立展示。

## 控件怎样组合

| 位置 | 常用实现 | 使用边界 |
|---|---|---|
| 模块导航 | `.arcade-rail` 与 `aria-current="page"` | 图标加短标签，当前模块黄底深字。经典版入口与模块分开 |
| 模块页签 | `.arc-toolbar nav` 与 `aria-pressed` | 选中项黄字加底部斜线。下划线绝对定位，切换不增高 |
| 卡内单选 | `.arc-switch` 或当前模块的分段按钮 | 一组表达一个维度，选中项与悬停项有区别 |
| 主操作 | `.arc-btn.arc-primary` | 黄底深字，强调当前任务，如「开始求解」「确认修改」 |
| 辅助操作 | 深色工具栏用 `.arc-btn`，浅色内容区用本模块浅底次按钮 | 基础 `.arc-btn` 默认为深底。新容器要核对浅底覆盖是否生效，避免一排黑色按钮夹着黄色按钮 |
| 多选与筛选 | 复选框、`aria-pressed`、摘要或计数 | 选中时更新原行。资料检索的条件多时保留前两项和余数，完整条件可重新打开 |
| 删除、移除和清空 | 复用所在模块的危险态和确认流程 | 与常用操作分隔。明确目标、影响范围和取消入口 |
| 不可用、处理中、无结果 | 原生 `disabled`、状态区、空状态 | 保留按钮位置与恢复入口。原因写在邻近说明区，进度和结果用原有位置替换 |

桌面基础胶囊按钮使用 37 px 最小高度、15 px 水平内边距、30 px 圆角和 13 px 粗字。工具栏、表格和触屏有独立规格。例如角色编辑的单字属性与音擎稀有度筛选至少为 32 × 30 px。尺寸参考同类控件，选中、悬停和键盘聚焦时优先换背景、描边或阴影，保持外框尺寸不变。

## 说明与弹窗

### 选择合适的容器

| 内容 | 现有实现 | 行为 |
|---|---|---|
| 简短说明 | [InfoTip][tip] | 问号紧跟所解释的标题或字段，`label` 写明对象。单句用 `text`，多点用 `title` 和 `items`，带小标题的段落用默认插槽与 `dl.arc-tip-guide` |
| 单选列表 | 原生 `select` 与 [共用下拉样式][base] | 支持 `appearance: base-select` 时使用黄边深底菜单和选中勾。其他浏览器保留系统列表和键盘行为 |
| 小型工具菜单 | 流程内参考 [FlowPopover][popover]，资料目录与筛选参考 [ArcadeReference][book] | 在按钮附近展开，保留 `aria-expanded` 或原生弹出语义。打开、关闭均不占新行 |
| 乘区来源说明 | [useZoneTip][zone] | 挂载后按真实尺寸定位，优先放在目标侧面，放不下再选上方或下方。保留 8 px 边距，超长时内部滚动 |
| 连续操作的表格提示 | [ArcadeFlowBuffTable][board] 的 `.bt-cell-tip` | 让开当前行，`pointer-events: none` 允许下一格直接被点击。长说明在表头或「整条设置」中查看 |

有操作、需要持续阅读或需要滚动的内容应允许指针进入。只有纯展示、会挡住连续点击的短提示才适合穿透。不要给所有说明统一禁用指针事件。

### 主弹层

优先复用 [ArcadeLayer][layer]。下表是基础样式，各模块可针对内容进一步限制尺寸。

| `kind` | 适用场景 | 基础尺寸 |
|---|---|---|
| `drawer`（默认） | 右侧明细、需要连续比较的列表 | 右对齐，宽 `min(750px, 100vw)`，高 `100dvh` |
| `wide` | 多列分析、复杂编辑 | 右对齐，宽 `min(1100px, 96vw)` |
| `sheet` | 居中的独立任务，如查看适用招式 | 宽 `min(900px, 96vw)`，最高 `90dvh`。固定阅读高度用 `--arc-sheet-height` |
| `confirm` | 短确认 | 居中，宽 `min(450px, 94vw)`，底部操作靠右 |

- 组件接收 `open`、`title` 和 `icon`，通过 `close` 通知父组件更新状态。标题操作放 `#actions`，正文用默认插槽，固定底栏用 `#footer`。`inline` 只渲染默认插槽，适用于同一段明细在宽屏嵌入、窄屏弹出的场景。
- 长标题在 `.arc-layer-title` 内省略，保留关闭键和操作区宽度。正文提供完整名称。标题栏和底栏保持可见，`.arc-layer-content` 管理长内容滚动。
- 原生 `dialog.showModal()` 进入浏览器顶层。组件通过 `arcadeTipHost` 提供提示挂载点。层内说明跟随当前弹窗，单纯增大 `body` 上浮层的 `z-index` 无法跨过原生模态层。
- 遮罩关闭复用 [useMaskClose][mask]，每个遮罩各用一个实例。按下和松开都在遮罩才关闭。拖选文字、拖动滑块或从外面拖入时保持弹窗打开。
- 多层弹窗按打开顺序逐层返回。切换单双栏时，先保持当前最深层，待它关闭再更新父层的展示方式。参考 [FlowDamageModule][stats] 的 `syncWidth`。

**最小接入示例**　以下为放在已有 1E 模块深色工具栏里的只读列表。父组件传入要展示的名称数组。空列表也保留入口和说明。

```vue
<script setup lang="ts">
import { ref } from 'vue'
import ArcadeLayer from '@/components/calculator/ArcadeLayer.vue'
import ArcadeIcon from '@/components/calculator/ArcadeIcon.vue'

defineProps<{ names: string[] }>()
const open = ref(false)
</script>

<template>
  <button type="button" class="arc-btn" aria-haspopup="dialog" @click="open = true">
    <ArcadeIcon name="list" />查看明细
  </button>
  <ArcadeLayer :open="open" kind="sheet" icon="list" title="明细" @close="open = false">
    <ol v-if="names.length">
      <li v-for="(name, index) in names" :key="index">{{ name }}</li>
    </ol>
    <p v-else>当前没有可显示的条目。</p>
  </ArcadeLayer>
</template>
```

## 让布局在操作前后保持稳定

**同一窗口、同一任务下，筛选、选择、加载和打开浮层都应保留原来的操作位置。** 用户主动收起顶栏、切换专注模式或窗口跨过响应式断点时允许重排，保留当前对象和返回位置。

| 常见问题 | 实现方法 | 可对照的现有场景 |
|---|---|---|
| 选择后多一排按钮，整张表下移 | 同一行预留位置，原位替换操作。过多的命令放入更多菜单 | [方案库][schemes] 常规与整理工具栏互换，已选数放进搜索框末端 |
| 筛选后数字左右跳 | 表头和数据行共用列定义。给会出现和消失的纵向滚动条预留 `scrollbar-gutter: stable` | [统计样式][shared] 中的 `.arc-rank-scroll` |
| 列表项增减带动旁边的图 | 图和列表分别占固定区域，列表内部滚动 | 伤害构成的饼图保持原位，图例按占比降序，最多同时展示五行 |
| 长名称挤掉操作键 | 可伸缩列用 `minmax(0, 1fr)` 或 `min-width: 0`，关键按钮用 `flex: none`。先省略次要信息，提供完整名称的查看方式 | [角色编辑][editor] 的面板来源先省去时间，保留来源与截图识别 |
| 内容增多后出现内外双滚动 | 卡片用固定头尾和可伸缩正文。逐层检查 `min-height: 0`，滚动区用 `overflow: auto` 与 `overscroll-behavior: contain` | 额外增益卡片只横滚，名称和槽位各一行，数值留在下方编辑区 |
| 切换或返回时列表跳回起点 | 只滚动目标容器。原本可见的选中项随窗口变化保持可见，用户主动翻走时尊重其浏览位置 | [资料目录][book]、[流程行定位][flowLayout] |
| 内容区忽高忽低 | 等待、运行、停止、成功和条件变化共用状态区。空结果留在原结果区，保留切换条件的入口 | [配装试算与求解][gear]、统计中的试算 |

## 六个模块的布局与例外

| 模块与 `data-section` | 保留的布局与操作 | 代码入口 |
|---|---|---|
| 队伍 `team` | 桌面三张角色卡并排，邦布在同一模块。空槽、换装、选中标识沿用同一网格。选择器和角色编辑独立弹出。逐盘录入固定展示六个盘位和只读词条汇总，[调整驱动盘](../guides/角色计算器功能介绍.md#逐盘录入与驱动盘仓库)一次编辑一个位置，试算和校验共用固定提示区 | [并排编队][team] · [队伍样式][teamCss] · [角色编辑样式][importCss] |
| 条件 `enemy` | 方案默认和流程增益表分开。怪物、场地和额外增益从条件进入，流程页可打开同一张增益表。按整条流程设置覆盖区间 | [战斗条件][conditions] · [增益表][board] · [条件样式][conditionsCss] |
| 流程 `flow` | 准备招式与编排分栏。右侧通过图标、名称和可选伤害识别招式，保留次数、状态、增益、空白备注行和全队总伤。调整右栏密度不会改变左栏行高 | [招式流程][flow] · [密度与位置][flowLayout] · [流程样式][flowCss] |
| 统计 `stat` | 总览在上，贡献排行与伤害构成在下。主视图优先读数，明细、计算过程和增益分析按需打开。记录对比与试算各有独立入口 | [伤害统计][stats] · [主视图样式][base] · [统计与弹层样式][shared] |
| 配装 `gear` | 词条收益、最优求解、词条配比、配装试算共用导航。条件区和结果区分工明确，窄屏先保留结果与调整条件入口 | [配装入口][gear] · [配装样式][gearCss] |
| 资料 `book` | 桌面左目录右详情，增益检索独立切换。对象、增益名和数值靠近显示，作用范围长时用「适用 N 项」打开逐条列表，返回保留阅读位置 | [资料入口][book] · [效果详情][detail] · [增益检索][lookup] · [资料样式][bookCss] |

### 尺寸变化时的取舍

先判断哪一块实际缺空间。跨模块导航看视口宽度，横屏阅读看可用高度，卡片内部优先看容器宽度。下面列出容易误用的现有分界，模块内部仍按各自样式表处理。

- **全局与队伍**　宽度 ≤ 720 px 时导航移到顶栏下方横排。队伍在 ≤ 760 px 时已切换为单列。标题、来源时间和次要标签可缩短，主要操作仍保留完整点击区。
- **流程**　普通和专注模式分别记住 12、16、20 行的目标档位。实际行数受可用高度和最小行高约束，空白行占一行。宽度 ≤ 429 px 时普通行和空白行至少高 30 px。「不显示 → 单次伤害 → 按次数」只换行内信息。专注模式由用户主动开关，暂时隐藏全局栏与模块导航。
- **统计与配装**　统计在宽度 ≤ 1040 px 时转单列，逐招明细改为弹层。配装的双栏区在 ≤ 880 px 时切换到窄屏布局。组合排行按自身容器判断，≤ 459 px 时首行放排名与组合，次行放差值、百分比和「填入试算」。
- **资料**　宽度 ≤ 670 px 时目录与详情从并排改为上下排列。此时若高度 ≤ 750 px，或任意宽度下高度 ≤ 540 px，则改用目录按钮和弹出列表。主视图保留效果，短横屏也要给检索结果留出首行。

## 提交前怎样检查

在 [前端目录][frontend] 执行 `npm run test:module -- ui` 可单独检查界面交互。脚本范围见 [测试入口][runner]。字号、遮挡、弹层层级和滚动位置需要在实际页面复核。下表可直接用作验收清单。

| 操作 | 观察点 |
|---|---|
| 1280 × 720 和 1920 × 1080，切换六模块，展开和收起顶栏 | 全局按钮不被长名称挤走，导航位置稳定。切回经典版后没有残留的 1E 样式 |
| 方案库滚到中段再进出整理模式。统计在长排行和少量结果之间切换 | 比较同一张卡或同一列的 `getBoundingClientRect()` 和容器 `scrollTop`。没有主动滚动时，首卡顶边、数字列起点和饼图中心应保持不变 |
| 在增益表第一格等提示出现，平移到第二格单击。打开长说明并滚到末尾 | 只有目标格切换。说明标题、末行和关闭键可达，内部滚动不带动背后的页面 |
| 从逐招明细打开计算过程，跨过 1040 px 再放宽。逐层按 Esc，拖动滑块跨过遮罩边缘 | 计算过程保持在最上层，返回仍是同一招式。跨边界拖动不会误关 |
| 320 × 760、390 × 844，检查角色编辑、三个以上额外增益、组合排行和资料筛选 | 来源与截图识别不重叠，当前增益卡完整可见，组合和填入按钮同屏，条件摘要不新增行 |
| 375 × 667、667 × 375、844 × 390，查看资料和检索。2550 × 1256 查看统计、配装与流程 | 短屏首条效果及所属被动可读。宽屏数字对齐，图例维持五行容量，编排行数独立可调 |
| 切换空槽、无结果、长名称、禁用、处理中和失败状态。用 Tab 走一遍操作 | 布局有稳定的占位，键盘焦点清晰，用户知道下一步能做什么，并能返回原视图 |

[view]: ../../zzz-hp/src/views/CharacterCalculatorView.vue
[page]: ../../zzz-hp/src/components/calculator/DamageCalcPage.vue
[workspace]: ../../zzz-hp/src/components/calculator/calculatorWorkspace.ts
[base]: ../../zzz-hp/src/assets/calculatorArcade.css
[shared]: ../../zzz-hp/src/assets/calculatorStatistics.css
[icon]: ../../zzz-hp/src/components/calculator/ArcadeIcon.vue
[avatar]: ../../zzz-hp/src/components/calculator/CalculatorAvatar.vue
[enemyAvatar]: ../../zzz-hp/src/components/calculator/ArcadeEnemyAvatar.vue
[skillIcon]: ../../zzz-hp/src/utils/skillTypeIcons.ts
[emblem]: ../../zzz-hp/src/components/calculator/FlowSkillEmblem.vue
[tip]: ../../zzz-hp/src/components/common/InfoTip.vue
[popover]: ../../zzz-hp/src/components/calculator/FlowPopover.vue
[zone]: ../../zzz-hp/src/composables/useZoneTip.ts
[layer]: ../../zzz-hp/src/components/calculator/ArcadeLayer.vue
[mask]: ../../zzz-hp/src/composables/useMaskClose.ts
[schemes]: ../../zzz-hp/src/components/calculator/DamageCalcHistorySection.vue
[editor]: ../../zzz-hp/src/components/calculator/UnifiedPresetPicker.vue
[team]: ../../zzz-hp/src/components/calculator/ArcadeTeam.vue
[teamCss]: ../../zzz-hp/src/assets/calculatorTeam.css
[importCss]: ../../zzz-hp/src/assets/calculatorTeamImport.css
[conditions]: ../../zzz-hp/src/components/calculator/ArcadeConditions.vue
[board]: ../../zzz-hp/src/components/calculator/ArcadeFlowBuffTable.vue
[conditionsCss]: ../../zzz-hp/src/assets/calculatorConditions.css
[flow]: ../../zzz-hp/src/components/calculator/SkillFlowSection.vue
[flowLayout]: ../../zzz-hp/src/composables/useFlowLayout.ts
[flowCss]: ../../zzz-hp/src/assets/calculatorFlow.css
[stats]: ../../zzz-hp/src/components/calculator/FlowDamageModule.vue
[gear]: ../../zzz-hp/src/components/calculator/OptimalAffixAllocSection.vue
[gearCss]: ../../zzz-hp/src/assets/calculatorGear.css
[book]: ../../zzz-hp/src/components/calculator/ArcadeReference.vue
[detail]: ../../zzz-hp/src/components/calculator/ReferenceDetail.vue
[lookup]: ../../zzz-hp/src/components/calculator/ReferenceSearch.vue
[bookCss]: ../../zzz-hp/src/assets/calculatorReference.css
[frontend]: ../../zzz-hp
[runner]: ../../zzz-hp/scripts/run-tests.mjs
