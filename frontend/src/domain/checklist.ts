import type { EntryRow } from '@/data/types'

export const MODULE = 'checklist'
export const ENTITY = '出发清单'
export const NAME = '出发清单'
export const OPERATION_TERM = '清单确认'

// 一张出发清单承载多支队伍一次提交的批量核领；对单数字按领用结果联实时回算。
export const FIELDS = [
  '清单编号',
  '任务区域',
  '请领队伍',
  '装备项目',
  '批量编号',
  '结果联编号',
  '已核准行数',
  '实发件数',
  '待领件数',
  '已还件数',
  '负责人',
  '附注',
]
// 清单先建单、再批量录入队伍请领，因此建单只要求编号与任务区域。
export const REQUIRED_FIELDS = ['清单编号', '任务区域']
export const STATUS_ORDER = ['草稿', '待核领', '已核领', '已完结', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  批量核领: '已核领',
  提交核领: '待核领',
  刷新对单: '已核领',
  撤回记录: '已撤回',
}
// 行级动作里属于工作流编排的，由 api/workflow 接管，不走通用状态机。
export const WORKFLOW_ACTIONS = ['批量核领', '刷新对单']

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function isPending(status: string): boolean {
  return status === '草稿' || status === '待核领'
}

// 批量核领入参里的一条请领：哪支队伍要哪种工具。
export type RequisitionRequest = { team: string; toolName: string }

// 批量提交前的字段校验：队伍与装备成对出现，不允许空行。
export function validateRequests(requests: RequisitionRequest[]): string[] {
  const errors: string[] = []
  requests.forEach((item, index) => {
    if (!item.team.trim() || !item.toolName.trim()) {
      errors.push(`第 ${index + 1} 行请领缺少队伍或装备项目`)
    }
  })
  return errors
}

export type ReconcileSummary = {
  total: number
  approved: number
  issued: number
  pending: number
  returned: number
  missing: number
}

// 逐项对回：同一出发清单下，已核准、实发、待领、已还各有多少，全部从领用结果联实时算出。
export function reconcile(lines: EntryRow[]): ReconcileSummary {
  const summary: ReconcileSummary = { total: lines.length, approved: 0, issued: 0, pending: 0, returned: 0, missing: 0 }
  for (const line of lines) {
    const status = String(line.status)
    if (status === '缺件') summary.missing += 1
    if (status === '已核准' || status === '已发放' || status === '已归还') summary.approved += 1
    if (status === '已发放' || status === '已归还') summary.issued += 1
    if (status === '已核准') summary.pending += 1
    if (status === '已归还') summary.returned += 1
  }
  // 缺件行在等到实物前一直算待领，因此待领还包含未兑现的缺件。
  summary.pending += summary.missing
  return summary
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
