import writeExcelFile, {
  type CellObject,
  type Feature,
  type Sheet,
} from 'write-excel-file/universal'
import {
  getCellAddress,
  getOrderOfSiblings,
  getSelfClosingTagMarkup,
  insertElementMarkupAccordingToOrderOfSiblings,
} from 'write-excel-file/utility'
import { damageTypeLabel } from '@/utils/buffDamageTypes'
import {
  skillFlowDamageRecordLabel,
  type SkillFlowDamageRecord,
} from '@/utils/skillFlowDamageRecords'

interface WorkbookRecord {
  record: SkillFlowDamageRecord
  /** 记录在工作簿中的参考序号；没有可比记录时为空。 */
  referenceNumber?: number
}

const INTEGER = '#,##0'
const COUNT = '#,##0.####'
const SHARE = '0.00%'
const CHANGE = '+0.00%;-0.00%;0.00%'
const DATETIME = 'yyyy-mm-dd hh:mm:ss'
const HEADER_ROW = 4
const EXCEL_MAX_ROWS = 1_048_576

type ReportValue = string | number | Date | null
type ReportColumn = {
  title: string
  width: number
  format?: string
  change?: boolean
  align?: CellObject['align']
}
type ReportRow = { values: ReportValue[]; highlight?: boolean }

function reportSheet(
  title: string,
  description: string,
  columns: ReportColumn[],
  rows: ReportRow[],
): Sheet<Blob> {
  if (rows.length + HEADER_ROW > EXCEL_MAX_ROWS) {
    throw new RangeError('伤害记录过多，超过 Excel 的单表行数上限。')
  }
  return {
    sheet: title,
    columns: columns.map(({ width }) => ({ width })),
    stickyRowsCount: HEADER_ROW,
    stickyColumnsCount: 2,
    showGridLines: false,
    data: [
      [
        {
          value: title,
          columnSpan: columns.length,
          fontWeight: 'bold',
          fontSize: 17,
          textColor: '#172B4D',
          height: 33,
          alignVertical: 'center',
        },
      ],
      [
        {
          value: description,
          columnSpan: columns.length,
          fontSize: 10,
          textColor: '#475569',
          height: 23,
          alignVertical: 'center',
        },
      ],
      [],
      columns.map(
        ({ title: label, align }): CellObject => ({
          value: label,
          backgroundColor: '#203D60',
          textColor: '#FFFFFF',
          fontWeight: 'bold',
          height: 25,
          align: align ?? 'left',
          alignVertical: 'center',
          indent: align === 'center' ? undefined : 1,
        }),
      ),
      ...rows.map(({ values, highlight }, rowIndex) => {
        const backgroundColor = highlight ? '#E6F0FF' : rowIndex % 2 ? '#F1F5FA' : '#FFFFFF'
        const lineCount = values.reduce<number>((lines, value, index) => {
          if (typeof value !== 'string') return lines
          const width = value.replace(/[\u0080-\uFFFF]/g, 'xx').length
          return Math.max(lines, Math.ceil(width / (columns[index]!.width - 4)))
        }, 1)
        return columns.map((column, index): CellObject => {
          const value = values[index]
          const align =
            column.align ?? (typeof value === 'number' || value instanceof Date ? 'right' : 'left')
          const textColor =
            column.change && typeof value === 'number'
              ? value > 0
                ? '#146C43'
                : value < 0
                  ? '#B4232B'
                  : '#1E293B'
              : '#1E293B'
          return {
            value: value ?? undefined,
            format:
              value == null
                ? undefined
                : column.format === COUNT && Number.isInteger(value)
                  ? INTEGER
                  : column.format,
            backgroundColor,
            textColor,
            fontWeight: highlight ? 'bold' : undefined,
            height: Math.max(22, Math.min(lineCount, 6) * 16 + 6),
            align,
            alignVertical: 'center',
            indent: align === 'center' ? undefined : 1,
            wrap: typeof value === 'string',
          }
        })
      }),
    ],
  }
}

function workbookFeatures(sheets: Sheet<Blob>[]): Feature<Blob> {
  const filename = 'xl/worksheets/sheet{id}.xml'
  const elementOrder = getOrderOfSiblings(filename, 'worksheet')!
  return {
    files: {
      transform: {
        'xl/styles.xml': {
          // Some readers expect the named Normal style alongside the cell formats.
          transform(xml) {
            const order = getOrderOfSiblings('xl/styles.xml', 'styleSheet')!
            const withStyleFormat = insertElementMarkupAccordingToOrderOfSiblings(
              xml,
              '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
              order,
              'styleSheet',
            )
            return insertElementMarkupAccordingToOrderOfSiblings(
              withStyleFormat,
              '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
              order,
              'styleSheet',
            )
          },
        },
        [filename]: {
          transform(xml, { columns }, { sheetIndex }) {
            const lastCell = getCellAddress(
              sheets[sheetIndex]!.data.length - 1,
              columns!.length - 1,
            )
            return insertElementMarkupAccordingToOrderOfSiblings(
              xml,
              getSelfClosingTagMarkup('autoFilter', { ref: `A${HEADER_ROW}:${lastCell}` }),
              elementOrder,
              'worksheet',
            )
          },
        },
      },
    },
  }
}

/** Excel 日期没有时区，写入用户在页面看到的本地时间。 */
function localExcelDate(timestamp: number) {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime()) || date.getFullYear() < 1900 || date.getFullYear() > 9999)
    return null
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
}

/** 只读取当前与历史的已结算伤害，按导出瞬间的顺序编号。 */
export function createSkillFlowDamageWorkbook(entries: readonly WorkbookRecord[]): Promise<Blob> {
  const overview: ReportRow[] = []
  const agents: ReportRow[] = []
  const skills: ReportRow[] = []

  entries.forEach(({ record, referenceNumber }, number) => {
    const label = skillFlowDamageRecordLabel(record)
    const snapshot = record.snapshot
    const reference = referenceNumber == null ? undefined : entries[referenceNumber]?.record
    const delta = reference ? record.team - reference.team : null
    const ratio = reference && reference.team > 0 && delta != null ? delta / reference.team : null
    overview.push({
      highlight: number === 0,
      values: [
        number,
        label,
        localExcelDate(record.savedAt),
        record.agentNames.filter((name) => name !== '未选').join(' / '),
        record.team,
        reference ? `#${referenceNumber} ${skillFlowDamageRecordLabel(reference)}` : null,
        reference?.team ?? null,
        delta,
        ratio,
        snapshot ? '含明细' : '仅总伤',
        snapshot?.uncomputedCount ?? null,
      ],
    })
    if (!snapshot) return

    const damageBySlot = new Map<number, number>()
    for (const line of snapshot.lines) {
      damageBySlot.set(line.slotIndex, (damageBySlot.get(line.slotIndex) ?? 0) + line.total)
      skills.push({
        values: [
          number,
          label,
          line.slotIndex + 1,
          record.agentNames[line.slotIndex] || `槽位 ${line.slotIndex + 1}`,
          line.context ? line.context.flowEntryIndex + 1 : null,
          line.skillName,
          damageTypeLabel(line.damageType),
          line.staggerPhase === 'stagger' ? '失衡' : '非失衡',
          line.count,
          line.count > 0 ? line.total / line.count : null,
          line.total,
        ],
      })
    }
    snapshot.agentIds.forEach((id, slot) => {
      const total = damageBySlot.get(slot) ?? 0
      if (!id && !damageBySlot.has(slot)) return
      const meta = record.slotMeta?.[slot]
      agents.push({
        values: [
          number,
          label,
          slot + 1,
          record.agentNames[slot] || `槽位 ${slot + 1}`,
          meta?.rank ?? null,
          meta?.wengine ?? null,
          meta?.wengineRefine ?? null,
          meta?.disc4 ?? meta?.disc ?? null,
          meta?.disc2 ?? null,
          meta?.text ?? null,
          total,
          record.team > 0 ? total / record.team : null,
        ],
      })
    })
  })

  const sheets = [
    reportSheet(
      '记录总览',
      '第 0 条为导出时的当前流程。差值与变化率按导出时所选参考项比较全队总伤。',
      [
        { title: '序号', width: 9, align: 'center' },
        { title: '记录名称', width: 29 },
        { title: '记录时间', width: 22, format: DATETIME },
        { title: '队伍', width: 28 },
        { title: '全队总伤', width: 18, format: INTEGER },
        { title: '参考记录', width: 27 },
        { title: '参考总伤', width: 17, format: INTEGER },
        { title: '伤害差值', width: 17, format: INTEGER, change: true },
        { title: '变化率', width: 12, format: CHANGE, change: true },
        { title: '明细状态', width: 13 },
        { title: '未结算段', width: 13, format: INTEGER },
      ],
      overview,
    ),
  ]

  if (agents.length) {
    sheets.push(
      reportSheet(
        '角色贡献',
        '每行对应一条记录中的一个角色槽位。伤害占比以该条记录的全队总伤为分母。',
        [
          { title: '序号', width: 9, align: 'center' },
          { title: '记录名称', width: 29 },
          { title: '槽位', width: 9, align: 'center' },
          { title: '角色', width: 17 },
          { title: '影画', width: 9, align: 'center' },
          { title: '音擎', width: 22 },
          { title: '精炼', width: 9, align: 'center' },
          { title: '四件套', width: 20 },
          { title: '两件套', width: 20 },
          { title: '旧配置摘要', width: 21 },
          { title: '角色总伤', width: 18, format: INTEGER },
          { title: '全队占比', width: 13, format: SHARE },
        ],
        agents,
      ),
    )
  }
  if (skills.length) {
    sheets.push(
      reportSheet(
        '招式明细',
        '每行对应一段已结算的招式。平均单次伤害为该段累计伤害除以次数。',
        [
          { title: '序号', width: 9, align: 'center' },
          { title: '记录名称', width: 29 },
          { title: '槽位', width: 9, align: 'center' },
          { title: '角色', width: 17 },
          { title: '流程序号', width: 13, align: 'center' },
          { title: '招式', width: 36 },
          { title: '伤害类型', width: 16 },
          { title: '失衡状态', width: 15 },
          { title: '次数', width: 12, format: COUNT },
          { title: '平均单次伤害', width: 19, format: INTEGER },
          { title: '累计伤害', width: 18, format: INTEGER },
        ],
        skills,
      ),
    )
  }

  return writeExcelFile(sheets, {
    fontFamily: 'Microsoft YaHei',
    features: [workbookFeatures(sheets)],
  }).toBlob()
}
