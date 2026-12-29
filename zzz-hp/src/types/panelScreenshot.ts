import type { AffixDriveDiscMainStats, PanelStats } from '@/types/calculatorPanel'

export interface PanelScreenshotRecognition {
  agentId: string | null
  agentName: string | null
  rank: number | null
  wengineId: string | null
  wengineName: string | null
  wengineRefine: number | null
  twoPieceDriveDiscId: string | null
  twoPieceDriveDiscName: string | null
  fourPieceDriveDiscId: string | null
  fourPieceDriveDiscName: string | null
  externalPanel: Partial<PanelStats>
  /** 识别到的 4/5/6 号盘主属性（写入「词条导入」页的主属性输入） */
  driveDiscMainStats?: Partial<AffixDriveDiscMainStats>
  warnings: string[]
}
