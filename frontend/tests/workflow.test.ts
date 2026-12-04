/* eslint-disable no-console */
// 工作流端到端测试：在 Node 里给 localStorage/window 打桩，直接驱动 src 下的真实数据层。
// 覆盖出发清单批量核领、领用结果联、工具管理三模块之间的全部不变量。
import { resetRows, listRows } from '@/data/local-store'
import { createEntry, runAction } from '@/api/local-service'
import {
  submitBatch,
  approveBatch,
  issueTool,
  issueByLine,
  returnTool,
  returnAndReissue,
  reallocateLine,
  replaceTool,
  refreshChecklist,
  checklistSummary,
} from '@/api/workflow'

let passed = 0
let failed = 0

function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${name}`)
  } else {
    failed += 1
    console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`)
  }
}

function findTool(code: string) {
  return listRows('tool').find((row) => row.实物编号 === code)!
}
function findLine(id: number) {
  return listRows('requisition').find((row) => Number(row.id) === id)!
}
function findLineBy(team: string, toolName: string, code: string) {
  return listRows('requisition').find(
    (row) => row.清单编号 === code && row.请领队伍 === team && row.工具名称 === toolName,
  )!
}
function findChecklist(id: number) {
  return listRows('checklist').find((row) => Number(row.id) === id)!
}

// 每个场景建一张独立清单，避免与种子里的演示数据互相干扰。
let seq = 0
function newChecklist(): { id: number; code: string } {
  seq += 1
  const code = `CHEC-T${seq}`
  const result = createEntry('checklist', {
    清单编号: code,
    任务区域: `测试区域${seq}`,
    请领队伍: '',
    装备项目: '',
  })
  if (!result.ok) throw new Error(result.message)
  const row = listRows('checklist').find((item) => item.清单编号 === code)!
  return { id: Number(row.id), code }
}

// 跨模块不变量：任意时刻都必须成立。
function assertInvariants(ctx: string): void {
  const tools = listRows('tool')
  const lines = listRows('requisition')

  // 1. 同一结果联行最多占用一件实物；一件实物同一时段只挂一条占用。
  const activeRefs = new Set<string>()
  for (const tool of tools) {
    const ref = String(tool.占用结果联 ?? '')
    if (!ref) continue
    if (activeRefs.has(ref)) throw new Error(`${ctx}: 结果联行 ${ref} 同时占用多件实物`)
    activeRefs.add(ref)
  }
  // 2. 未结清实物互不重复分配。
  const occupied = new Set<string>()
  for (const tool of tools) {
    if (tool.status === '已预留' || tool.status === '已领用' || tool.status === '归还途中') {
      if (occupied.has(String(tool.实物编号))) throw new Error(`${ctx}: 实物 ${tool.实物编号} 被重复分配`)
      occupied.add(String(tool.实物编号))
    }
  }
  // 3. 已发放/已归还行必须挂成功回执，且每张回执最多对应一件实物。
  const receipts = new Map<string, string>()
  for (const line of lines) {
    if (line.status === '已发放' || line.status === '已归还') {
      const receipt = String(line.领用回执 ?? '')
      if (!receipt) throw new Error(`${ctx}: 行 ${line.id} 已发放却没有回执`)
      if (receipts.has(receipt)) throw new Error(`${ctx}: 回执 ${receipt} 被重复使用`)
      receipts.set(receipt, String(line.实物编号))
    }
  }
  for (const tool of tools) {
    const receipt = String(tool.领用回执 ?? '')
    if (receipt && receipts.has(receipt) && receipts.get(receipt) !== String(tool.实物编号)) {
      throw new Error(`${ctx}: 回执 ${receipt} 对应的实物不一致`)
    }
  }
  // 4. 已核准行必须锁定实物；缺件行必须没有实物。
  for (const line of lines) {
    if (line.status === '已核准' && !String(line.实物编号 ?? '')) {
      throw new Error(`${ctx}: 已核准行 ${line.id} 缺少锁定实物`)
    }
    if (line.status === '缺件' && String(line.实物编号 ?? '')) {
      throw new Error(`${ctx}: 缺件行 ${line.id} 不应锁定实物`)
    }
  }
}

function reset(): void {
  resetRows('tool')
  resetRows('checklist')
  resetRows('requisition')
}

// ---------- 场景 A：题面主线 ----------
function scenarioA(): void {
  console.log('场景 A：甲乙两队同清单批量核领，T1 唯一、T2 归还途中')
  reset()
  const sheet = newChecklist()

  const submit = submitBatch(
    sheet.id,
    [
      { team: '甲队', toolName: 'T1' },
      { team: '乙队', toolName: 'T1' },
      { team: '乙队', toolName: 'T2' },
    ],
    '调度员',
  )
  check('多队多装备一次提交成功', submit.ok, submit.message)
  check('清单进入待核领', findChecklist(sheet.id).status === '待核领')

  const bad = submitBatch(sheet.id, [{ team: '  ', toolName: 'T1' }], '调度员')
  check('空队伍的请领被拒绝', !bad.ok, bad.message)
  const empty = submitBatch(sheet.id, [], '调度员')
  check('空批量被拒绝', !empty.ok, empty.message)
  assertInvariants('提交后')

  const approve = approveBatch(sheet.id)
  check('批量核领成功', approve.ok, approve.message)
  const lineT1A = findLineBy('甲队', 'T1', sheet.code)
  const lineT1B = findLineBy('乙队', 'T1', sheet.code)
  const lineT2B = findLineBy('乙队', 'T2', sheet.code)
  check('一队 T1 已核准并锁定唯一实物 T1-01', lineT1A.status === '已核准' && lineT1A.实物编号 === 'T1-01')
  check('另一队 T1 落缺件（两队同请仅一件）', lineT1B.status === '缺件' && lineT1B.实物编号 === '')
  check('T2 未归还时请领落缺件，不影响 T1 核准', lineT2B.status === '缺件', lineT2B.status)
  check('缺件行逐条保留缺件原因', String(lineT1B.缺件原因).includes('T1'))
  check('T1-01 已预留且只锁给一队', findTool('T1-01').status === '已预留' && findTool('T1-01').当前占用队伍 === '甲队')
  const summaryAfterApprove = checklistSummary(sheet.code)
  check('未获分配不阻塞其它已核准行', summaryAfterApprove.approved === 1 && summaryAfterApprove.missing === 2)
  assertInvariants('批量核领后')

  check('已核领清单不能再次批量核领', !approveBatch(sheet.id).ok)

  // T1 的成功结果可兑现（T2 仍在归还途中也不受影响）。
  const issue = issueByLine(Number(lineT1A.id))
  check('T1 成功结果联可兑现发放', issue.ok, issue.message)
  const receipt = String(findLine(Number(lineT1A.id)).领用回执)
  check('发放后生成成功回执', /^RCPT-\d{4}$/.test(receipt))
  check('T1-01 已领用', findTool('T1-01').status === '已领用')

  // 重复领同一张成功凭据不能再占用一件实物。
  const issueAgain = issueByLine(Number(lineT1A.id))
  const t1Receipts = listRows('tool').filter((t) => t.领用回执 === receipt).length
  check('重复凭证不再占用第二件实物（幂等）', issueAgain.ok && t1Receipts === 1, issueAgain.message)
  assertInvariants('T1 发放后')

  check('无在库 T1 时重新核领被拒绝', !reallocateLine(Number(lineT1B.id)).ok)
  check('失败不改变已发放行', findLine(Number(lineT1A.id)).status === '已发放')

  // 已被原组持有的实物（已领用）不能在归还前同时核领给新组。
  const blockedByIssued = returnAndReissue(Number(findTool('T1-01').id), Number(lineT1B.id))
  check('原组仍持有的实物不能在归还前同时核领', !blockedByIssued.ok, blockedByIssued.message)

  // 归还途中的 T2：可在确认回库的同一操作里交给新组。
  const t2 = findTool('T2-01')
  const reissue = returnAndReissue(Number(t2.id), Number(lineT2B.id))
  check('T2 归还并核领到新组成功', reissue.ok, reissue.message)
  const t2After = findTool('T2-01')
  check('T2-01 已交给乙队且挂新回执', t2After.status === '已领用' && t2After.当前占用队伍 === '乙队' && /^RCPT-\d{4}$/.test(String(t2After.领用回执)))
  check('乙队 T2 结果联转为已发放', findLine(Number(lineT2B.id)).status === '已发放')
  check('原组历史领用行已登记归还', findLine(900).status === '已归还')
  assertInvariants('T2 归还并核领后')

  const summary = checklistSummary(sheet.code)
  check('对单：核准 2、实发 2、待领 1、已还 0、缺件 1',
    summary.approved === 2 && summary.issued === 2 && summary.pending === 1 && summary.returned === 0 && summary.missing === 1,
    JSON.stringify(summary))
  const sheetRow = findChecklist(sheet.id)
  check('对单数字已回写出发清单',
    Number(sheetRow.实发件数) === 2 && Number(sheetRow.待领件数) === 1 && Number(sheetRow.已还件数) === 0)
  check('刷新对单可重复执行', refreshChecklist(sheet.id).ok)
}

// ---------- 场景 B：两步归还 + 缺件重新核领 + 全量归还完结 ----------
function scenarioB(): void {
  console.log('场景 B：归还确认两步流、原组回库后重新核领、清单完结')
  reset()
  const sheet = newChecklist()
  submitBatch(sheet.id, [
    { team: '甲队', toolName: 'T1' },
    { team: '乙队', toolName: 'T1' },
  ], '调度员')
  approveBatch(sheet.id)
  const lineA = findLineBy('甲队', 'T1', sheet.code)
  const lineB = findLineBy('乙队', 'T1', sheet.code)
  issueByLine(Number(lineA.id))
  const t1 = findTool('T1-01')
  const receipt = String(t1.领用回执)

  // 已领用实物在未登记归还前不能核领给新组（此刻 T1-01 仍在甲队手中）。
  check('已领用未归还的实物不能直接核领给新组', !returnAndReissue(Number(t1.id), Number(lineB.id)).ok)

  // 已领行凭原回执办理归还：第一步登记归还途中。
  check('凭原回执登记归还确认（归还途中）', returnTool(Number(t1.id)).ok && findTool('T1-01').status === '归还途中')
  check('归还途中结果联仍记已发放', findLine(Number(lineA.id)).status === '已发放')
  check('归还途中的实物仍被占用，普通重新核领抢不到', !reallocateLine(Number(lineB.id)).ok)

  // 第二步确认回库。
  check('归还确认完成、实物回库', returnTool(Number(t1.id)).ok && findTool('T1-01').status === '在库')
  check('结果联行凭原回执转为已归还', findLine(Number(lineA.id)).status === '已归还')
  check('回库后清空占用与回执', findTool('T1-01').占用结果联 === '' && findTool('T1-01').领用回执 === '')
  check('原回执不再能重复办理归还', !returnTool(Number(t1.id)).ok)
  assertInvariants('T1 归还后')

  // 原组回库后，缺件行重新核领。
  const reallocate = reallocateLine(Number(lineB.id))
  check('实物回库后缺件行可重新核领', reallocate.ok && findLine(Number(lineB.id)).status === '已核准', reallocate.message)
  check('T1-01 重新预留给乙队', findTool('T1-01').当前占用队伍 === '乙队')
  check('重新核领后可兑现发放', issueByLine(Number(lineB.id)).ok && findLine(Number(lineB.id)).status === '已发放')

  // 全部归还后清单完结。
  returnTool(Number(t1.id))
  returnTool(Number(t1.id))
  const sheetRow = findChecklist(sheet.id)
  check('全部行归还后清单自动完结', sheetRow.status === '已完结', sheetRow.status)
  check('对单：已还 2、待领 0', Number(sheetRow.已还件数) === 2 && Number(sheetRow.待领件数) === 0)
  check('回执只在发放期生成、归还后不残留', receipt !== '' && findTool('T1-01').领用回执 === '')
  assertInvariants('清单完结')
}

// ---------- 场景 C：原经办更换工具 ----------
function scenarioC(): void {
  console.log('场景 C：原经办返回后对未领行更换工具')
  reset()
  const sheet = newChecklist()
  submitBatch(sheet.id, [
    { team: '甲队', toolName: 'T1' },
    { team: '乙队', toolName: 'T1' },
  ], '调度员')
  approveBatch(sheet.id)
  const lineA = findLineBy('甲队', 'T1', sheet.code)
  const lineB = findLineBy('乙队', 'T1', sheet.code)

  const replaced = replaceTool(Number(lineB.id), 'T3', '原经办')
  check('缺件行可更换为在库 T3', replaced.ok && findLine(Number(lineB.id)).工具名称 === 'T3', replaced.message)
  check('T3-01 预留给乙队', findTool('T3-01').status === '已预留' && findTool('T3-01').当前占用队伍 === '乙队')
  check('更换后转为已核准等待发放', findLine(Number(lineB.id)).status === '已核准')
  check('更换后的结果联可兑现', issueByLine(Number(lineB.id)).ok && findLine(Number(lineB.id)).status === '已发放')
  check('已领行不能直接更换工具', !replaceTool(Number(lineB.id), 'T1', '原经办').ok)

  // 已核准未发行更换到不存在的工具：失败且原预留保持不变。
  const swap = replaceTool(Number(lineA.id), 'T9', '原经办')
  check('无在库工具时更换被拒绝', !swap.ok, swap.message)
  check('失败不破坏原预留：T1-01 仍锁甲队', findTool('T1-01').status === '已预留' && findTool('T1-01').当前占用队伍 === '甲队')
  check('失败后原行仍已核准', findLine(Number(lineA.id)).status === '已核准')
  assertInvariants('更换工具后')
}

// ---------- 场景 D：工具页入口、撤回保护、提交核领 ----------
function scenarioD(): void {
  console.log('场景 D：工具页凭证发放、撤回与占用保护、提交核领')
  reset()
  const sheet = newChecklist()
  submitBatch(sheet.id, [{ team: '甲队', toolName: 'T1' }], '调度员')
  approveBatch(sheet.id)
  const lineA = findLineBy('甲队', 'T1', sheet.code)
  const t1 = findTool('T1-01')

  const issue = runAction('tool', Number(t1.id), '凭证发放')
  check('工具页凭证发放成功', issue.ok && findTool('T1-01').status === '已领用', issue.message)
  check('实领结果同步到结果联与清单', findLine(Number(lineA.id)).status === '已发放' && Number(findChecklist(sheet.id).实发件数) === 1)
  check('领用中的实物不能撤回', !runAction('tool', Number(t1.id), '撤回记录').ok)
  check('已发放结果联行不能撤回', !runAction('requisition', Number(lineA.id), '撤回记录').ok)
  check('已核领清单不能撤回', !runAction('checklist', sheet.id, '撤回记录').ok)

  // 工具页发放幂等：再次点凭证发放不产生第二件占用。
  const again = issueTool(Number(t1.id))
  check('工具页重复发放幂等', again.ok && listRows('tool').filter((x) => x.领用回执 === t1.领用回执).length === 1, again.message)

  // 未核领清单的提交与撤回。
  reset()
  const sheet2 = newChecklist()
  check('草稿清单可提交核领', runAction('checklist', sheet2.id, '提交核领').ok && findChecklist(sheet2.id).status === '待核领')
  submitBatch(sheet2.id, [{ team: '丙队', toolName: 'T1' }], '调度员')
  const okWithdraw = runAction('checklist', sheet2.id, '撤回记录')
  check('待核领清单可撤回并作废请领行', okWithdraw.ok && findChecklist(sheet2.id).status === '已撤回', okWithdraw.message)
  check('待核领结果联行同步作废', listRows('requisition').every((r) => r.清单编号 !== sheet2.code || r.status === '已撤回'))
  check('已撤回清单不能再提交批量核领', !submitBatch(sheet2.id, [{ team: '戊队', toolName: 'T1' }], '调度员').ok)

  // 撤回已预留结果联行会释放实物。
  const sheet3 = newChecklist()
  submitBatch(sheet3.id, [{ team: '丁队', toolName: 'T3' }], '调度员')
  approveBatch(sheet3.id)
  const line = findLineBy('丁队', 'T3', sheet3.code)
  check('撤回未领结果联行成功', runAction('requisition', Number(line.id), '撤回记录').ok)
  check('预留实物随撤回释放回库', findTool('T3-01').status === '在库' && findTool('T3-01').占用结果联 === '')
  assertInvariants('撤回后')
}

for (const scenario of [scenarioA, scenarioB, scenarioC, scenarioD]) {
  scenario()
}

console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exit(1)
