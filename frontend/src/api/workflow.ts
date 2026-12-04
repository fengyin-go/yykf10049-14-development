import { listRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow } from '@/data/types'
import * as checklistDomain from '@/domain/checklist'
import * as toolDomain from '@/domain/tool'
import * as reqDomain from '@/domain/requisition'

// 跨「出发清单 / 领用结果联 / 工具管理」三模块的工作流编排。
// 领域模块只放纯规则，这里负责取数、落盘和三模块之间的状态联动。

const CHECKLIST = checklistDomain.MODULE
const TOOL = toolDomain.MODULE
const REQUISITION = reqDomain.MODULE

function ok(message: string): ActionResult {
  return { ok: true, message }
}
function fail(message: string): ActionResult {
  return { ok: false, message }
}

function nextId(rows: EntryRow[]): number {
  return rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1
}

function nextBatchSeq(lines: EntryRow[]): number {
  const seqs = lines
    .map((line) => /^BAT-(\d+)$/.exec(String(line.批量编号 ?? '')))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => Number(match[1]))
  return seqs.reduce((max, seq) => Math.max(max, seq), 0) + 1
}

function persist(tools: EntryRow[], lines: EntryRow[], checklists: EntryRow[]): void {
  saveRows(TOOL, tools)
  saveRows(REQUISITION, lines)
  saveRows(CHECKLIST, checklists)
}

function findRow(rows: EntryRow[], id: number): EntryRow | undefined {
  return rows.find((row) => Number(row.id) === id)
}

function linesOfChecklist(lines: EntryRow[], checklistCode: string): EntryRow[] {
  return lines.filter((line) => String(line.清单编号 ?? '') === checklistCode)
}

// 把领用结果联逐项汇总回写到出发清单：已核准 / 实发 / 待领 / 已还。
function syncChecklist(checklists: EntryRow[], lines: EntryRow[], checklistCode: string): void {
  const target = checklists.find((row) => String(row.清单编号 ?? '') === checklistCode)
  if (!target) return
  const summary = checklistDomain.reconcile(linesOfChecklist(lines, checklistCode))
  target.已核准行数 = summary.approved
  target.实发件数 = summary.issued
  target.待领件数 = summary.pending
  target.已还件数 = summary.returned
  target.pending = checklistDomain.isPending(String(target.status))
  if (summary.total > 0 && summary.returned === summary.total) {
    target.status = '已完结'
    target.pending = false
  }
}

// ---------- 查询辅助（供工作台面板使用） ----------

export function linesByChecklist(checklistCode: string): EntryRow[] {
  return linesOfChecklist(listRows(REQUISITION), checklistCode)
}

export function awaitingIssueLines(): EntryRow[] {
  return listRows(REQUISITION).filter((line) => reqDomain.isAwaitingIssue(line))
}

export function missingLines(): EntryRow[] {
  return listRows(REQUISITION).filter((line) => reqDomain.isMissing(line))
}

export function availableTools(toolName = ''): EntryRow[] {
  return listRows(TOOL).filter(
    (tool) => tool.status === toolDomain.TOOL_AVAILABLE && (toolName === '' || tool.工具名称 === toolName),
  )
}

export function checklistSummary(checklistCode: string) {
  return checklistDomain.reconcile(linesByChecklist(checklistCode))
}

// ---------- 批量核领 ----------

export type BatchRequest = { team: string; toolName: string }

// 多支队伍一次提交：登记一批「待核领」结果联行，清单进入待核领。
export function submitBatch(checklistId: number, requests: BatchRequest[], operator: string): ActionResult {
  const checklists = listRows(CHECKLIST)
  const checklist = findRow(checklists, checklistId)
  if (!checklist) return fail(`没有找到编号为 ${checklistId} 的出发清单`)
  if (checklist.status === '已撤回') return fail('已撤回的清单不能再提交批量核领')
  if (checklist.status === '已核领' || checklist.status === '已完结') {
    return fail('该清单已完成核领，缺件补救请到领用结果联办理')
  }

  const clean = requests.map((item) => ({
    team: item.team.trim(),
    toolName: item.toolName.trim(),
  }))
  if (clean.length === 0) return fail('请至少登记一条队伍请领')
  const errors = checklistDomain.validateRequests(clean)
  if (errors.length) return fail(errors.join('；'))

  const lines = listRows(REQUISITION)
  const code = String(checklist.清单编号 ?? '')
  if (linesOfChecklist(lines, code).some((line) => line.status === reqDomain.LINE_PENDING)) {
    return fail('该清单已有待核领行，请先完成本次批量核领')
  }

  let lineId = nextId(lines)
  const added: EntryRow[] = clean.map((item) => ({
    id: lineId++,
    status: reqDomain.LINE_PENDING,
    pending: true,
    abnormal: false,
    结果联编号: '',
    清单编号: code,
    批量编号: '',
    请领队伍: item.team,
    工具名称: item.toolName,
    核领状态: reqDomain.LINE_PENDING,
    实物编号: '',
    领用回执: '',
    缺件原因: '',
    经办: operator,
    附注: '',
  }))

  const teams = [...new Set(clean.map((item) => item.team))]
  const itemSummary = [...new Set(clean.map((item) => item.toolName))]
    .map((name) => {
      const count = clean.filter((item) => item.toolName === name).length
      return count > 1 ? `${name}×${count}` : name
    })
    .join('、')
  checklist.请领队伍 = teams.join('、')
  checklist.装备项目 = itemSummary
  checklist.批量编号 = '待核领'
  checklist.结果联编号 = '待核领'
  checklist.status = '待核领'
  checklist.pending = true

  saveRows(REQUISITION, [...lines, ...added])
  saveRows(CHECKLIST, checklists)
  return ok(`已登记 ${added.length} 条请领，清单「${code}」进入待核领`)
}

// 一次核准整批：在库实物按请领顺序锁定；无实物的行落「缺件」，不阻塞其它已核准行。
export function approveBatch(checklistId: number): ActionResult {
  const checklists = listRows(CHECKLIST)
  const checklist = findRow(checklists, checklistId)
  if (!checklist) return fail(`没有找到编号为 ${checklistId} 的出发清单`)
  if (checklist.status === '已核领' || checklist.status === '已完结') {
    return fail('该清单已完成批量核领，缺件行可在领用结果联里重新核领或更换工具')
  }

  const tools = listRows(TOOL)
  const lines = listRows(REQUISITION)
  const code = String(checklist.清单编号 ?? '')
  const pending = linesOfChecklist(lines, code).filter((line) => line.status === reqDomain.LINE_PENDING)
  if (pending.length === 0) return fail('该清单没有待核领的请领行')

  const seq = nextBatchSeq(lines)
  const batchCode = `BAT-${String(seq).padStart(4, '0')}`
  const bookCode = `RR-${String(seq).padStart(4, '0')}`
  const lockedToolIds = new Set<number>()
  let approvedCount = 0
  let missingCount = 0

  for (const line of pending) {
    const toolName = String(line.工具名称 ?? '')
    const tool = tools.find(
      (item) =>
        !lockedToolIds.has(Number(item.id)) && toolDomain.availableForAllocation(item, toolName),
    )
    line.结果联编号 = bookCode
    line.批量编号 = batchCode
    if (tool) {
      // 同一实物同一时段只能分配给一队：锁定后后续请领看不到它。
      lockedToolIds.add(Number(tool.id))
      tool.status = toolDomain.TOOL_RESERVED
      tool.领用状态 = toolDomain.TOOL_RESERVED
      tool.当前占用队伍 = String(line.请领队伍 ?? '')
      tool.占用结果联 = String(line.id)
      tool.领用回执 = ''
      tool.pending = true
      line.status = reqDomain.LINE_APPROVED
      line.核领状态 = reqDomain.LINE_APPROVED
      line.实物编号 = String(tool.实物编号 ?? '')
      line.缺件原因 = ''
      line.pending = true
      approvedCount += 1
    } else {
      // 未获分配的装备单独保留为缺件，不阻塞同批其它已核准行。
      line.status = reqDomain.LINE_MISSING
      line.核领状态 = reqDomain.LINE_MISSING
      line.实物编号 = ''
      line.缺件原因 = `暂无在库的${toolName}，等待原组归还或由经办更换工具`
      line.pending = true
      missingCount += 1
    }
  }

  checklist.批量编号 = batchCode
  checklist.结果联编号 = bookCode
  checklist.status = '已核领'
  checklist.pending = false
  syncChecklist(checklists, lines, code)
  persist(tools, lines, checklists)
  return ok(`批量核领完成：核准 ${approvedCount} 行、缺件 ${missingCount} 行，结果联 ${bookCode}`)
}

// ---------- 凭证发放（工具页凭领用结果联发出实物） ----------

function issueLine(tools: EntryRow[], lines: EntryRow[], line: EntryRow): ActionResult {
  const lineId = String(line.id)
  if (line.status === reqDomain.LINE_ISSUED || line.status === reqDomain.LINE_RETURNED) {
    const tool = tools.find((item) => String(item.领用回执 ?? '') === String(line.领用回执 ?? '') && line.领用回执)
    if (line.status === reqDomain.LINE_RETURNED) return fail('该行已凭原回执归还，不能重复发放')
    if (tool) return ok(`结果联已兑现：回执 ${line.领用回执}，实物已在 ${line.请领队伍} 手中，重复凭据不再占用实物`)
  }
  if (line.status === reqDomain.LINE_MISSING) {
    return fail('该行为缺件，请先重新核领或更换工具后再发放')
  }
  if (line.status !== reqDomain.LINE_APPROVED) {
    return fail(`核领状态为「${line.status}」，不能发放实物`)
  }
  const tool = tools.find((item) => toolDomain.canIssue(item, lineId))
  if (!tool) return fail('没有找到预留给该结果联的在库实物，无法发放')

  const receipt = reqDomain.receiptOf(Number(line.id))
  tool.status = toolDomain.TOOL_ISSUED
  tool.领用状态 = toolDomain.TOOL_ISSUED
  tool.当前占用队伍 = String(line.请领队伍 ?? '')
  tool.占用结果联 = lineId
  tool.领用回执 = receipt
  tool.pending = false
  line.status = reqDomain.LINE_ISSUED
  line.核领状态 = reqDomain.LINE_ISSUED
  line.实物编号 = String(tool.实物编号 ?? '')
  line.领用回执 = receipt
  line.pending = false
  return ok(`已发出实物 ${tool.实物编号}，回执 ${receipt}，领用队伍 ${line.请领队伍}`)
}

// 从工具页发放：凭该实物预留给的结果联行兑现。
export function issueTool(toolId: number): ActionResult {
  const tools = listRows(TOOL)
  const tool = findRow(tools, toolId)
  if (!tool) return fail(`没有找到编号为 ${toolId} 的工具实物`)
  const lines = listRows(REQUISITION)

  if (tool.status === toolDomain.TOOL_ISSUED) {
    return ok(`实物已发放（回执 ${tool.领用回执 || '—'}），重复领取同一张成功凭据不再占用一件实物`)
  }
  const line = lines.find((item) => String(item.id) === String(tool.占用结果联 ?? ''))
  if (!line) return fail('该实物没有关联的领用结果联，不能发放')

  const result = issueLine(tools, lines, line)
  if (!result.ok) return result
  const checklists = listRows(CHECKLIST)
  syncChecklist(checklists, lines, String(line.清单编号 ?? ''))
  persist(tools, lines, checklists)
  return result
}

// 从结果联行发放：按行找到预留实物兑现。
export function issueByLine(lineId: number): ActionResult {
  const lines = listRows(REQUISITION)
  const line = findRow(lines, lineId)
  if (!line) return fail(`没有找到编号为 ${lineId} 的领用结果联行`)
  const tools = listRows(TOOL)
  const result = issueLine(tools, lines, line)
  if (!result.ok) return result
  const checklists = listRows(CHECKLIST)
  syncChecklist(checklists, lines, String(line.清单编号 ?? ''))
  persist(tools, lines, checklists)
  return result
}

// ---------- 归还 ----------

function completeReturn(tools: EntryRow[], lines: EntryRow[], tool: EntryRow): EntryRow | undefined {
  const receipt = String(tool.领用回执 ?? '')
  const line = lines.find((item) => String(item.领用回执 ?? '') === receipt && receipt !== '')
  tool.status = toolDomain.TOOL_AVAILABLE
  tool.领用状态 = toolDomain.TOOL_AVAILABLE
  tool.当前占用队伍 = ''
  tool.占用结果联 = ''
  tool.领用回执 = ''
  tool.pending = false
  if (line) {
    line.status = reqDomain.LINE_RETURNED
    line.核领状态 = reqDomain.LINE_RETURNED
    line.pending = false
  }
  return line
}

// 已领行凭原回执办理归还：先登记「归还途中」，原借用人确认后实物回库。
export function returnTool(toolId: number): ActionResult {
  const tools = listRows(TOOL)
  const tool = findRow(tools, toolId)
  if (!tool) return fail(`没有找到编号为 ${toolId} 的工具实物`)
  const lines = listRows(REQUISITION)

  if (tool.status === toolDomain.TOOL_ISSUED) {
    tool.status = toolDomain.TOOL_RETURNING
    tool.领用状态 = toolDomain.TOOL_RETURNING
    tool.pending = true
    saveRows(TOOL, tools)
    return ok(`回执 ${tool.领用回执} 的归还确认已登记，实物归还途中，暂不能分给新组`)
  }
  if (tool.status !== toolDomain.TOOL_RETURNING) {
    return fail(`实物当前为「${tool.status}」，没有可办理归还的领用记录`)
  }

  const line = completeReturn(tools, lines, tool)
  const checklists = listRows(CHECKLIST)
  if (line) syncChecklist(checklists, lines, String(line.清单编号 ?? ''))
  persist(tools, lines, checklists)
  return ok(`实物 ${tool.实物编号} 已回库，回执对应的领用行已登记归还`)
}

// 归还与领取同时操作：只能在原组实物归还（归还途中→回库）之后交到新组。
export function returnAndReissue(toolId: number, lineId: number): ActionResult {
  const tools = listRows(TOOL)
  const tool = findRow(tools, toolId)
  if (!tool) return fail(`没有找到编号为 ${toolId} 的工具实物`)
  const lines = listRows(REQUISITION)
  const target = findRow(lines, lineId)
  if (!target) return fail(`没有找到编号为 ${lineId} 的领用结果联行`)

  if (tool.status === toolDomain.TOOL_ISSUED) {
    return fail('原组仍持有该实物，须先完成归还确认；不能在归还前同时核领给新组')
  }
  if (tool.status !== toolDomain.TOOL_RETURNING) {
    return fail(`实物当前为「${tool.status}」，请用凭证发放或重新核领办理`)
  }
  if (reqDomain.isFulfilled(target)) {
    return fail('目标结果联行已领取实物，不能再次核领')
  }
  if (String(target.工具名称 ?? '') !== String(tool.工具名称 ?? '')) {
    return fail(`实物型号不符：该实物为${tool.工具名称}，结果联请领的是${target.工具名称}`)
  }

  const oldLine = completeReturn(tools, lines, tool)
  // 回库之后立即交到新组：预留并一次性发放。
  const receipt = reqDomain.receiptOf(Number(target.id))
  tool.status = toolDomain.TOOL_ISSUED
  tool.领用状态 = toolDomain.TOOL_ISSUED
  tool.当前占用队伍 = String(target.请领队伍 ?? '')
  tool.占用结果联 = String(target.id)
  tool.领用回执 = receipt
  tool.pending = false
  target.status = reqDomain.LINE_ISSUED
  target.核领状态 = reqDomain.LINE_ISSUED
  target.实物编号 = String(tool.实物编号 ?? '')
  target.领用回执 = receipt
  target.缺件原因 = ''
  target.pending = false

  const checklists = listRows(CHECKLIST)
  if (oldLine) syncChecklist(checklists, lines, String(oldLine.清单编号 ?? ''))
  syncChecklist(checklists, lines, String(target.清单编号 ?? ''))
  persist(tools, lines, checklists)
  return ok(`原组实物归还后已交给 ${target.请领队伍}：回执 ${receipt}，实物 ${tool.实物编号}`)
}

// ---------- 缺件补救：重新核领 / 更换工具 ----------

// 原组归还后，对未领的缺件行重新锁定一件同型号在库实物。
export function reallocateLine(lineId: number): ActionResult {
  const lines = listRows(REQUISITION)
  const line = findRow(lines, lineId)
  if (!line) return fail(`没有找到编号为 ${lineId} 的领用结果联行`)
  if (reqDomain.isFulfilled(line)) return fail('该行已领取实物，不能重新核领')
  if (line.status === reqDomain.LINE_APPROVED && String(line.实物编号 ?? '') !== '') {
    return ok(`该行已核准并锁定实物 ${line.实物编号}，等待工具页凭证发放`)
  }
  const tools = listRows(TOOL)
  const tool = tools.find((item) => toolDomain.availableForAllocation(item, String(line.工具名称 ?? '')))
  if (!tool) {
    return fail(`暂无可分配的${line.工具名称}，请等待原组实物归还后再重新核领`)
  }
  tool.status = toolDomain.TOOL_RESERVED
  tool.领用状态 = toolDomain.TOOL_RESERVED
  tool.当前占用队伍 = String(line.请领队伍 ?? '')
  tool.占用结果联 = String(line.id)
  tool.领用回执 = ''
  tool.pending = true
  line.status = reqDomain.LINE_APPROVED
  line.核领状态 = reqDomain.LINE_APPROVED
  line.实物编号 = String(tool.实物编号 ?? '')
  line.缺件原因 = ''
  line.pending = true

  const checklists = listRows(CHECKLIST)
  syncChecklist(checklists, lines, String(line.清单编号 ?? ''))
  persist(tools, lines, checklists)
  return ok(`已重新核领：实物 ${tool.实物编号} 预留给 ${line.请领队伍}`)
}

// 原经办返回后，对未领行（缺件/已核准未发）更换为另一种可用工具。
export function replaceTool(lineId: number, newToolName: string, operator: string): ActionResult {
  const trimmedName = newToolName.trim()
  if (!trimmedName) return fail('请填写要更换的工具名称')
  const lines = listRows(REQUISITION)
  const line = findRow(lines, lineId)
  if (!line) return fail(`没有找到编号为 ${lineId} 的领用结果联行`)
  if (reqDomain.isFulfilled(line)) return fail('该行已领取实物，须凭原回执归还后再处理，不能直接更换')

  const tools = listRows(TOOL)
  const newTool = tools.find((item) => toolDomain.availableForAllocation(item, trimmedName))
  if (!newTool) return fail(`没有在库的${trimmedName}可更换，请等待回库或改选其它工具`)
  // 确认新工具可用后，才释放已核准未发行的原预留实物，避免失败时留下无主预留。
  const reserved = tools.find((item) => String(item.占用结果联 ?? '') === String(line.id))
  if (reserved) {
    reserved.status = toolDomain.TOOL_AVAILABLE
    reserved.领用状态 = toolDomain.TOOL_AVAILABLE
    reserved.当前占用队伍 = ''
    reserved.占用结果联 = ''
    reserved.领用回执 = ''
    reserved.pending = false
  }
  const tool = newTool

  tool.status = toolDomain.TOOL_RESERVED
  tool.领用状态 = toolDomain.TOOL_RESERVED
  tool.当前占用队伍 = String(line.请领队伍 ?? '')
  tool.占用结果联 = String(line.id)
  tool.领用回执 = ''
  tool.pending = true
  line.工具名称 = trimmedName
  line.实物编号 = String(tool.实物编号 ?? '')
  line.缺件原因 = ''
  line.经办 = operator.trim() || String(line.经办 ?? '')
  line.status = reqDomain.LINE_APPROVED
  line.核领状态 = reqDomain.LINE_APPROVED
  line.pending = true

  const checklists = listRows(CHECKLIST)
  syncChecklist(checklists, lines, String(line.清单编号 ?? ''))
  persist(tools, lines, checklists)
  return ok(`已为 ${line.请领队伍} 更换为 ${trimmedName}（实物 ${tool.实物编号}），等待凭证发放`)
}

// 登记后、批量录入前的清单可手动提交到待核领；已有待核领行的清单保持现状。
function submitChecklist(id: number): ActionResult {
  const checklists = listRows(CHECKLIST)
  const checklist = findRow(checklists, id)
  if (!checklist) return fail(`没有找到编号为 ${id} 的出发清单`)
  if (checklist.status === '已撤回') return fail('已撤回的清单不能再提交核领')
  if (checklist.status === '待核领') return ok('该清单已在待核领，等待批量核领')
  if (checklist.status === '已核领' || checklist.status === '已完结') {
    return fail('该清单已完成核领，不能再提交')
  }
  checklist.status = '待核领'
  checklist.pending = true
  saveRows(CHECKLIST, checklists)
  return ok(`清单「${checklist.清单编号}」已提交待核领`)
}

// 手动刷新对单：实发/待领按领用结果联逐项重算并回写出发清单。
export function refreshChecklist(checklistId: number): ActionResult {
  const checklists = listRows(CHECKLIST)
  const checklist = findRow(checklists, checklistId)
  if (!checklist) return fail(`没有找到编号为 ${checklistId} 的出发清单`)
  const lines = listRows(REQUISITION)
  const before = {
    issued: checklist.实发件数,
    pending: checklist.待领件数,
    returned: checklist.已还件数,
  }
  syncChecklist(checklists, lines, String(checklist.清单编号 ?? ''))
  saveRows(CHECKLIST, checklists)
  const summary = checklistDomain.reconcile(linesOfChecklist(lines, String(checklist.清单编号 ?? '')))
  if (
    before.issued === summary.issued &&
    before.pending === summary.pending &&
    before.returned === summary.returned
  ) {
    return ok('对单完成：实发、待领、已还与领用结果联一致，无变化')
  }
  return ok(`对单完成：实发 ${summary.issued}、待领 ${summary.pending}、已还 ${summary.returned}，已回写出发清单`)
}

// ---------- 撤回（带占用保护） ----------

function withdrawChecklist(id: number): ActionResult {
  const checklists = listRows(CHECKLIST)
  const checklist = findRow(checklists, id)
  if (!checklist) return fail(`没有找到编号为 ${id} 的出发清单`)
  if (checklist.status === '已核领' || checklist.status === '已完结') {
    return fail('清单已生成领用结果联，不能撤回；已领装备请凭回执逐行归还')
  }
  const lines = listRows(REQUISITION)
  for (const line of linesOfChecklist(lines, String(checklist.清单编号 ?? ''))) {
    if (line.status === reqDomain.LINE_PENDING) {
      line.status = '已撤回'
      line.核领状态 = '已撤回'
      line.pending = false
      line.abnormal = true
    }
  }
  checklist.status = '已撤回'
  checklist.pending = false
  checklist.abnormal = true
  saveRows(REQUISITION, lines)
  saveRows(CHECKLIST, checklists)
  return ok('出发清单已撤回，未核领的请领行一并作废')
}

function withdrawLine(id: number): ActionResult {
  const lines = listRows(REQUISITION)
  const line = findRow(lines, id)
  if (!line) return fail(`没有找到编号为 ${id} 的领用结果联行`)
  if (reqDomain.isFulfilled(line)) return fail('该行已发放实物，请凭原回执归还，不能直接撤回')
  const tools = listRows(TOOL)
  const reserved = tools.find((item) => String(item.占用结果联 ?? '') === String(line.id))
  if (reserved) {
    reserved.status = toolDomain.TOOL_AVAILABLE
    reserved.领用状态 = toolDomain.TOOL_AVAILABLE
    reserved.当前占用队伍 = ''
    reserved.占用结果联 = ''
    reserved.领用回执 = ''
    reserved.pending = false
  }
  line.status = '已撤回'
  line.核领状态 = '已撤回'
  line.pending = false
  line.abnormal = true
  const checklists = listRows(CHECKLIST)
  syncChecklist(checklists, lines, String(line.清单编号 ?? ''))
  persist(tools, lines, checklists)
  return ok('领用结果联行已撤回，预留实物已释放回库')
}

function withdrawTool(id: number): ActionResult {
  const tools = listRows(TOOL)
  const tool = findRow(tools, id)
  if (!tool) return fail(`没有找到编号为 ${id} 的工具实物`)
  if (toolDomain.isOccupied(tool)) {
    return fail('实物处于预留/领用/归还途中，须先结清占用才能撤回')
  }
  tool.status = '已撤回'
  tool.领用状态 = '已撤回'
  tool.pending = false
  tool.abnormal = true
  saveRows(TOOL, tools)
  return ok(`实物 ${tool.实物编号} 已撤回`)
}

// local-service 的行级动作统一入口：命中工作流动作就交给这里编排。
export function dispatchWorkflow(key: string, id: number, action: string): ActionResult {
  if (key === CHECKLIST) {
    if (action === '批量核领') return approveBatch(id)
    if (action === '刷新对单') return refreshChecklist(id)
    if (action === '提交核领') return submitChecklist(id)
    if (action === '撤回记录') return withdrawChecklist(id)
  }
  if (key === REQUISITION) {
    if (action === '重新核领') return reallocateLine(id)
    if (action === '更换工具') return fail('请在「更换工具」面板填写新工具名称后办理')
    if (action === '撤回记录') return withdrawLine(id)
  }
  if (key === TOOL) {
    if (action === '凭证发放') return issueTool(id)
    if (action === '确认归还') return returnTool(id)
    if (action === '归还并核领') return fail('请在「归还并核领」面板选择要交给的新组结果联行')
    if (action === '撤回记录') return withdrawTool(id)
  }
  return fail(`「${action}」不是可编排的工作流动作`)
}
