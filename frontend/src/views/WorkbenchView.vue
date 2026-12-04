<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <!-- 出发清单：多支队伍一次提交的批量核领录入 -->
    <div v-if="meta.key === 'checklist'" class="workflow-panel" data-testid="batch-panel">
      <h3>多队批量核领</h3>
      <p class="panel-hint">同一出发清单可一次登记多支队伍的请领，提交后到表格里执行「批量核领」生成领用结果联。</p>
      <label class="create-field">
        <span>出发清单</span>
        <select v-model="batchChecklistId" data-testid="batch-checklist">
          <option v-for="row in rows" :key="String(row.id)" :value="String(row.id)">
            {{ row.清单编号 }}｜{{ row.任务区域 }}
          </option>
        </select>
      </label>
      <div v-for="(item, index) in batchRows" :key="index" class="batch-row" data-testid="batch-row">
        <input v-model="item.team" :data-testid="`batch-team-${index}`" placeholder="请领队伍，如 甲队" />
        <input v-model="item.tool" :data-testid="`batch-tool-${index}`" placeholder="装备项目（工具名称），如 T1" />
        <button class="btn ghost" type="button" data-testid="remove-batch-row" @click="removeBatchRow(index)">删除</button>
      </div>
      <div class="page-actions">
        <button class="btn" type="button" data-testid="add-batch-row" @click="addBatchRow">加一行请领</button>
        <input v-model="batchOperator" data-testid="batch-operator" placeholder="经办" />
        <button class="btn primary" type="button" data-testid="submit-batch" @click="doSubmitBatch">提交批量核领</button>
      </div>
    </div>

    <!-- 领用结果联：待发放与缺件补救 -->
    <div v-if="meta.key === 'requisition'" class="workflow-panel" data-testid="requisition-panel">
      <h3>待发放（已核准、已锁定实物）</h3>
      <p class="panel-hint">工具页凭这些结果联发出实物；同一张成功凭据重复领取不会再占用一件实物。</p>
      <table v-if="awaitingLines.length" class="data-table inner-table">
        <thead><tr><th>结果联</th><th>队伍</th><th>工具</th><th>实物</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="line in awaitingLines" :key="String(line.id)">
            <td>{{ line.结果联编号 }}#{{ line.id }}</td>
            <td>{{ line.请领队伍 }}</td>
            <td>{{ line.工具名称 }}</td>
            <td>{{ line.实物编号 }}</td>
            <td>
              <button class="link" type="button" :data-testid="`issue-line-${line.id}`" @click="doIssueByLine(Number(line.id))">
                凭证发放
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="empty-state">暂无待发放行</p>

      <h3>缺件补救</h3>
      <p class="panel-hint">缺件行单独保留、不阻塞其它已核准行；原经办返回后可更换工具，或等实物回库后重新核领。</p>
      <div class="page-actions replace-form">
        <select v-model="replaceLineId" data-testid="replace-line">
          <option value="">选择未领的结果联行</option>
          <option v-for="line in replaceableLines" :key="String(line.id)" :value="String(line.id)">
            #{{ line.id }}｜{{ line.请领队伍 }}｜{{ line.工具名称 }}｜{{ line.status }}
          </option>
        </select>
        <input v-model="replaceName" data-testid="replace-tool-name" placeholder="更换为工具名称，如 T3" />
        <input v-model="replaceOperator" data-testid="replace-operator" placeholder="经办" />
        <button class="btn primary" type="button" data-testid="submit-replace" @click="doReplace">更换工具</button>
      </div>
    </div>

    <!-- 工具管理：凭结果联发放、归还、归还并核领 -->
    <div v-if="meta.key === 'tool'" class="workflow-panel" data-testid="tool-panel">
      <h3>待发放实物（已预留）</h3>
      <table v-if="reservedTools.length" class="data-table inner-table">
        <thead><tr><th>实物</th><th>工具</th><th>预留队伍</th><th>结果联行</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="tool in reservedTools" :key="String(tool.id)">
            <td>{{ tool.实物编号 }}</td>
            <td>{{ tool.工具名称 }}</td>
            <td>{{ tool.当前占用队伍 }}</td>
            <td>#{{ tool.占用结果联 }}</td>
            <td>
              <button class="link" type="button" :data-testid="`panel-issue-${tool.id}`" @click="doIssueTool(Number(tool.id))">
                凭证发放
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="empty-state">暂无已预留待发放的实物</p>

      <h3>归还并核领（同时操作）</h3>
      <p class="panel-hint">只能在原组实物归还（归还途中 → 回库）之后交到新组；已领用未确认归还的实物不能在此直接转交。</p>
      <div class="page-actions replace-form">
        <select v-model="reissueToolId" data-testid="reissue-tool">
          <option value="">选择归还途中的实物</option>
          <option v-for="tool in returningTools" :key="String(tool.id)" :value="String(tool.id)">
            {{ tool.实物编号 }}｜{{ tool.工具名称 }}｜原队伍 {{ tool.当前占用队伍 }}
          </option>
        </select>
        <select v-model="reissueLineId" data-testid="reissue-line">
          <option value="">选择新组的未领结果联行</option>
          <option v-for="line in reissueableLines" :key="String(line.id)" :value="String(line.id)">
            #{{ line.id }}｜{{ line.请领队伍 }}｜{{ line.工具名称 }}｜{{ line.status }}
          </option>
        </select>
        <button class="btn primary" type="button" data-testid="submit-return-reissue" @click="doReturnReissue">
          归还并核领
        </button>
      </div>
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in tableActions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text" data-testid="workflow-error">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
  submitBatch,
  issueByLine,
  issueTool,
  returnAndReissue,
  replaceTool,
  awaitingIssueLines,
} from '@/api/local-service'
import type { ActionResult, EntryRow } from '@/data/types'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

// 「更换工具 / 归还并核领」需要在面板里补参数，表格行里不直接放按钮。
const PANEL_ONLY_ACTIONS = new Set(['更换工具', '归还并核领'])
const tableActions = meta.actions.filter((action) => !PANEL_ONLY_ACTIONS.has(action))

// 工作流三模块各自的完成态，用于统计卡片。
const DONE_STATUSES: Record<string, string[]> = {
  checklist: ['已核领', '已完结'],
  tool: ['已领用'],
  requisition: ['已发放', '已归还'],
}

const stats = computed(() => {
  if (meta.key === 'tool') {
    return [
      { label: meta.metrics[0], value: total.value },
      { label: meta.metrics[1], value: rows.value.filter((row) => row.status === '在库').length },
      { label: meta.metrics[2], value: rows.value.filter((row) => row.status === '已领用').length },
    ]
  }
  if (meta.key === 'checklist') {
    return [
      { label: meta.metrics[0], value: total.value },
      { label: meta.metrics[1], value: rows.value.filter((row) => row.status === '待核领').length },
      {
        label: meta.metrics[2],
        value: rows.value.filter((row) => DONE_STATUSES.checklist.includes(String(row.status))).length,
      },
    ]
  }
  if (meta.key === 'requisition') {
    return [
      { label: meta.metrics[0], value: total.value },
      { label: meta.metrics[1], value: rows.value.filter((row) => row.status === '已核准').length },
      { label: meta.metrics[2], value: rows.value.filter((row) => row.status === '缺件').length },
    ]
  }
  return [
    { label: meta.metrics[0], value: total.value },
    { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
    {
      label: meta.metrics[2],
      value: rows.value.filter((row) => String(row.status) === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
    },
  ]
})
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

// ---- 批量核领录入 ----
const batchRows = ref<{ team: string; tool: string }[]>([{ team: '', tool: '' }, { team: '', tool: '' }])
const batchChecklistId = ref('')
const batchOperator = ref('')
function addBatchRow() {
  batchRows.value.push({ team: '', tool: '' })
}
function removeBatchRow(index: number) {
  batchRows.value.splice(index, 1)
}

// ---- 结果联面板数据 ----
const awaitingLines = ref<EntryRow[]>([])
const replaceLineId = ref('')
const replaceName = ref('')
const replaceOperator = ref('')
const replaceableLines = computed(() =>
  rows.value.filter((row) => row.status === '缺件' || (row.status === '已核准' && String(row.实物编号 ?? '') === '')),
)

// ---- 工具面板数据 ----
const reservedTools = ref<EntryRow[]>([])
const returningTools = ref<EntryRow[]>([])
const reissueableLines = ref<EntryRow[]>([])
const reissueToolId = ref('')
const reissueLineId = ref('')

function refreshPanels() {
  if (meta.key === 'requisition') {
    awaitingLines.value = awaitingIssueLines()
  }
  if (meta.key === 'tool') {
    const toolRows = listEntries('tool').items
    reservedTools.value = toolRows.filter((row) => row.status === '已预留')
    returningTools.value = toolRows.filter((row) => row.status === '归还途中')
    reissueableLines.value = listEntries('requisition').items.filter(
      (row) => row.status === '缺件' || (row.status === '已核准' && String(row.实物编号 ?? '') === ''),
    )
  }
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

function handle(result: ActionResult) {
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  errorMessage.value = ''
  void reload()
}

async function doSubmitBatch() {
  if (!batchChecklistId.value) {
    errorMessage.value = '请选择出发清单'
    return
  }
  const result = submitBatch(
    Number(batchChecklistId.value),
    batchRows.value.map((item) => ({ team: item.team, toolName: item.tool })),
    batchOperator.value,
  )
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  batchRows.value = [{ team: '', tool: '' }, { team: '', tool: '' }]
  handle(result)
}

async function doIssueByLine(id: number) {
  handle(issueByLine(id))
}

async function doIssueTool(id: number) {
  handle(issueTool(id))
}

async function doReplace() {
  if (!replaceLineId.value) {
    errorMessage.value = '请选择要更换工具的结果联行'
    return
  }
  handle(replaceTool(Number(replaceLineId.value), replaceName.value, replaceOperator.value))
  replaceName.value = ''
}

async function doReturnReissue() {
  if (!reissueToolId.value || !reissueLineId.value) {
    errorMessage.value = '请同时选择归还途中的实物和新组的未领结果联行'
    return
  }
  handle(returnAndReissue(Number(reissueToolId.value), Number(reissueLineId.value)))
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    if (!batchChecklistId.value && rows.value.length) {
      batchChecklistId.value = String(rows.value[0].id)
    }
    refreshPanels()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>

<style scoped>
.workflow-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 16px;
  margin: 0 0 16px;
}
.workflow-panel h3 {
  margin: 0 0 8px;
  font-size: 15px;
}
.panel-hint {
  color: var(--muted);
  font-size: 12px;
  margin: 0 0 12px;
}
.batch-row {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}
.batch-row input,
.replace-form input,
.replace-form select {
  padding: 8px;
  border: 1px solid #9eafa4;
  border-radius: 6px;
  font: inherit;
}
.replace-form {
  align-items: flex-end;
}
.inner-table {
  margin-bottom: 16px;
}
</style>
