# 新建乘区与增益属性的开发规范

## 1. 接入原则与需求

遵循[项目工作指南](../../AGENTS.md)的「单一事实来源」。本页维护乘区扩展原则、操作步骤与验收。字段归属和公式查[公式核查表](../../CALCULATOR_FORMULAS.md)。

### 统一扩展原则

- **统一注册入口。** 目标是让开发者通过同一个入口登记乘区的标识、输入属性、适用范围、公式、计算顺序和展示信息。已有和新增乘区地位相同，创建来源不决定功能、精度或可用范围。
- **一种算法只实现一次。** 能复用就直接引用。确有新机制时只扩展共用求值能力，允许不同业务公式，不提供另一套自定义计算链路来禁用、替换或绕过原公式。
- **一次事件只认一份结果。** 增益输入按[增益功能链路 F1–F6](../specs/buff-pipeline.md)解析。流程、详情、词条分析对相同输入使用同一套求值与取整规则，展示消费实际结果。验收时检查新增乘区能否沿用这些入口，无需逐处编写专属判断。

### 当前接入与目标的差距

当前代码尚无一次登记即可自动接入全部模块的入口。§2 说明如何登记已有算法支持的属性，§3 列出需要补代码的情形，两节按需要组合使用。现有的「内置」和 `custom:` 用于辨认数据和代码位置。§2–3 记录现有项目仍需的操作，不能将这些差异延伸为两套扩展规范。

### 需求输入

1. **名字和归属。** 新增乘区须确认乘区中文名、每个增益属性的下拉名、伤害详情显示名。一个乘区可以接收多个属性，逐个确认归属。单独给已有乘区新增属性时，提供新属性名和它归属的乘区。英文内部标识由实现者拟定。
2. **单位和算法。** 说明填 `20` 代表什么，多条同类效果怎么合并，不同属性怎样计入同一个区，以及没有有效效果时的倍率。可以给公式，或给一个能算出结果的例子。
3. **适用条件与来源。** 说明乘区自身适用的伤害类型和来源范围，再分别定义每条 Buff 的目标与条件。不能因 Buff 未限制伤害类型而越过乘区本身的限制。

先按属性键查已有定义，确认是增加独立因子还是向已有乘区追加属性。相近名称的区别见[公式核查表 §1.4](../../CALCULATOR_FORMULAS.md#14-方案登记的乘区)。

## 2. 登记乘区与属性

管理端「角色计算器 → 乘区方案」用于查看定义和方案。配置通过管理 API 维护。调用时携带 `X-Admin-Token`，使用目标环境的 `POST /api/admin/login` 返回的 `data.token`。写请求使用 `Content-Type: application/json`。[管理 API 路由](../../zzz-hp-backend/src/routes/calculatorZoneRoutes.js)

1. 用 `GET /api/admin/calculator/zone-definitions` 核对现有乘区键和定义中的属性键，用 `GET /api/admin/calculator/zone-schemes?scope=global` 读取现有全局方案。以下用已有的最终伤害作示例。新增时使用本次确认的名字和未占用的键。

2. 用 `POST /api/admin/calculator/zone-definitions` 保存启用的定义。百分比直接加算使用 `percentSum`，没有来源限制时使用 `providers: all`。以下请求体包含定义名和 Buff 下拉名。

   ```json
   {
     "zoneKey": "custom:finalDamage",
     "label": "最终伤害",
     "primitive": "percentSum",
     "providers": "all",
     "enabled": true,
     "stats": [{"key":"finalDamageRatio","label":"最终伤害比例","valueType":"percent","sign":"both"}]
   }
   ```

3. 把规则加入启用的全局方案。规则的 `label` 是详情显示名，`params.statKeys` 使用定义里的属性键。

   ```json
   {"key":"custom:finalDamage","action":"replace","module":"percentSum","label":"最终伤害区","params":{"statKeys":["finalDamageRatio"]}}
   ```

   - 已有全局方案时，调用 `PUT /api/admin/calculator/zone-schemes/:id`，将 `:id` 换成读回的方案 ID。保存会整体替换规则，提交时保留 `scope`、`targetId`、`name`、`priority`、`enabled` 和原有规则，再追加新规则。已有同键规则时在原位置更新。
   - 库里没有全局方案时，调用 `POST /api/admin/calculator/zone-schemes`。请求体使用 `scope` 为 `global`、`targetId` 为空字符串、`name` 为方案名称、`enabled` 为 `true`、`rules` 为规则数组。

4. 用管理 API 读回定义和方案，核对两者均启用且规则完整。刷新计算器，在 Buff 条目中选择属性，填写百分比和适用条件。生效的独立乘区各参与一次连乘，在详情各占一项。

给已有的加算乘区新增百分比属性时，先确认属性归属，再读回原定义和方案。在定义的 `stats` 和规则的 `params.statKeys` 各追加一项，保留其余配置。更新定义或方案时省略 `version`，由服务端递增。

需要随版本发布时，将定义和方案规则登记在[计算器发布配置](../../zzz-hp-backend/scripts/data/zzz-hp-calculator-buffs.json)的 `zoneDefinitions` 和 `zoneSchemes` 中。烬痕、最终伤害和一布之力的正式配置可在这里对照。[加载与验收示例](../../zzz-hp/scripts/test-zone-custom-e2e.mjs)使用同一份数据。

需要用第二组属性放大第一组时，在同一个登记流程使用 `scaledPercentSum`。例如烬痕的两组属性都进 `stats`，规则用 `params.statKeys` 和 `params.scalingStatKeys` 区分两组。

## 3. 按需扩展代码

- **缺少算法**。先在[公式核查表](../../CALCULATOR_FORMULAS.md)明确输入、公式和取整位置。检查[方案因子求值](../../zzz-hp/src/zones/customZones.ts)、[阶段求值](../../zzz-hp/src/zones/stageEval.ts)与[事件接入](../../zzz-hp/src/utils/optimalAffixAlloc.ts)。现有百分比乘区中，来源为 `all` 的规则转为阶段，并从末尾连乘列表剔除，`owner` 和 `team` 按来源取值后在列表中连乘。两处取整时点可能不同。沿用事件入口，验证[结算](../../zzz-hp/src/utils/damageCalc.ts)中只计一次。
- **需要新增固定字段**。在 [calculator.ts](../../zzz-hp/src/types/calculator.ts) 确定类型，更新 [calculatorUi.ts](../../zzz-hp/src/utils/calculatorUi.ts) 的 `BUFF_STAT_FIELDS` 和默认值。界面可选的固定键必须包含在[前端](../../zzz-hp/src/utils/buffEffect.ts)和[后端](../../zzz-hp-backend/src/utils/calculatorBuffFields.js)的 `BUFF_STAT_KEYS` 中。仅通过定义的 `stats` 登记的动态属性不重复加入固定清单。
- **需要面板字段**。同步 [calculatorPanel.ts](../../zzz-hp/src/types/calculatorPanel.ts) 的 `PanelStats`、`DEFAULT_EXTERNAL_PANEL` 和 [panelBuffCalc.ts](../../zzz-hp/src/utils/panelBuffCalc.ts) 的聚合。缺省值按公式定义。
- **需要展示新结果**。核对[乘区目录](../../zzz-hp/src/zones/catalog.ts)和[详情展示](../../zzz-hp/src/zones/display.ts)，展示从事件结果读取，组合展示也不得重新结算。

## 4. 用算例验收

1. 按 §1 确认的公式核对缺省、叠加、条件未命中及边界值。百分比加算的独立因子无增益为 1，同区 20% 和 10% 得 1.30，分属两个独立区得 1.32。烬痕比例 60%、积攒量提升 35% 应得 1.81。
2. 在相同上下文下对照普通增益与额外 Buff。覆盖目标、来源、伤害类型限制及行级禁用，按[链路用例 F7](../specs/buff-pipeline.md)核对相邻事件与面板。
3. 检查直伤、决算、异常与本人耀变等适用和不适用事件。对照流程、详情和零增量词条试算，核对实际倍率、取整结果与出现次数。用非整数伤害检验重复乘算或提前取整。
4. 保存再加载，确认属性可识别。运行[项目要求的检查](../../AGENTS.md)，固定字段检查 [test-buff-stat-keys](../../zzz-hp/scripts/test-buff-stat-keys.mjs)，配置检查[伤害路径和详情](../../zzz-hp/scripts/test-zone-custom-application.mjs)与[正式配置及 Buff 范围](../../zzz-hp/scripts/test-zone-custom-e2e.mjs)。
