import type { EntryRow } from '@/data/types'

export const MODULE = 'requisition'
export const ENTITY = '领用结果联'
export const NAME = '领用结果联'
export const OPERATION_TERM = '核领'

// 领用结果联：批量核领后逐条保留各队结果，工具管理据此发放已核准装备。
// 一条记录 = 一张结果联里某支队伍对某一种工具的一行核领结果。
export const FIELDS = [
  '结果联编号',
  '清单编号',
  '批量编号',
  '请领队伍',
  '工具名称',
  '核领状态',
  '实物编号',
  '领用回执',
  '缺件原因',
  '经办',
  '附注',
]
export const REQUIRED_FIELDS = ['结果联编号', '清单编号', '请领队伍', '工具名称']

// 待核领 →（批量核领）已核准（锁到实物）/ 缺件（暂无实物，逐条保留，不阻塞其它行）
// 已核准 →（凭证发放）已发放；已发放 →（凭回执归还）已归还
// 缺件/已核准 未领前可由原经办「更换工具」或在实物回库后「重新核领」。
export const STATUS_ORDER = ['待核领', '已核准', '缺件', '已发放', '已归还', '已撤回']
export const LINE_PENDING = '待核领'
export const LINE_APPROVED = '已核准'
export const LINE_MISSING = '缺件'
export const LINE_ISSUED = '已发放'
export const LINE_RETURNED = '已归还'

export const WORKFLOW_ACTIONS = ['重新核领', '更换工具']
export const ACTION_RULES: Record<string, string> = {
  重新核领: '已核准',
  撤回记录: '已撤回',
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function isPending(status: string): boolean {
  return status === LINE_PENDING || status === LINE_APPROVED || status === LINE_MISSING
}

// 只有还没把实物领走的行（已核准 / 缺件）才能更换工具或重新核领。
export function isFulfilled(line: EntryRow): boolean {
  return line.status === LINE_ISSUED || line.status === LINE_RETURNED
}

// 已核准且已锁定实物、等待工具页发放。
export function isAwaitingIssue(line: EntryRow): boolean {
  return line.status === LINE_APPROVED && String(line.实物编号 ?? '') !== ''
}

// 缺件行：核领时没有可分配实物，等待原组归还或经办更换。
export function isMissing(line: EntryRow): boolean {
  return line.status === LINE_MISSING
}

export function receiptOf(lineId: number): string {
  return `RCPT-${String(lineId).padStart(4, '0')}`
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}台账`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
