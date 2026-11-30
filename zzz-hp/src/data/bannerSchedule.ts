/** 独家频段（限定卡池）排期：版本相位、起止日期与 UP 代理人 */
/* 数据来源：官方版本公告与巴哈姆特「限定卡池一覽」整理（http://forum.gamer.com.tw/C.php?bsn=74860&snA=2214） */

export interface BannerUpAgent {
  name: string
  /** 首次实装 */
  isNew?: boolean
  /** 复刻轮次：1 = 第一次复刻，2 = 第二次复刻 */
  rerun?: number
  /** /character 下的头像文件名；缺省时轨道只画文字 */
  image?: string
  element?: string
  role?: string
  rarity?: 'S' | 'A'
  /** 常驻角色的登场日期（YYYY-MM-DD）；限定角色用卡池开工日 */
  availableFrom?: string
}

/** limited：独家频段；rerun-pick：独家重映（多角色同池复刻） */
export type BannerKind = 'limited' | 'rerun-pick'

export interface BannerPhaseRecord {
  version: string
  phase: '1' | '2'
  /** YYYY-MM-DD，含当天 */
  start: string
  end: string
  kind?: BannerKind
  agents: BannerUpAgent[]
}

const AGENT_META: Record<string, readonly [string, string, string]> = {
  '艾莲': ['/character/ellen.webp', '冰', '强攻'],
  '朱鸢': ['/character/zhuyuan.webp', '以太', '强攻'],
  '青衣': ['/character/qingyi.webp', '电', '击破'],
  '简': ['/character/jane.webp', '物理', '异常'],
  '凯撒': ['/character/caesar.webp', '物理', '防护'],
  '柏妮思': ['/character/burnice.webp', '火', '异常'],
  '月城柳': ['/character/yanagi.webp', '电', '异常'],
  '莱特': ['/character/lighter.webp', '火', '击破'],
  '星见雅': ['/character/miyabi.webp', '冰', '异常'],
  '浅羽悠真': ['/character/harumasa.webp', '电', '强攻'],
  '耀嘉音': ['/character/astrayao.webp', '以太', '支援'],
  '伊芙琳': ['/character/evelyn.webp', '火', '强攻'],
  '零号·安比': ['/character/s0anby.webp', '电', '强攻'],
  '扳机': ['/character/trigger.webp', '电', '击破'],
  '薇薇安': ['/character/vivian.webp', '以太', '异常'],
  '雨果': ['/character/hugo.webp', '冰', '强攻'],
  '仪玄': ['/character/yixuan.webp', '以太', '命破'],
  '橘福福': ['/character/jufufu.webp', '火', '击破'],
  '浮波柚叶': ['/character/yuzuha.webp', '物理', '支援'],
  '爱丽丝': ['/character/alice.webp', '物理', '异常'],
  '席德': ['/character/seed.webp', '电', '强攻'],
  '奥菲丝&鬼火': ['/character/orphie_magus.webp', '火', '强攻'],
  '卢西娅': ['/character/lucia.webp', '以太', '支援'],
  '伊德海莉': ['/character/yidhari.webp', '冰', '命破'],
  '琉音': ['/character/dialyn.webp', '物理', '击破'],
  '般岳': ['/character/banyue.webp', '火', '命破'],
  '叶瞬光': ['/character/yeshunguang.webp', '物理', '强攻'],
  '照': ['/character/zhao.webp', '冰', '防护'],
  '千夏': ['/character/sunna.webp', '物理', '支援'],
  '爱芮': ['/character/aria.webp', '以太', '异常'],
  '南宫羽': ['/character/nangongyu.webp', '以太', '击破'],
  '希希芙': ['/character/cissia.webp', '电', '强攻'],
  '普罗米娅': ['/character/promeia.webp', '冰', '异常'],
  '星徽·比利': ['/character/sbilly.webp', '物理', '命破'],
  '维琳娜': ['/character/velina.webp', '风', '异常'],
  '诺姆': ['/character/norma.webp', '火', '击破'],
  '克拉蕾': ['/character/claret.webp', '电', '锋御'],
  '洛克茜': ['/character/Roxy.webp', '风', '击破'],
  '菲欧妮': ['/character/pheony.webp', '火', '异常'],
  '赛维里安': ['/character/severian.webp', '风', '强攻'],
  '蕾米埃尔': ['/character/remiel.webp', '流明', '异常'],
  '挽昼': ['/character/sunbringer.webp', '火', '锋御'],
  '知更鸟': ['/character/avatar_female_size02_robin_en.webp', '以太', '防护'],
  '卡芙卡': ['/character/avatar_female_size03_kafka_en.webp', '电', '异常'],
  '希格莉德': ['/character/xigelide.webp', '冰', '强攻'],
  '猫又': ['/character/nekomata.webp', '物理', '强攻'],
  '丽娜': ['/character/alexandrina.webp', '电', '支援'],
  '珂蕾妲': ['/character/koleda.webp', '火', '击破'],
  '莱卡恩': ['/character/lycaon.webp', '冰', '击破'],
  '格莉丝': ['/character/grace.webp', '电', '异常'],
  '十一号': ['/character/soldier11.webp', '火', '强攻'],
  '安比': ['/character/anby.webp', '电', '击破'],
  '妮可': ['/character/nicole.webp', '以太', '支援'],
  '比利': ['/character/billy.webp', '物理', '强攻'],
  '可琳': ['/character/corin.webp', '物理', '强攻'],
  '本': ['/character/benbigger.webp', '火', '防护'],
  '安东': ['/character/anton.webp', '电', '强攻'],
  '苍角': ['/character/soukaku.webp', '冰', '支援'],
  '赛斯': ['/character/seth.webp', '电', '防护'],
  '派派': ['/character/piper.webp', '物理', '异常'],
  '露西': ['/character/lucy.webp', '火', '支援'],
  '波可娜': ['/character/pulchra.webp', '物理', '击破'],
  '潘引壶': ['/character/panyinhu.webp', '物理', '防护'],
  '狛野真斗': ['/character/manato.webp', '火', '命破'],
}

function up(name: string, extra: { isNew?: boolean; rerun?: number } = {}): BannerUpAgent {
  const meta = AGENT_META[name]
  return {
    name,
    image: meta?.[0],
    element: meta?.[1],
    role: meta?.[2],
    ...extra,
  }
}

/** 常驻角色（不通过 UP 获得），按登场日期排序 */
export const STANDARD_AGENTS: BannerUpAgent[] = [
  ['猫又', 'S', '2024-07-04'],
  ['丽娜', 'S', '2024-07-04'],
  ['珂蕾妲', 'S', '2024-07-04'],
  ['莱卡恩', 'S', '2024-07-04'],
  ['格莉丝', 'S', '2024-07-04'],
  ['十一号', 'S', '2024-07-04'],
  ['安比', 'A', '2024-07-04'],
  ['妮可', 'A', '2024-07-04'],
  ['比利', 'A', '2024-07-04'],
  ['可琳', 'A', '2024-07-04'],
  ['本', 'A', '2024-07-04'],
  ['安东', 'A', '2024-07-04'],
  ['苍角', 'A', '2024-07-04'],
  ['赛斯', 'A', '2024-08-14'],
  ['派派', 'A', '2024-09-25'],
  ['露西', 'A', '2024-09-25'],
  ['波可娜', 'A', '2025-03-12'],
  ['潘引壶', 'A', '2025-06-06'],
  ['狛野真斗', 'A', '2025-10-15'],
].map(([name, rarity, availableFrom]) => ({
  ...up(name as string),
  rarity: rarity as 'S' | 'A',
  availableFrom: availableFrom as string,
}))

export const BANNER_PHASES: BannerPhaseRecord[] = [
  { version: '1.0', phase: '1', start: '2024-07-04', end: '2024-07-24', agents: [up('艾莲', { isNew: true })] },
  { version: '1.0', phase: '2', start: '2024-07-24', end: '2024-08-13', agents: [up('朱鸢', { isNew: true })] },
  { version: '1.1', phase: '1', start: '2024-08-14', end: '2024-09-04', agents: [up('青衣', { isNew: true })] },
  { version: '1.1', phase: '2', start: '2024-09-04', end: '2024-09-24', agents: [up('简', { isNew: true })] },
  { version: '1.2', phase: '1', start: '2024-09-25', end: '2024-10-16', agents: [up('凯撒', { isNew: true })] },
  { version: '1.2', phase: '2', start: '2024-10-16', end: '2024-11-05', agents: [up('柏妮思', { isNew: true })] },
  { version: '1.3', phase: '1', start: '2024-11-06', end: '2024-11-27', agents: [up('月城柳', { isNew: true })] },
  { version: '1.3', phase: '2', start: '2024-11-27', end: '2024-12-17', agents: [up('莱特', { isNew: true })] },
  {
    version: '1.4',
    phase: '1',
    start: '2024-12-18',
    end: '2025-01-21',
    agents: [up('星见雅', { isNew: true }), up('浅羽悠真', { isNew: true })],
  },
  {
    version: '1.5',
    phase: '1',
    start: '2025-01-22',
    end: '2025-02-12',
    agents: [up('耀嘉音', { isNew: true }), up('艾莲', { rerun: 1 })],
  },
  {
    version: '1.5',
    phase: '2',
    start: '2025-02-12',
    end: '2025-03-11',
    agents: [up('伊芙琳', { isNew: true }), up('青衣', { rerun: 1 })],
  },
  {
    version: '1.6',
    phase: '1',
    start: '2025-03-12',
    end: '2025-04-02',
    agents: [up('零号·安比', { isNew: true }), up('柏妮思', { rerun: 1 })],
  },
  {
    version: '1.6',
    phase: '2',
    start: '2025-04-02',
    end: '2025-04-21',
    agents: [up('扳机', { isNew: true }), up('朱鸢', { rerun: 1 })],
  },
  {
    version: '1.7',
    phase: '1',
    start: '2025-04-22',
    end: '2025-05-14',
    agents: [up('薇薇安', { isNew: true }), up('简', { rerun: 1 })],
  },
  {
    version: '1.7',
    phase: '2',
    start: '2025-05-14',
    end: '2025-06-05',
    agents: [up('雨果', { isNew: true }), up('莱特', { rerun: 1 })],
  },
  {
    version: '2.0',
    phase: '1',
    start: '2025-06-06',
    end: '2025-06-25',
    agents: [up('仪玄', { isNew: true }), up('耀嘉音', { rerun: 1 })],
  },
  {
    version: '2.0',
    phase: '2',
    start: '2025-06-25',
    end: '2025-07-15',
    agents: [up('橘福福', { isNew: true }), up('凯撒', { rerun: 1 })],
  },
  {
    version: '2.1',
    phase: '1',
    start: '2025-07-16',
    end: '2025-08-06',
    agents: [up('浮波柚叶', { isNew: true }), up('星见雅', { rerun: 1 })],
  },
  {
    version: '2.1',
    phase: '2',
    start: '2025-08-06',
    end: '2025-09-03',
    agents: [up('爱丽丝', { isNew: true }), up('月城柳', { rerun: 1 })],
  },
  {
    version: '2.2',
    phase: '1',
    start: '2025-09-04',
    end: '2025-09-24',
    agents: [up('席德', { isNew: true }), up('扳机', { rerun: 1 })],
  },
  {
    version: '2.2',
    phase: '2',
    start: '2025-09-24',
    end: '2025-10-14',
    agents: [up('奥菲丝&鬼火', { isNew: true }), up('伊芙琳', { rerun: 1 })],
  },
  {
    version: '2.3',
    phase: '1',
    start: '2025-10-15',
    end: '2025-11-05',
    agents: [up('卢西娅', { isNew: true }), up('薇薇安', { rerun: 1 })],
  },
  {
    version: '2.3',
    phase: '2',
    start: '2025-11-05',
    end: '2025-11-25',
    agents: [up('伊德海莉', { isNew: true }), up('橘福福', { rerun: 1 })],
  },
  {
    version: '2.4',
    phase: '1',
    start: '2025-11-26',
    end: '2025-12-17',
    agents: [up('琉音', { isNew: true }), up('雨果', { rerun: 1 })],
  },
  {
    version: '2.4',
    phase: '2',
    start: '2025-12-17',
    end: '2025-12-29',
    agents: [up('般岳', { isNew: true }), up('艾莲', { rerun: 2 })],
  },
  {
    version: '2.5',
    phase: '1',
    start: '2025-12-30',
    end: '2026-02-05',
    agents: [up('叶瞬光', { isNew: true }), up('照', { isNew: true })],
  },
  {
    version: '2.5',
    phase: '2',
    start: '2026-01-21',
    end: '2026-02-05',
    kind: 'rerun-pick',
    agents: [up('爱丽丝', { rerun: 1 }), up('零号·安比', { rerun: 1 }), up('耀嘉音', { rerun: 2 })],
  },
  {
    version: '2.6',
    phase: '1',
    start: '2026-02-06',
    end: '2026-03-04',
    agents: [up('千夏', { isNew: true }), up('仪玄', { rerun: 1 })],
  },
  {
    version: '2.6',
    phase: '2',
    start: '2026-03-04',
    end: '2026-03-23',
    agents: [up('爱芮', { isNew: true }), up('浮波柚叶', { rerun: 1 })],
  },
  {
    version: '2.7',
    phase: '1',
    start: '2026-03-24',
    end: '2026-04-15',
    agents: [up('南宫羽', { isNew: true }), up('伊德海莉', { rerun: 1 })],
  },
  {
    version: '2.7',
    phase: '2',
    start: '2026-04-15',
    end: '2026-05-05',
    agents: [up('希希芙', { isNew: true }), up('席德', { rerun: 1 })],
  },
  {
    version: '2.8',
    phase: '1',
    start: '2026-05-06',
    end: '2026-05-27',
    agents: [up('普罗米娅', { isNew: true }), up('卢西娅', { rerun: 1 })],
  },
  {
    version: '2.8',
    phase: '2',
    start: '2026-05-27',
    end: '2026-06-16',
    agents: [up('星徽·比利', { isNew: true }), up('奥菲丝&鬼火', { rerun: 1 })],
  },
  {
    version: '3.0',
    phase: '1',
    start: '2026-06-17',
    end: '2026-07-08',
    agents: [up('维琳娜', { isNew: true }), up('叶瞬光', { rerun: 1 })],
  },
  {
    version: '3.0',
    phase: '2',
    start: '2026-07-08',
    end: '2026-07-28',
    agents: [up('诺姆', { isNew: true }), up('千夏', { rerun: 1 })],
  },
  {
    version: '3.1',
    phase: '1',
    start: '2026-07-29',
    end: '2026-09-08',
    agents: [up('蕾米埃尔', { isNew: true })],
  },
  {
    version: '3.1',
    phase: '1',
    start: '2026-07-29',
    end: '2026-08-19',
    agents: [up('爱芮', { rerun: 1 })],
  },
  {
    version: '3.1',
    phase: '2',
    start: '2026-08-19',
    end: '2026-09-08',
    agents: [up('希格莉德', { isNew: true })],
  },
  {
    version: '3.1',
    phase: '2',
    start: '2026-07-29',
    end: '2026-09-08',
    kind: 'rerun-pick',
    agents: [up('浮波柚叶', { rerun: 2 }), up('琉音', { rerun: 1 }), up('浅羽悠真', { rerun: 1 })],
  },
  {
    version: '3.2',
    phase: '1',
    start: '2026-09-09',
    end: '2026-09-30',
    agents: [up('克拉蕾', { isNew: true }), up('南宫羽', { rerun: 1 })],
  },
  {
    version: '3.2',
    phase: '2',
    start: '2026-09-30',
    end: '2026-10-20',
    agents: [up('洛克茜', { isNew: true }), up('普罗米娅', { rerun: 1 })],
  },
  {
    version: '3.3',
    phase: '1',
    start: '2026-10-21',
    end: '2026-11-11',
    agents: [up('菲欧妮', { isNew: true }), up('维琳娜', { rerun: 1 })],
  },
  {
    version: '3.3',
    phase: '2',
    start: '2026-11-11',
    end: '2026-12-01',
    agents: [up('赛维里安', { isNew: true }), up('诺姆', { rerun: 1 })],
  },
  {
    version: '3.4',
    phase: '1',
    start: '2026-12-02',
    end: '2027-01-12',
    agents: [up('挽昼', { isNew: true }), up('知更鸟', { isNew: true })],
  },
  {
    version: '3.4',
    phase: '2',
    start: '2027-01-01',
    end: '2027-01-12',
    agents: [up('爱丽丝', { rerun: 2 })],
  },
  {
    version: '3.4',
    phase: '2',
    start: '2027-01-01',
    end: '2027-01-21',
    agents: [up('卡芙卡', { isNew: true })],
  },
]

/** 折线图一列（一期）的日期区间，格式可为 2026.6.26 或 2026-06-26 */
export interface BannerChartColumn {
  start: string
  end: string
}

export interface BannerSpan {
  key: string
  firstIndex: number
  lastIndex: number
  /** 在首列内的起始比例 0~1（卡池比该期晚开始时 > 0） */
  startRatio: number
  /** 在末列内的结束比例 0~1（卡池提前结束时 < 1） */
  endRatio: number
  /** 轨道行号，0 最靠近折线图 */
  lane: number
  kind: BannerKind
  title: string
  /** 卡池起止（含当天），供「当期 UP」判断使用 */
  start: string
  end: string
  agents: BannerUpAgent[]
}

const BANNER_DATE_PATTERN = /^(\d{4})[-.](\d{1,2})[-.](\d{1,2})$/
const DAY_MS = 24 * 60 * 60 * 1000

/** 归一到 YYYY-MM-DD；无法识别时返回 null */
export function normalizeBannerDate(value?: string | null): string | null {
  if (!value) return null
  const matched = BANNER_DATE_PATTERN.exec(value.trim())
  if (!matched) return null
  const [, year, month, day] = matched
  return `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`
}

function bannerTitle(record: BannerPhaseRecord): string {
  if (record.kind === 'rerun-pick') return `${record.version} 独家重映`
  return `${record.version} ${record.phase === '1' ? '上半' : '下半'}`
}

/**
 * 把卡池映射到折线图的期数列上：按期数列与卡池区间的**日期重叠天数**计算覆盖比例。
 * 首列从卡池开始日对应的位置起画，末列到卡池结束日为止——只压到某期几天也按比例占位，
 * 不会因为中点落在相邻期就整列丢掉。
 * 同一行（lane）内不允许重叠，同时进行的卡池分行绘制；超出行数上限的卡池被丢弃。
 */
export function resolveBannerSpans(
  columns: BannerChartColumn[],
  records: BannerPhaseRecord[] = BANNER_PHASES,
  maxLanes = 4,
): BannerSpan[] {
  const normalized = columns.map((column) => {
    const start = normalizeBannerDate(column.start)
    const end = normalizeBannerDate(column.end)
    const startMs = start ? Date.parse(`${start}T00:00:00Z`) : Number.NaN
    const endMs = end ? Date.parse(`${end}T00:00:00Z`) : Number.NaN
    const span = endMs - startMs
    return {
      startMs,
      endMs,
      span: Number.isFinite(span) && span > 0 ? span : null,
    }
  })

  const candidates: Array<{
    record: BannerPhaseRecord
    firstIndex: number
    lastIndex: number
    startRatio: number
    endRatio: number
  }> = []

  for (const record of records) {
    // 区间取左闭右开：卡池结束日当天 12:00 换池，这一天归下一个卡池
    const bannerStartMs = Date.parse(`${record.start}T00:00:00Z`)
    const bannerEndMs = Date.parse(`${record.end}T00:00:00Z`)
    if (Number.isNaN(bannerStartMs) || Number.isNaN(bannerEndMs)) continue

    let firstIndex = -1
    let lastIndex = -1
    let startRatio = 0
    let endRatio = 1
    normalized.forEach((column, index) => {
      if (!column.span) return
      // 只要有一天重叠就算被这期覆盖
      if (column.endMs < bannerStartMs || column.startMs > bannerEndMs) return
      const overlapStart = Math.max(column.startMs, bannerStartMs)
      const overlapEnd = Math.min(column.endMs, bannerEndMs)
      if (overlapEnd <= overlapStart) return
      if (firstIndex < 0) {
        firstIndex = index
        startRatio = (overlapStart - column.startMs) / column.span
      }
      lastIndex = index
      endRatio = (overlapEnd - column.startMs) / column.span
    })

    if (firstIndex < 0 || lastIndex < 0) continue
    candidates.push({
      record,
      firstIndex,
      lastIndex,
      startRatio: Math.min(1, Math.max(0, startRatio)),
      endRatio: Math.min(1, Math.max(0, endRatio)),
    })
  }

  candidates.sort(
    (a, b) =>
      a.firstIndex - b.firstIndex ||
      b.lastIndex - a.lastIndex ||
      a.startRatio - b.startRatio,
  )

  const lanes: Array<Array<{ from: number; to: number }>> = []
  const spans: BannerSpan[] = []
  for (const candidate of candidates) {
    const from = candidate.firstIndex + candidate.startRatio
    const to = candidate.lastIndex + candidate.endRatio
    let lane = 0
    while (lane < maxLanes && lanes[lane]?.some((placed) => from < placed.to && to > placed.from)) {
      lane += 1
    }
    if (lane >= maxLanes) continue
    ;(lanes[lane] ??= []).push({ from, to })
    spans.push({
      key: `${candidate.record.version}-${candidate.record.phase}-${candidate.record.start}-${lane}`,
      firstIndex: candidate.firstIndex,
      lastIndex: candidate.lastIndex,
      startRatio: candidate.startRatio,
      endRatio: candidate.endRatio,
      lane,
      kind: candidate.record.kind ?? 'limited',
      title: bannerTitle(candidate.record),
      start: candidate.record.start,
      end: candidate.record.end,
      agents: candidate.record.agents,
    })
  }

  return spans
}

export interface BannerRosterItem {
  name: string
  image?: string
  element?: string
  role?: string
  rarity?: 'S' | 'A'
  /** limited：限定 UP 实装；standard：常驻 */
  source: 'limited' | 'standard'
  /** 首次可获得日期 */
  debut: string
}

/**
 * 截至某个卡池开池日已登场的角色：
 * 常驻按登场日期收录（开服 13 名 + 后续追加的 A 级），限定按卡池先后累计去重。
 */
export function collectBannerRoster(
  records: BannerPhaseRecord[],
  startDate: string,
): BannerRosterItem[] {
  const roster: BannerRosterItem[] = []
  const seen = new Set<string>()

  const standards = STANDARD_AGENTS.filter(
    (agent) => (agent.availableFrom ?? '0000-00-00') <= startDate,
  ).sort((a, b) =>
    (a.availableFrom ?? '').localeCompare(b.availableFrom ?? '') || a.name.localeCompare(b.name),
  )
  for (const agent of standards) {
    seen.add(agent.name)
    roster.push({
      name: agent.name,
      image: agent.image,
      element: agent.element,
      role: agent.role,
      rarity: agent.rarity,
      source: 'standard',
      debut: agent.availableFrom ?? '',
    })
  }

  const ordered = [...records]
    .filter((record) => record.start <= startDate)
    .sort((a, b) => a.start.localeCompare(b.start))
  for (const record of ordered) {
    for (const agent of record.agents) {
      if (!agent.isNew || seen.has(agent.name)) continue
      seen.add(agent.name)
      roster.push({
        name: agent.name,
        image: agent.image,
        element: agent.element,
        role: agent.role,
        rarity: 'S',
        source: 'limited',
        debut: record.start,
      })
    }
  }

  return roster
}

/** 供图例 / tooltip 使用的短标签：新角色标 (新)，复刻标 ①② */
export function formatBannerAgentLabel(agent: BannerUpAgent): string {
  if (agent.isNew) return `${agent.name}(新)`
  if (agent.rerun) return `${agent.name}${'①②③④'[agent.rerun - 1] ?? `复刻${agent.rerun}`}`
  return agent.name
}
