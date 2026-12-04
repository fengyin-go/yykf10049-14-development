import type { EntryRow } from '@/data/types'

export const MODULE = 'tool'
export const ENTITY = '工具'
export const NAME = '工具管理'
export const OPERATION_TERM = '工具确认'

// 工具管理里每一行就是一件可独立发放/回收的实物（同型号多件 = 多行）。
export const FIELDS = [
  '工具名称',
  '规格型号',
  '实物编号',
  '领用状态',
  '当前占用队伍',
  '占用结果联',
  '领用回执',
  '归还期限',
  '负责人',
  '附注',
]
export const REQUIRED_FIELDS = ['工具名称', '规格型号', '实物编号']

// 实物生命周期：在库 → 已预留（批量核领锁定给某队）→ 已领用（凭结果联发出实物）
// → 归还途中（原借用人的归还确认在途）→ 在库；已撤回不参与发放。
export const STATUS_ORDER = ['在库', '已预留', '已领用', '归还途中', '已撤回']
export const TOOL_AVAILABLE = '在库'
export const TOOL_RESERVED = '已预留'
export const TOOL_ISSUED = '已领用'
export const TOOL_RETURNING = '归还途中'

// 行级动作里属于工作流编排的，由 api/workflow 接管。
export const WORKFLOW_ACTIONS = ['凭证发放', '确认归还', '归还并核领', '撤回记录']
export const ACTION_RULES: Record<string, string> = {
  凭证发放: '已领用',
  确认归还: '在库',
  归还并核领: '已领用',
  撤回记录: '已撤回',
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function isPending(status: string): boolean {
  return status === TOOL_RESERVED || status === TOOL_RETURNING
}

// 一件实物同一时段只能被一条未结清（未归还）的结果联占用。
export function isOccupied(tool: EntryRow): boolean {
  return tool.status === TOOL_RESERVED || tool.status === TOOL_ISSUED || tool.status === TOOL_RETURNING
}

// 批量核领只允许锁定在库实物；已预留/已领用/归还途中都不能再分给第二支队伍。
export function availableForAllocation(tool: EntryRow, toolName: string): boolean {
  return tool.工具名称 === toolName && tool.status === TOOL_AVAILABLE
}

// 凭证发放只认已预留到本结果联的实物。
export function canIssue(tool: EntryRow, lineId: string): boolean {
  return tool.status === TOOL_RESERVED && String(tool.占用结果联 ?? '') === lineId
}

// 已领用行凭原回执办理归还。
export function canReturn(tool: EntryRow, receipt: string): boolean {
  return (
    (tool.status === TOOL_ISSUED || tool.status === TOOL_RETURNING) &&
    String(tool.领用回执 ?? '') === receipt &&
    receipt !== ''
  )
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
