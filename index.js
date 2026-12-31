/**
 * 需求澄清确认官 — Host half.
 *
 * Responsibilities:
 *  - POST /requirement-confirm/api/optimize : rewrite the user's draft prompt
 *    through ctx.llm and return structured clarification questions.
 *  - POST /requirement-confirm/api/models   : list providers/models for the
 *    manual model override selector.
 *  - Agent tools clarity_ask / clarity_confirm_understanding built on the
 *    host's userQuestions service (renders the native question card).
 *
 * The host half never touches the DOM, other plugins, tools or skills.
 */
export const name = 'requirement-confirm'
export const inject = ['llm', 'tools', 'userQuestions']

const ROUTE_PREFIX = '/requirement-confirm/api'
const MAX_BODY_BYTES = 512 * 1024
const MAX_TEXT_CHARS = 60_000
const OPTIMIZE_TIMEOUT_MS = 110_000

const OPTIMIZER_SYSTEM = [
  '你是「需求澄清确认官」的提示词优化器。用户会给你一段原始输入，你要把它整理成一版清晰、可执行、面向另一个执行模型的中文需求描述，同时判断是否有必须由用户澄清的问题。',
  '',
  '写作要求：',
  '1. 严格保留用户原意、目标、约束、语气与范围；不得擅自扩大、缩小或改变需求，不得虚构用户没说过的文件、API、数据、事实。',
  '2. 补全表达结构，但不补造事实。可以指出用户没写出来的验收标准，但只能作为原文可合理推出的内容，或写进「待确认的假设」。',
  '3. 不执行任务本身，不写实现代码，不调用工具。',
  '4. 只输出给执行模型看的优化稿；优化稿中不要包含解释你是怎么改的，也不要包含本说明。',
  '',
  '优化稿建议结构（按需取舍，保持简洁）：',
  '## 目标',
  '## 背景与已知信息',
  '## 必须做到',
  '## 不要做 / 边界',
  '## 验收标准',
  '## 待确认的假设（如有）',
  '',
  '澄清问题的要求：',
  '- 只提出真正影响正确性、且原文无法合理推断的问题；最多 {MAX_Q} 个；没有就输出空数组 []。',
  '- 问题要具体、可回答；每题给 2–4 个选项；第一个选项必须是推荐项，标签末尾加「（推荐）」，description 用一句话说明理由或影响。',
  '- id 用 q1、q2…；header 是 2–6 字的小标题。',
  '',
  '输出格式必须严格如下，两个标签都需要出现，标签外不要输出任何其他内容：',
  '<optimized>',
  '这里写优化后的完整提示词',
  '</optimized>',
  '<questions>',
  '[{"id":"q1","header":"小标题","question":"需要用户澄清的问题？","options":[{"label":"推荐做法（推荐）","description":"为什么推荐"},{"label":"另一个选项","description":"它的影响"}]}]',
  '</questions>',
].join('\n')

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function writeJson(res, status, body) {
  if (res.headersSent) return
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(data)
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('请求内容过大'), { status: 413 })
    chunks.push(bytes)
  }
  if (size === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(new Error('请求格式无效：需要有效的 JSON 对象'), { status: 400 })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('请求格式无效：需要 JSON 对象'), { status: 400 })
  }
  return parsed
}

/** Copy of the community-tested route admission check (dsh-agent-compare). */
async function routeRejection(request, connection, peer) {
  try {
    // Registering the route with auth:'required' means webServer already
    // admitted the request and handed us the live Peer.  Only the Peer's
    // liveness is left to check here; the raw IncomingMessage is not a
    // ConnectionTrustRequest, so we must not feed it to connection.admit().
    if (peer !== undefined) {
      const signal = peer?.signal
      if (typeof signal?.aborted !== 'boolean') return 503
      return signal.aborted ? 401 : undefined
    }
    return 401
  } catch {
    return 503
  }
}

// ---------------------------------------------------------------------------
// Model selection + LLM call
// ---------------------------------------------------------------------------

async function sessionSelection(ctx, sessionId) {
  if (typeof sessionId === 'string' && sessionId.length > 0) {
    const controller = ctx.get('sessionController')
    if (controller && typeof controller.resolveAgent === 'function') {
      try {
        const resolved = await controller.resolveAgent(sessionId)
        if (resolved && !('error' in resolved) && resolved.agent?.model?.current) {
          const sel = resolved.agent.model.current()
          if (sel && typeof sel.provider === 'string' && typeof sel.model === 'string') {
            return { provider: sel.provider, model: sel.model }
          }
        }
      } catch {
        /* fall through to the profile default */
      }
    }
  }
  const def = ctx.get('agentDefaultModel')?.currentSelection?.()
  if (def && typeof def.provider === 'string' && typeof def.model === 'string') {
    return { provider: def.provider, model: def.model }
  }
  return null
}

function stripFences(value) {
  return value.trim().replace(/^```[a-zA-Z]*\s*\n/, '').replace(/\n?```\s*$/, '').trim()
}

function parseOptimizerOutput(raw, maxQuestions) {
  const text = String(raw || '').trim()
  if (text.length === 0) throw new Error('模型没有返回内容')
  let optimized = ''
  let questionsRaw = ''
  const optMatch = text.match(/<optimized>([\s\S]*?)<\/optimized>/)
  const qMatch = text.match(/<questions>([\s\S]*?)<\/questions>/)
  if (optMatch) {
    optimized = optMatch[1].trim()
    questionsRaw = qMatch ? qMatch[1].trim() : ''
  } else {
    optimized = qMatch ? text.replace(/<questions>[\s\S]*?<\/questions>/, '').trim() : text
    questionsRaw = qMatch ? qMatch[1].trim() : ''
  }
  if (!optimized) throw new Error('模型没有返回有效的优化稿')

  let questions = []
  if (questionsRaw) {
    try {
      const parsed = JSON.parse(stripFences(questionsRaw))
      if (Array.isArray(parsed)) questions = parsed
    } catch {
      questions = []
    }
  }
  const seen = new Set()
  const normalized = []
  for (let i = 0; i < questions.length && normalized.length < maxQuestions; i++) {
    const q = questions[i]
    if (!q || typeof q !== 'object') continue
    const question = typeof q.question === 'string' ? q.question.trim() : ''
    if (!question) continue
    let id = typeof q.id === 'string' && q.id.trim() ? q.id.trim() : `q${normalized.length + 1}`
    if (seen.has(id)) id = `q${normalized.length + 1}`
    seen.add(id)
    const header = typeof q.header === 'string' && q.header.trim() ? q.header.trim() : '需要澄清'
    const options = []
    if (Array.isArray(q.options)) {
      for (const opt of q.options) {
        if (options.length >= 4) break
        if (!opt) continue
        const label = typeof opt === 'string' ? opt.trim()
          : typeof opt.label === 'string' ? opt.label.trim() : ''
        if (!label) continue
        const description = opt && typeof opt.description === 'string' ? opt.description.trim() : ''
        options.push(description ? { label, description } : { label })
      }
    }
    normalized.push({
      id,
      header,
      question,
      options,
      recommendedIndex: 0,
    })
  }
  return { optimized, questions: normalized }
}

function buildOptimizeUserText(input) {
  const parts = ['下面是用户的原始输入（可能包含 / 命令或 @ 引用，请原样保留在优化稿中）：', '', '<<<原始输入', input.text, '原始输入>>>']
  if (typeof input.clarifications === 'string' && input.clarifications.trim()) {
    parts.push('', '用户已经回答了上一轮提出的澄清问题，请把这些回答融合进优化稿，生成新版完整优化稿（不要保留上一版的旧内容，要整体输出）：', '<<<澄清回答', input.clarifications.trim(), '澄清回答>>>')
  }
  return parts.join('\n')
}

async function runOptimize(ctx, body, signal) {
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text) throw Object.assign(new Error('没有可优化的内容'), { status: 400 })
  if (text.length > MAX_TEXT_CHARS) throw Object.assign(new Error('内容过长，无法优化'), { status: 413 })

  let selection = null
  const manual = body.model
  if (manual && typeof manual === 'object' && typeof manual.provider === 'string' && typeof manual.model === 'string' && manual.provider && manual.model) {
    selection = { provider: manual.provider, model: manual.model }
  } else {
    selection = await sessionSelection(ctx, body.sessionId)
  }
  if (!selection) {
    throw Object.assign(new Error('无法确定当前会话使用的模型，请手动选择模型后再试'), { status: 409 })
  }

  const maxQ = 5
  const system = OPTIMIZER_SYSTEM.replace('{MAX_Q}', String(maxQ))
  const maxTokens = 3200
  let raw = ''
  let failure = null
  for await (const chunk of ctx.llm.stream({
    provider: selection.provider,
    model: selection.model,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: buildOptimizeUserText(body) }] }],
    maxTokens,
    signal,
  })) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text
    if (chunk.type === 'finish' && chunk.reason && typeof chunk.reason === 'object') {
      const kind = chunk.reason.kind ?? chunk.reason.type ?? chunk.reason.reason
      if (kind === 'error' || kind === 'failure' || chunk.reason.error) {
        failure = chunk.reason.failure?.message || chunk.reason.message || chunk.reason.error?.message || '模型请求失败'
      }
    }
  }
  if (signal.aborted) throw Object.assign(new Error('请求已取消或超时'), { status: 499 })
  if (failure) throw new Error(String(failure))
  const parsed = parseOptimizerOutput(raw, maxQ)
  return {
    optimized: parsed.optimized,
    questions: parsed.questions,
    model: selection,
  }
}

async function listModels(ctx) {
  const providers = []
  let raw = []
  try {
    raw = typeof ctx.llm.listProviders === 'function' ? ctx.llm.listProviders() : []
  } catch {
    raw = []
  }
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (!entry) continue
    const id = typeof entry === 'string' ? entry : entry.id
    if (typeof id !== 'string' || !id) continue
    const display = typeof entry === 'object' && typeof entry.name === 'string' ? entry.name : id
    let models = []
    try {
      if (typeof ctx.llm.listModels === 'function') {
        const list = await ctx.llm.listModels(id)
        models = (Array.isArray(list) ? list : [])
          .filter((m) => m && typeof m.id === 'string' && m.id)
          .map((m) => ({ id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id }))
      }
    } catch {
      models = []
    }
    if (models.length > 0) providers.push({ id, name: display, models })
  }
  return { providers }
}

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

export function apply(ctx) {
  // ---- HTTP routes -------------------------------------------------------
  ctx.inject(['webServer', 'connection'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      auth: 'required',
      handler: async (req, res, peer) => {
        const rejection = await routeRejection(req, web.connection, peer)
        if (rejection === 503) {
          writeJson(res, 503, { ok: false, error: '插件路由暂不可用，请稍后再试' })
          return
        }
        if (rejection !== undefined) {
          writeJson(res, rejection, { ok: false, error: '未授权的请求' })
          return
        }
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
        const action = pathname.startsWith(`${ROUTE_PREFIX}/`) ? pathname.slice(ROUTE_PREFIX.length + 1) : ''
        if (!action || action.includes('/')) {
          writeJson(res, 404, { ok: false, error: 'unknown api' })
          return
        }
        const controller = new AbortController()
        let timedOut = false
        const timer = setTimeout(() => { timedOut = true; controller.abort() }, OPTIMIZE_TIMEOUT_MS)
        res.once('close', () => { if (!res.writableEnded) controller.abort() })
        try {
          const body = await readJsonBody(req)
          let value
          if (action === 'optimize') value = await runOptimize(ctx, body, controller.signal)
          else if (action === 'models') value = await listModels(ctx)
          else {
            writeJson(res, 404, { ok: false, error: 'unknown api' })
            return
          }
          writeJson(res, 200, { ok: true, value })
        } catch (error) {
          const status = timedOut ? 504 : (error && Number.isInteger(error.status) ? error.status : 500)
          const message = timedOut ? '优化超时，请重试' : (error instanceof Error ? error.message : String(error))
          writeJson(res, status, { ok: false, error: message })
        } finally {
          clearTimeout(timer)
        }
      },
    }), 'requirement-confirm: /requirement-confirm/api routes')
  })

  // ---- Agent tools -------------------------------------------------------
  const registerTool = (definition) => {
    const install = () => {
      try {
        return ctx.tools.register(definition)
      } catch (error) {
        console.warn(`[requirement-confirm] register tool ${definition.name} failed:`, error)
        return undefined
      }
    }
    if (typeof ctx.effect === 'function') ctx.effect(install, `requirement-confirm: tool ${definition.name}`)
    else install()
  }

  registerTool({
    name: 'clarity_ask',
    host: 'independent',
    description: [
      '向用户提出一个需要澄清的关键问题，并暂停等待用户回答。用于需求有歧义或缺少关键信息时。',
      '规则：每次只调用一次、只问一个最关键的问题；必须提供 2–4 个选项，第一个选项是推荐项，标签末尾加「（推荐）」，并在 description 中用一句话说明理由或影响。',
      '用户可以直接选择一个选项，也可以用自定义文本回答；等待工具返回用户回答后再继续，不要自己猜测答案。',
      '不要重复询问用户已经回答过或已经确认过的内容。',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['question', 'options'],
      properties: {
        id: { type: 'string', description: '本题的稳定 id，例如 q1；同一轮内不要重复。' },
        header: { type: 'string', description: '2–6 字的小标题，例如「澄清」或「范围」。' },
        question: { type: 'string', description: '一个具体的、可回答的问题。' },
        options: {
          type: 'array',
          description: '2–4 个选项；第一个是推荐项，标签末尾加「（推荐）」。',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['label'],
            properties: {
              label: { type: 'string', description: '简短的用户可见选项标签。' },
              description: { type: 'string', description: '一句话说明这个选项的理由或影响。' },
            },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['questionId', 'selected', 'custom'],
        properties: {
          questionId: { type: 'string' },
          selected: { type: 'array', items: { type: 'string' } },
          custom: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const a = args && typeof args === 'object' ? args : {}
      const question = typeof a.question === 'string' ? a.question.trim() : ''
      if (!question) throw new Error('question 不能为空')
      const rawOptions = Array.isArray(a.options) ? a.options : []
      const options = []
      for (const o of rawOptions) {
        if (options.length >= 4) break
        if (!o) continue
        const label = typeof o === 'string' ? o.trim() : typeof o.label === 'string' ? o.label.trim() : ''
        if (!label) continue
        const description = o && typeof o.description === 'string' ? o.description.trim() : ''
        options.push(description ? { label, description } : { label })
      }
      if (options.length < 2) throw new Error('clarity_ask 需要 2–4 个带建议的选项；请给出第一个推荐项和至少一个备选项')
      const id = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : `clarify-${Date.now().toString(36)}`
      const header = typeof a.header === 'string' && a.header.trim() ? a.header.trim() : '需求澄清'
      const result = await ctx.userQuestions.ask({
        questions: [{ id, question, header, options, multiSelect: false }],
        ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
        signal: exec.signal,
      })
      const answer = result.answers && result.answers[0] ? result.answers[0] : { selected: [] }
      return {
        questionId: id,
        selected: Array.isArray(answer.selected) ? [...answer.selected] : [],
        custom: typeof answer.custom === 'string' ? answer.custom : '',
      }
    },
  })

  registerTool({
    name: 'clarity_confirm_understanding',
    host: 'independent',
    description: [
      '在开始执行任何需求之前调用：向用户展示你对需求的理解并请求确认，工具会暂停并等待用户选择。',
      '调用前应先在回复正文里用简洁的中文写出你的理解要点。',
      '仅当工具返回的用户回答包含「确认开始实施」时，才可以开始修改文件、运行命令或正式实施。',
      '如果用户选择「我要修改」或给出修改意见，先根据意见更新理解，再重新调用本工具请求确认；如仍有关键歧义，先用 clarity_ask 逐项提问。',
      '在用户确认前，禁止以任何方式开始实施。',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['goal', 'scope', 'steps'],
      properties: {
        goal: { type: 'string', description: '一句话说明你要完成的目标。' },
        scope: { type: 'string', description: '本次要做的范围。' },
        steps: { type: 'array', items: { type: 'string' }, description: '你计划执行的步骤。' },
        non_goals: { type: 'array', items: { type: 'string' }, description: '明确不做的事 / 边界。' },
        assumptions: { type: 'array', items: { type: 'string' }, description: '你做出的关键假设。' },
        note: { type: 'string', description: '希望我特别确认的一点（可选）。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['confirmed', 'selected', 'custom'],
        properties: {
          confirmed: { type: 'boolean' },
          selected: { type: 'array', items: { type: 'string' } },
          custom: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const a = args && typeof args === 'object' ? args : {}
      const str = (v) => (typeof v === 'string' ? v.trim() : '')
      const list = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean) : [])
      const goal = str(a.goal)
      const scope = str(a.scope)
      const steps = list(a.steps)
      if (!goal && !scope && steps.length === 0) throw new Error('请至少提供 goal、scope 或 steps')
      const lines = ['我理解的这个需求是：']
      if (goal) { lines.push('', `**目标**：${goal}`) }
      if (scope) { lines.push('', `**范围**：${scope}`) }
      if (steps.length > 0) { lines.push('', '**计划步骤**：'); steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`)) }
      const nonGoals = list(a.non_goals)
      if (nonGoals.length > 0) { lines.push('', '**不做的事 / 边界**：'); nonGoals.forEach((s) => lines.push(`- ${s}`)) }
      const assumptions = list(a.assumptions)
      if (assumptions.length > 0) { lines.push('', '**关键假设**：'); assumptions.forEach((s) => lines.push(`- ${s}`)) }
      const note = str(a.note)
      if (note) { lines.push('', `**想请你特别确认**：${note}`) }
      const answer = await ctx.userQuestions.ask({
        questions: [{
          id: 'requirement-confirm-understanding',
          header: '理解确认',
          question: lines.join('\n'),
          options: [
            { label: '确认开始实施', description: '认可以上理解，可以按此计划开始执行。' },
            { label: '我要修改', description: '理解有偏差或需要调整，请在自定义输入里写明要改什么。' },
          ],
          multiSelect: false,
        }],
        ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
        signal: exec.signal,
      })
      const res = answer.answers && answer.answers[0] ? answer.answers[0] : { selected: [] }
      const selected = Array.isArray(res.selected) ? res.selected.map(String) : []
      const custom = typeof res.custom === 'string' ? res.custom : ''
      const confirmed = selected.includes('确认开始实施') && !selected.includes('我要修改') && custom.trim() === ''
      return { confirmed, selected, custom }
    },
  })
}
