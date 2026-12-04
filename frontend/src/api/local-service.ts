import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import { dispatchWorkflow } from '@/api/workflow'
import * as checklistDomain from '@/domain/checklist'
import * as toolDomain from '@/domain/tool'
import * as reqDomain from '@/domain/requisition'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

// 这三个模块的行级动作由工作流编排（跨模块联动 + 实物占用不变量），不走通用状态机。
const WORKFLOW_MODULES = new Set([
  checklistDomain.MODULE,
  toolDomain.MODULE,
  reqDomain.MODULE,
])

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  applyInitialWorkflowState(key, entry)
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

// 工作流模块的初始态由领域规则决定，避免登记出一张没有状态的实物/结果联。
function applyInitialWorkflowState(key: string, entry: EntryRow): void {
  if (key === toolDomain.MODULE) {
    entry.status = toolDomain.TOOL_AVAILABLE
    entry.领用状态 = toolDomain.TOOL_AVAILABLE
    entry.当前占用队伍 = entry.当前占用队伍 ?? ''
    entry.占用结果联 = entry.占用结果联 ?? ''
    entry.领用回执 = entry.领用回执 ?? ''
    entry.pending = false
  } else if (key === reqDomain.MODULE) {
    entry.status = reqDomain.LINE_PENDING
    entry.核领状态 = reqDomain.LINE_PENDING
    entry.pending = true
  } else if (key === checklistDomain.MODULE) {
    entry.status = '草稿'
    entry.批量编号 = entry.批量编号 ?? ''
    entry.结果联编号 = entry.结果联编号 ?? ''
    entry.已核准行数 = 0
    entry.实发件数 = 0
    entry.待领件数 = 0
    entry.已还件数 = 0
    entry.pending = true
  }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  // 工作流模块的动作跨模块联动，交给编排层；未登记的动作直接拒绝。
  if (WORKFLOW_MODULES.has(key)) {
    if (!meta.actions.includes(action)) {
      return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
    }
    if (!listRows(key).some((row) => Number(row.id) === id)) {
      return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
    }
    return dispatchWorkflow(key, id, action)
  }
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}

// 工作流 API 统一从本地服务入口转出，页面只依赖 local-service。
export {
  submitBatch,
  approveBatch,
  issueTool,
  issueByLine,
  returnTool,
  returnAndReissue,
  reallocateLine,
  replaceTool,
  refreshChecklist,
  linesByChecklist,
  awaitingIssueLines,
  missingLines,
  availableTools,
  checklistSummary,
} from '@/api/workflow'
export type { BatchRequest } from '@/api/workflow'
