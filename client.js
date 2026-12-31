/**
 * 需求澄清确认官 — Client half (browser, no build step).
 * Registers a composer control (conversation.input.right) and a light
 * sidebar entry. Talks to the Host half through the same-origin route
 * /requirement-confirm/api/*.
 */
window.__ModuleLoader__.load({
  id: 'dsh-requirement-confirm',
  factory(require) {
    const React = require('react')
    const hooks = React.useState ? React : (React.default || React)
    const { useState, useEffect, useRef, useSyncExternalStore } = hooks
    const h = React.createElement
    let ReactDOM = null
    try { ReactDOM = require('react-dom') } catch { /* portal unavailable; render inline */ }

    const FOOTER_MARKER = '【需求澄清确认官 · 执行协议】'
    const PROTOCOL_FOOTER = [
      '---',
      FOOTER_MARKER,
      '你是「需求澄清确认官」流程中的执行模型。请严格遵守：',
      '1. 在开始执行前，必须先用中文写出「我理解的：目标 / 范围 / 步骤 / 不做的事 / 假设」，然后调用 clarity_confirm_understanding 工具请求我确认。',
      '2. 在我选择「确认开始实施」之前，禁止修改任何文件、运行命令或开始实施（只读了解如确有必要可以做）。',
      '3. 若需求有歧义或缺少关键信息，请逐项提问：每次工具调用只调用一次 clarify_ask、只问一个最关键的问题，并给出 2–4 个选项（第一个为推荐项并说明理由），等我回答后再继续。不要一次性抛出多个问题。',
      '4. 我选择「我要修改」时，根据我的修改意见更新理解，并再次调用 clarity_confirm_understanding，直到我确认。',
      '5. 我确认后才开始正式实施；实施中如遇需要我决定的分叉，同样用 clarify_ask 逐项提问。',
      '【协议结束】',
    ].join('\n')

    const MODEL_STORAGE_KEY = 'dsh.requirement-confirm.model'

    // ---- shared per-session enabled flag (used by sidebar + composer) ------
    const ENABLED_STORAGE_KEY = 'dsh.requirement-confirm.disabled-sessions'
    const enabledBySession = new Map()
    const listeners = new Set()
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem(ENABLED_STORAGE_KEY)
        const saved = raw ? JSON.parse(raw) : null
        if (saved && typeof saved === 'object') {
          Object.keys(saved).forEach((key) => { if (saved[key] === false) enabledBySession.set(key, false) })
        }
      }
    } catch { /* ignore unreadable storage */ }
    function persistEnabled() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return
        const disabled = {}
        enabledBySession.forEach((value, key) => { if (value === false) disabled[key] = false })
        window.localStorage.setItem(ENABLED_STORAGE_KEY, JSON.stringify(disabled))
      } catch { /* ignore */ }
    }
    function isEnabled(sessionId) {
      return enabledBySession.get(sessionId) !== false
    }
    function setEnabled(sessionId, value) {
      if (!sessionId) return
      enabledBySession.set(sessionId, !!value)
      persistEnabled()
      listeners.forEach((fn) => { try { fn() } catch { /* ignore */ } })
    }
    function subscribe(fn) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    }
    function currentSessionId(list) {
      if (!list || typeof list !== 'object') return ''
      if (typeof list.current === 'string') return list.current
      const byId = list.byId
      if (!byId || typeof byId !== 'object') return ''
      const ids = Object.keys(byId)
      for (let i = 0; i < ids.length; i++) {
        const row = byId[ids[i]]
        if (row && row.retainedBy && (row.retainedBy.mainView ?? 0) > 0) return ids[i]
      }
      return ''
    }

    function apiUrl(path) {
      const base = (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI)
        ? document.baseURI
        : (typeof location !== 'undefined' ? location.href : 'http://localhost/')
      return new URL(`requirement-confirm/api/${path}`, base).href
    }

    async function api(path, payload, signal) {
      let response
      try {
        response = await fetch(apiUrl(path), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload || {}),
          signal,
        })
      } catch (error) {
        if (error && error.name === 'AbortError') throw error
        throw new Error('无法连接本机插件服务，请确认插件已启用')
      }
      let json = null
      try { json = await response.json() } catch { /* ignore */ }
      if (!response.ok || !json || json.ok !== true) {
        throw new Error((json && typeof json.error === 'string' && json.error) || `请求失败（HTTP ${response.status}）`)
      }
      return json.value
    }

    function parseModelValue(value) {
      if (!value) return null
      try {
        const arr = JSON.parse(value)
        if (Array.isArray(arr) && arr.length === 2 && typeof arr[0] === 'string' && typeof arr[1] === 'string') {
          return { provider: arr[0], model: arr[1] }
        }
      } catch { /* ignore */ }
      return null
    }

    function loadSavedModel() {
      try {
        const v = window.localStorage.getItem(MODEL_STORAGE_KEY)
        return typeof v === 'string' ? v : ''
      } catch { return '' }
    }
    function saveModel(v) {
      try {
        if (v) window.localStorage.setItem(MODEL_STORAGE_KEY, v)
        else window.localStorage.removeItem(MODEL_STORAGE_KEY)
      } catch { /* ignore */ }
    }

    // ---- small presentational helpers --------------------------------------
    const btnStyle = {
      display: 'inline-flex', alignItems: 'center', gap: '4px',
      height: '28px', padding: '0 10px', borderRadius: '8px',
      border: '1px solid rgba(127,127,127,.35)', background: 'transparent',
      color: 'inherit', cursor: 'pointer', fontSize: '12px', lineHeight: 1,
      whiteSpace: 'nowrap',
    }
    const panelStyle = {
      position: 'absolute', bottom: 'calc(100% + 10px)', right: 0,
      width: 'min(460px, calc(100vw - 24px))', maxHeight: 'min(60vh, 520px)', overflowY: 'auto',
      background: '#1f2125', color: '#eceff3', border: '1px solid rgba(255,255,255,.14)',
      borderRadius: '12px', boxShadow: '0 12px 40px rgba(0,0,0,.45)', padding: '12px 14px',
      zIndex: 2147483000, textAlign: 'left', fontSize: '13px', lineHeight: 1.55,
      fontFamily: 'inherit', boxSizing: 'border-box',
    }
    const actionBtn = {
      ...btnStyle, height: '30px', padding: '0 12px', fontSize: '12.5px',
      border: '1px solid rgba(255,255,255,.22)', color: '#eceff3',
    }
    const primaryBtn = {
      ...actionBtn, background: '#4f7fff', borderColor: '#4f7fff', color: '#fff', fontWeight: 600,
    }
    const optionBtn = {
      display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', margin: '6px 0 0 0',
      borderRadius: '8px', border: '1px solid rgba(255,255,255,.16)', background: 'rgba(255,255,255,.05)',
      color: '#eceff3', cursor: 'pointer', fontSize: '12.5px', lineHeight: 1.5, fontFamily: 'inherit',
    }
    const inputStyle = {
      boxSizing: 'border-box', width: '100%', minHeight: '60px', resize: 'vertical',
      background: 'rgba(0,0,0,.25)', color: '#eceff3', border: '1px solid rgba(255,255,255,.18)',
      borderRadius: '8px', padding: '7px 9px', fontSize: '12.5px', lineHeight: 1.5, fontFamily: 'inherit',
    }

    function Row({ children, gap = 8, align = 'center', style }) {
      return h('div', { style: { display: 'flex', alignItems: align, gap: gap + 'px', flexWrap: 'wrap', ...(style || {}) } }, children)
    }
    const iconBtnStyle = {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      width: '30px', height: '28px', padding: 0, borderRadius: '8px',
      border: '1px solid rgba(127,127,127,.35)', background: 'transparent',
      color: 'inherit', cursor: 'pointer', lineHeight: 1, flexShrink: 0,
    }
    function Svg(props) {
      return h('svg', {
        width: props.size || 16, height: props.size || 16, viewBox: '0 0 24 24',
        fill: 'none', stroke: 'currentColor', strokeWidth: props.strokeWidth || 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
        style: props.style,
      }, props.children)
    }
    function SparkleIcon() {
      return h(Svg, null,
        h('path', { d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z' }),
        h('path', { d: 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z' }),
      )
    }
    function SpinnerIcon() {
      return h(Svg, { strokeWidth: 2, style: { animation: 'rc-spin .9s linear infinite' } },
        h('path', { d: 'M12 3a9 9 0 1 0 9 9' }),
      )
    }
    function SlidersIcon() {
      return h(Svg, null,
        h('path', { d: 'M4 7h9M17 7h3M4 17h3M11 17h9' }),
        h('circle', { cx: 15, cy: 7, r: 2 }),
        h('circle', { cx: 9, cy: 17, r: 2 }),
      )
    }

    // ---- composer control --------------------------------------------------
    function ComposerControl(props) {
      const readInput = typeof props.useInput === 'function' ? props.useInput : (() => undefined)
      const rawDraft = readInput((s) => s?.draft)
      const draft = typeof rawDraft === 'string' ? rawDraft : ''
      const inputPhase = readInput((s) => s?.phase) || 'plain'
      const occurrences = readInput((s) => s?.occurrences)
      const hasOccurrences = Array.isArray(occurrences) && occurrences.length > 0
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const inputActions = props.inputActions || {}

      const enabled = useSyncExternalStore(subscribe, () => (sessionId ? isEnabled(sessionId) : true))

      const [phase, setPhase] = useState('idle') // idle | working | optimized | clarify
      const [questions, setQuestions] = useState([])
      const [answers, setAnswers] = useState([])
      const [qIndex, setQIndex] = useState(0)
      const [custom, setCustom] = useState('')
      const [original, setOriginal] = useState('')
      const [optimized, setOptimized] = useState('')
      const [notice, setNotice] = useState('')
      const [errorText, setErrorText] = useState('')
      const [showSettings, setShowSettings] = useState(false)
      const [override, setOverride] = useState(() => loadSavedModel())
      const [models, setModels] = useState([])
      const [modelsLoaded, setModelsLoaded] = useState(false)
      const [, setAnchorTick] = useState(0)
      const panelOpen = phase !== 'idle' || !!notice || !!errorText || showSettings

      const mountedRef = useRef(true)
      const busyRef = useRef(false)
      const originalRef = useRef('')
      const reqSeq = useRef(0)
      const abortRef = useRef(null)
      const latestRef = useRef({ draft, inputPhase, hasOccurrences })
      latestRef.current = { draft, inputPhase, hasOccurrences }
      const uiRef = useRef({ phase, optimized, original })
      uiRef.current = { phase, optimized, original }
      const anchorRef = useRef(null)

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          reqSeq.current += 1
          busyRef.current = false
          try { abortRef.current?.abort() } catch { /* ignore */ }
        }
      }, [sessionId])

      // reset visible flow whenever the session changes
      useEffect(() => {
        reqSeq.current += 1
        busyRef.current = false
        try { abortRef.current?.abort() } catch { /* ignore */ }
        originalRef.current = ''
        setPhase('idle'); setQuestions([]); setAnswers([]); setQIndex(0); setCustom('')
        setOriginal(''); setOptimized(''); setNotice(''); setErrorText(''); setShowSettings(false)
      }, [sessionId])

      // lazily load the catalog when the model selector opens
      useEffect(() => {
        if (!showSettings || modelsLoaded) return undefined
        let dead = false
        api('models', {}).then((value) => {
          if (dead) return
          setModels(Array.isArray(value?.providers) ? value.providers : [])
          setModelsLoaded(true)
        }).catch(() => { if (!dead) setModelsLoaded(true) })
        return () => { dead = true }
      }, [showSettings, modelsLoaded])

      // reposition the portaled panel when the window is resized
      useEffect(() => {
        if (!panelOpen || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onResize = () => setAnchorTick((n) => n + 1)
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [panelOpen])

      if (!enabled) {
        return h('span', { style: { display: 'inline-flex', alignItems: 'center', position: 'relative' } },
          h('button', {
            type: 'button', className: 'rc-icon-btn',
            style: { ...iconBtnStyle, opacity: 0.55, borderColor: 'transparent' },
            title: '本会话已停用「需求澄清确认官」，点击重新启用',
            'aria-label': '启用需求澄清确认官', 'data-rc': 'enable',
            onClick: () => setEnabled(sessionId || null, true),
          }, h(SparkleIcon)),
        )
      }

      async function callOptimize(source, clarifications) {
        if (busyRef.current) return
        if (!sessionId) { setErrorText('缺少会话标识，无法优化。'); return }
        busyRef.current = true
        setErrorText('')
        setPhase('working')
        setNotice(clarifications ? '正在结合你的澄清回答重新优化提示词…' : '正在优化提示词…')
        const ctl = new AbortController()
        abortRef.current = ctl
        const id = ++reqSeq.current
        const selectedModel = parseModelValue(override)
        try {
          const value = await api('optimize', {
            sessionId,
            text: source,
            model: selectedModel,
            clarifications: clarifications || '',
          }, ctl.signal)
          if (!mountedRef.current || id !== reqSeq.current) return
          busyRef.current = false
          const cur = latestRef.current
          if (cur.draft !== source) {
            setNotice('输入框内容已经变化，本次优化结果未替换，以免覆盖你的修改。')
            setPhase('optimized')
            return
          }
          if (cur.inputPhase !== 'plain') {
            setNotice('输入框当前正在提交或处于命令状态，暂不替换，请稍后重试。')
            setPhase('idle')
            return
          }
          if (typeof value.optimized !== 'string' || !value.optimized.trim()) {
            throw new Error('模型没有返回有效的优化稿')
          }
          if (!originalRef.current) originalRef.current = source
          setOriginal(originalRef.current)
          setOptimized(value.optimized)
          if (typeof inputActions.setDraft === 'function') inputActions.setDraft(value.optimized)
          const qs = Array.isArray(value.questions) ? value.questions : []
          setNotice(`已用 ${value.model?.model || '当前会话模型'} 优化完成。请检查优化稿后确认发送；你也可以继续手动编辑输入框。`)
          if (qs.length > 0) {
            setQuestions(qs); setAnswers([]); setQIndex(0); setCustom(''); setPhase('clarify')
          } else {
            setQuestions([]); setPhase('optimized')
          }
        } catch (error) {
          if (!mountedRef.current || id !== reqSeq.current) return
          busyRef.current = false
          if (error && error.name === 'AbortError') {
            setNotice('已取消优化。')
          } else {
            setErrorText('优化失败：' + (error && error.message ? error.message : String(error)))
            setNotice('')
          }
          setPhase(uiRef.current.optimized ? 'optimized' : 'idle')
        }
      }

      function clickOptimize() {
        if (busyRef.current) return
        const cur = latestRef.current
        if (cur.inputPhase !== 'plain') { setErrorText('当前输入正在提交，请稍候再试。'); return }
        if (cur.hasOccurrences || /^\s*\//.test(cur.draft)) {
          setErrorText('当前输入包含 / 命令或 @ 引用，为保护它们原样且可调用，请先发送或删除这些引用后再优化。')
          return
        }
        if (!cur.draft.trim()) { setErrorText('请先输入你的需求，再点输入框右侧的星形优化按钮。'); return }
        // 只有从空闲态重新开始一轮时，才把当前草稿记为「原文」；
        // 在 optimized / clarify 阶段点星标或「重新优化」时保留最初的原文，保证「撤回原文」可用。
        if (uiRef.current.phase === 'idle') originalRef.current = ''
        callOptimize(cur.draft, '')
      }

      function clickWithdraw() {
        if (busyRef.current) return
        const back = originalRef.current || original
        if (back && typeof inputActions.setDraft === 'function') inputActions.setDraft(back)
        originalRef.current = ''
        setPhase('idle'); setQuestions([]); setAnswers([]); setQIndex(0); setCustom('')
        setOptimized(''); setOriginal(''); setErrorText(''); setNotice('已恢复你原来的输入。')
      }

      function clickReoptimize() {
        if (busyRef.current) return
        const cur = latestRef.current
        if (cur.inputPhase !== 'plain') return
        if (!cur.draft.trim()) { setErrorText('输入框是空的，没有可优化的内容。'); return }
        callOptimize(cur.draft, '')
      }

      function clickConfirmSend() {
        if (busyRef.current) return
        const cur = latestRef.current
        if (cur.inputPhase !== 'plain') return
        const content = cur.draft.trim()
        if (!content) { setErrorText('输入框是空的，无法发送。'); return }
        const finalText = content.includes(FOOTER_MARKER) ? content : content + '\n\n' + PROTOCOL_FOOTER
        const actions = inputActions
        if (typeof actions.setDraft !== 'function' || typeof actions.submit !== 'function') {
          setErrorText('当前版本不支持从本控件发送，请点输入框原生的发送按钮。')
          return
        }
        actions.setDraft(finalText)
        originalRef.current = ''
        setOriginal(''); setOptimized(''); setShowSettings(false)
        setErrorText(''); setNotice('已发送，等待模型复述理解并请求你确认…')
        setPhase('idle'); setQuestions([]); setAnswers([])
        window.setTimeout(() => {
          if (!mountedRef.current) return
          if (typeof actions.submit === 'function') actions.submit()
        }, 80)
      }

      function finishClarify(allAnswers) {
        const lines = allAnswers.map((a, i) => {
          let resp
          if (a.skipped) resp = '（用户跳过，请按推荐项处理并把这一点写成显式假设）'
          else if (a.custom) resp = a.custom
          else resp = (a.selected || []).join('、')
          return `${i + 1}. ${a.question}\n   用户回答：${resp}`
        }).join('\n')
        const cur = latestRef.current
        if (cur.hasOccurrences || /^\s*\//.test(cur.draft)) {
          setErrorText('输入框包含 / 命令或 @ 引用，无法继续自动优化，请检查输入框。')
          setPhase('optimized')
          return
        }
        if (!cur.draft.trim()) { setErrorText('输入框内容为空，无法继续优化。'); setPhase('optimized'); return }
        callOptimize(cur.draft, lines)
      }

      function answerCurrent(answer) {
        if (busyRef.current) return
        const q = questions[qIndex]
        if (!q) return
        const record = { id: q.id, question: q.question, selected: answer.selected || [], custom: answer.custom || '', skipped: !!answer.skipped }
        const next = answers.concat([record])
        setAnswers(next); setCustom('')
        if (qIndex + 1 < questions.length) setQIndex(qIndex + 1)
        else finishClarify(next)
      }

      function adoptAllRemaining() {
        if (busyRef.current) return
        const next = answers.slice()
        for (let i = qIndex; i < questions.length; i++) {
          const q = questions[i]
          const first = Array.isArray(q.options) && q.options[0] ? q.options[0].label : ''
          next.push({ id: q.id, question: q.question, selected: first ? [first] : [], custom: '', skipped: !first })
        }
        setAnswers(next)
        finishClarify(next)
      }

      function clickCancelClarify() {
        if (busyRef.current) return
        setPhase('optimized'); setQuestions([]); setAnswers([]); setQIndex(0); setCustom('')
        setNotice('已退出澄清。你可以直接确认发送当前优化稿，或点「撤回原文」。')
      }

      function clickCancelOptimize() {
        try { abortRef.current?.abort() } catch { /* ignore */ }
      }

      function clickClosePanel() {
        if (busyRef.current) return
        originalRef.current = ''
        setNotice(''); setErrorText(''); setShowSettings(false)
        setPhase('idle'); setQuestions([]); setAnswers([]); setQIndex(0); setCustom('')
        setOriginal(''); setOptimized('')
      }

      const showQuestion = phase === 'clarify' && questions[qIndex]
      const currentQuestion = showQuestion ? questions[qIndex] : null
      const working = phase === 'working'

      const panelChildren = []
      if (panelOpen) {
        panelChildren.push(
          h('div', { key: 'head', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' } },
            h('strong', { style: { fontSize: '13.5px' } }, '✨ 需求澄清确认官'),
            h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
              h('button', { type: 'button', style: { ...btnStyle, height: '24px', padding: '0 8px', fontSize: '11px' }, onClick: () => setShowSettings(!showSettings) }, '模型/开关'),
              !working
                ? h('button', { type: 'button', title: '收起', 'aria-label': '收起', style: { ...btnStyle, height: '24px', padding: '0 8px', fontSize: '11px' }, onClick: clickClosePanel }, '×')
                : null,
            ),
          ),
        )
        if (showSettings) {
          const options = [h('option', { key: '__session__', value: '' }, '跟随当前会话的模型（推荐）')]
          for (const p of models) {
            if (!p || !Array.isArray(p.models)) continue
            options.push(h('optgroup', { key: p.id, label: p.name || p.id },
              p.models.map((m) => h('option', { key: `${p.id}::${m.id}`, value: JSON.stringify([p.id, m.id]) }, `${m.name || m.id}`))))
          }
          if (override && !options.some((o) => o.props && o.props.value === override)) {
            const parsed = parseModelValue(override)
            options.push(h('option', { key: '__saved__', value: override }, parsed ? `已指定：${parsed.provider} / ${parsed.model}` : '已指定模型'))
          }
          panelChildren.push(
            h('div', { key: 'settings', style: { padding: '8px 10px', borderRadius: '8px', background: 'rgba(255,255,255,.06)', marginBottom: '8px' } },
              h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', fontSize: '12.5px' } },
                h('input', {
                  type: 'checkbox', checked: sessionId ? isEnabled(sessionId) : true,
                  onChange: (e) => setEnabled(sessionId || null, e.target.checked),
                }),
                '本会话启用需求澄清确认官',
              ),
              h('div', { style: { fontSize: '12px', opacity: 0.8, marginBottom: '4px' } }, '优化与确认使用的模型'),
              h('select', {
                value: override,
                style: { width: '100%', background: 'rgba(0,0,0,.3)', color: '#eceff3', border: '1px solid rgba(255,255,255,.18)', borderRadius: '6px', padding: '5px 6px', fontSize: '12.5px' },
                onChange: (e) => { const v = e.target.value || ''; setOverride(v); saveModel(v) },
              }, options),
              h('div', { style: { fontSize: '11px', opacity: 0.65, marginTop: '5px' } },
                modelsLoaded ? (models.length ? '来自 DSH 已配置的模型目录；指定后在本浏览器生效。' : '未读取到模型目录，可保持「跟随当前会话」。') : '正在读取模型目录…'),
            ),
          )
        }
        if (notice) {
          panelChildren.push(h('div', { key: 'notice', style: { fontSize: '12.5px', opacity: 0.92, whiteSpace: 'pre-wrap', marginBottom: '6px' } }, notice))
        }
        if (errorText) {
          panelChildren.push(h('div', { key: 'error', style: { fontSize: '12.5px', color: '#ff9b9b', whiteSpace: 'pre-wrap', marginBottom: '6px' } }, errorText))
        }
        if (working) {
          panelChildren.push(h('div', { key: 'working', style: { display: 'flex', alignItems: 'center', gap: '10px', fontSize: '12.5px', opacity: 0.85, padding: '4px 0' } },
            h('span', null, '⏳ 请稍候…'),
            h('button', { type: 'button', style: { ...actionBtn, height: '26px', padding: '0 10px' }, onClick: clickCancelOptimize }, '取消优化'),
          ))
        } else if (showQuestion) {
          const opts = Array.isArray(currentQuestion.options) ? currentQuestion.options : []
          panelChildren.push(
            h('div', { key: 'qcard' },
              h('div', { style: { fontSize: '11.5px', opacity: 0.7, marginBottom: '2px' } },
                `${currentQuestion.header || '需求澄清'} · 第 ${qIndex + 1} / ${questions.length} 题`),
              h('div', { style: { fontSize: '13.5px', fontWeight: 600, whiteSpace: 'pre-wrap', marginBottom: '4px' } }, currentQuestion.question),
              opts.map((opt, i) => h('button', {
                key: 'opt' + i, type: 'button', style: optionBtn,
                onClick: () => answerCurrent({ selected: [opt.label] }),
              },
                h('span', { style: { fontWeight: i === 0 ? 600 : 400 } }, opt.label),
                opt.description ? h('span', { style: { display: 'block', fontSize: '11.5px', opacity: 0.72, marginTop: '2px' } }, opt.description) : null)),
              h('textarea', {
                value: custom,
                placeholder: '或者自己写下你的回答…',
                style: { ...inputStyle, marginTop: '8px', minHeight: '48px' },
                onChange: (e) => setCustom(e.target.value),
              }),
              h('div', { style: { marginTop: '7px' } },
                h(Row, null,
                  h('button', { type: 'button', style: primaryBtn, disabled: !custom.trim(), onClick: () => { if (custom.trim()) answerCurrent({ custom: custom.trim() }) } }, '提交我的回答'),
                  opts.length > 0 ? h('button', { type: 'button', style: actionBtn, onClick: () => answerCurrent({ selected: [opts[0].label] }) }, '采用推荐') : null,
                  h('button', { type: 'button', style: actionBtn, onClick: () => answerCurrent({ skipped: true }) }, '跳过此题'),
                  questions.length - qIndex > 1 ? h('button', { type: 'button', style: actionBtn, onClick: adoptAllRemaining }, '剩余全部采用推荐') : null,
                  h('button', { type: 'button', style: { ...actionBtn, opacity: 0.8 }, onClick: clickCancelClarify }, '退出澄清'),
                ),
              ),
            ),
          )
        } else if (phase === 'optimized') {
          panelChildren.push(
            h('div', { key: 'actions' },
              h('div', { style: { fontSize: '12px', opacity: 0.72, marginBottom: '8px' } },
                '输入框中已是优化稿，你仍可以手动编辑。点「确认发送」才会发给模型；模型会先复述理解并请求你确认，之后才开始实施。'),
              h(Row, null,
                h('button', { type: 'button', style: primaryBtn, onClick: clickConfirmSend }, '确认发送'),
                h('button', { type: 'button', style: actionBtn, onClick: clickWithdraw }, '撤回原文'),
                h('button', { type: 'button', style: actionBtn, onClick: clickReoptimize }, '重新优化'),
              ),
            ),
          )
        }
      }

      function panelPosition() {
        const rect = anchorRef.current && typeof anchorRef.current.getBoundingClientRect === 'function'
          ? anchorRef.current.getBoundingClientRect()
          : null
        const vw = typeof window !== 'undefined' && typeof window.innerWidth === 'number' ? window.innerWidth : 0
        const vh = typeof window !== 'undefined' && typeof window.innerHeight === 'number' ? window.innerHeight : 0
        if (!rect || !vw || !vh) {
          return { position: 'absolute', bottom: 'calc(100% + 10px)', right: 0, width: 'min(460px, calc(100vw - 24px))', maxHeight: 'min(60vh, 520px)' }
        }
        const gap = 10
        const margin = 12
        const width = Math.max(220, Math.min(460, vw - margin * 2))
        const right = Math.max(margin, Math.min(vw - width - margin, vw - rect.right))
        const bottom = Math.max(margin, vh - rect.top + gap)
        const maxHeight = Math.max(140, Math.min(520, rect.top - gap - margin))
        return { position: 'fixed', right: right + 'px', bottom: bottom + 'px', width: width + 'px', maxHeight: maxHeight + 'px' }
      }

      const optimizeButton = h('button', {
        key: 'optimize', type: 'button', className: 'rc-icon-btn', style: iconBtnStyle, disabled: working,
        title: working ? '正在优化提示词…' : '优化提示词（需求澄清确认官）',
        'aria-label': working ? '正在优化提示词' : '优化提示词',
        'data-rc': 'optimize',
        onClick: () => { if (panelOpen && phase === 'idle') { setNotice(''); setErrorText('') } clickOptimize() },
      }, working ? h(SpinnerIcon) : h(SparkleIcon))

      const settingsButton = h('button', {
        key: 'settings', type: 'button', className: 'rc-icon-btn', style: iconBtnStyle, disabled: working,
        title: '需求澄清确认官：模型与开关',
        'aria-label': '打开需求澄清确认官的模型与开关',
        'aria-expanded': panelOpen && showSettings ? 'true' : 'false',
        'data-rc': 'settings',
        onClick: () => setShowSettings(!showSettings),
      }, h(SlidersIcon))

      const panelEl = panelOpen
        ? h('div', { role: 'dialog', 'aria-label': '需求澄清确认官', style: { ...panelStyle, ...panelPosition() } }, panelChildren)
        : null
      const canPortal = !!panelEl && typeof document !== 'undefined' && !!document.body
        && !!ReactDOM && typeof ReactDOM.createPortal === 'function'
      const renderedPanel = canPortal ? ReactDOM.createPortal(panelEl, document.body) : panelEl

      return h('span', { ref: anchorRef, style: { display: 'inline-flex', alignItems: 'center', gap: '4px', position: 'relative' } },
        optimizeButton,
        settingsButton,
        renderedPanel,
      )
    }

    // ---- sidebar entry -----------------------------------------------------
    function SidebarEntry(props) {
      const sessionId = props && typeof props.sessionId === 'string' ? props.sessionId : ''
      const enabled = useSyncExternalStore(subscribe, () => (sessionId ? isEnabled(sessionId) : true))
      const label = !sessionId ? '需求澄清确认官（未打开会话）' : enabled ? '需求澄清确认官：开' : '需求澄清确认官：关'
      return h('button', {
        type: 'button',
        title: sessionId ? '点击切换本会话的「需求澄清确认官」；从聊天输入框右侧的星形图标（优化提示词）使用' : '需求澄清确认官：从聊天输入框右侧的星形图标（优化提示词）使用',
        onClick: () => { if (sessionId) setEnabled(sessionId, !enabled) },
        style: {
          display: 'inline-flex', alignItems: 'center', gap: '5px', width: '100%',
          padding: '5px 8px', background: 'transparent', border: 'none', color: 'inherit',
          cursor: sessionId ? 'pointer' : 'default', fontSize: '12px', opacity: 0.78, fontFamily: 'inherit',
          textAlign: 'left',
        },
      },
        h('span', { style: { width: '7px', height: '7px', borderRadius: '50%', background: enabled ? '#4ecb71' : '#8a8f98', display: 'inline-block' } }),
        label,
      )
    }

    const CSS = `
.rc-hidden { display: none !important; }
.rc-icon-btn { transition: background-color .15s ease, border-color .15s ease; }
.rc-icon-btn:hover:not(:disabled) { background: rgba(127,127,127,.16); border-color: rgba(127,127,127,.55); }
.rc-icon-btn:focus-visible { outline: 2px solid #4f7fff; outline-offset: 2px; }
.rc-icon-btn:disabled { opacity: .6; cursor: default; }
@keyframes rc-spin { to { transform: rotate(360deg); } }
`
    function injectStyle() {
      if (typeof document === 'undefined' || !document.head) return () => {}
      const style = document.createElement('style')
      style.setAttribute('data-dsh-requirement-confirm', '')
      style.textContent = CSS
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        if (typeof ctx.effect === 'function') ctx.effect(() => injectStyle(), 'requirement-confirm: style')
        else injectStyle()

        function register(slotName, id, component) {
          try {
            const slots = ctx.slots || (typeof ctx.get === 'function' ? ctx.get('slots') : undefined)
            if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return
            slots.inject(slotName, () => slots.register({ name: slotName, id }, component))
          } catch (error) {
            console.warn(`[requirement-confirm] register ${slotName} failed:`, error)
          }
        }

        register('conversation.input.right', 'dsh-requirement-confirm:composer', ComposerControl)

        // `sidebar.footer.action` is a root-scope slot: its props carry only
        // `wide`, not a sessionId. Read the active session from the host's
        // session list store and re-render when it changes.
        const getSessions = () => {
          try {
            if (typeof ctx.get === 'function') {
              const viaGet = ctx.get('sessions')
              if (viaGet) return viaGet
            }
          } catch { /* ignore */ }
          try { return ctx.sessions } catch { return undefined }
        }
        const sessionListStore = () => {
          try {
            const sessions = getSessions()
            return sessions && sessions.list ? sessions.list : undefined
          } catch { return undefined }
        }
        const subscribeCurrentSession = (cb) => {
          try {
            const store = sessionListStore()
            if (store && typeof store.subscribe === 'function') {
              const off = store.subscribe(() => { try { cb() } catch { /* ignore */ } })
              return typeof off === 'function' ? off : () => {}
            }
          } catch { /* ignore */ }
          return () => {}
        }
        const getCurrentSession = () => {
          try {
            const store = sessionListStore()
            const snap = store && typeof store.getSnapshot === 'function' ? store.getSnapshot() : undefined
            return currentSessionId(snap)
          } catch { return '' }
        }
        function SidebarBridge(props) {
          const sessionId = useSyncExternalStore(subscribeCurrentSession, getCurrentSession)
          return h(SidebarEntry, Object.assign({}, props, { sessionId }))
        }
        register('sidebar.footer.action', 'dsh-requirement-confirm:sidebar', SidebarBridge)
      },
    }
  },
})
