# 2026-11-29 数据快照

本目录为当日从**当前数据库**导出的 ASCII 快照副本，可直接用于管理端导入或脚本消费。

| 文件 | kind | 说明 |
|------|------|------|
| `zzz-hp-boss-info.json` | `zzz-hp-boss-info` | 怪物基础库（`boss_info`）160 条 |

## 怎么生成的

在 `zzz-hp-backend` 下：

```bash
npm run export:boss-info -- --file scripts/data/snapshots/2026-11-29/zzz-hp-boss-info.json
```

与管理端「怪物基础库 → 导出」同一份实现（`src/utils/bossInfoSnapshot.js`），字段含场地 Buff 多套、弱点多套、
得分机制多套（`scoringNoteSets`）、失衡易伤 / 失衡时间、高抗性、危局基础血量、异常条系数。

## 与上一份快照（2026-11-28，156 条）的差异

按 `id` / 名称对齐：

- 新增 4 条：`异构·库萨里库`、`特战·「捷足巡游者」`、`特战·掠袭猎兵`、`蜕生·特佩什`
- 删除 0 条
- 内容有变化 9 条：`城防戍卫布`、`幻矢单元`、`库萨里库`、`异构·基塔布鲁·滞变畸兽`、`狂乱暴徒`、`盛怒恶霸`、`离子体·杜拉罕`、`秽息蚀者·阿瓦鲁斯`、`秽蚀·特里诺斯`
  （场地 Buff / 得分机制 / 弱点套或图片路径调整）

## 防御精度归一（2026-12-13）

防御精确值自 2026-12-01 起为 952.8 / 476.2。本快照的 `defense` 已归一：953 → 952.8（61 条）、477 → 476.2（4 条）。
导入前确认 `boss_info.defense` 为 DECIMAL(8,1)；老库用 `cd zzz-hp-backend && npm run migrate:boss-defense-precision` 预检、加 `:write` 回填。
