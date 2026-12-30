// Isolated bridge between the embedded dashboard and its Obsidian view.
// The parent retains this navigation state in memory only.
if (window.parent !== window) {
  const types = Object.values(typeName)
  const containerPanes = new Set(['search', 'about', 'report', 'evidence'])
  const experimentPanes = new Set(['exp', 'versions', 'records'])
  const queryLimit = 2048
  const stackLimit = 12
  let initialized = false
  let lastState = ''
  let scrollTimer

  function send(type, value) {
    window.parent.postMessage({rwb: 1, channel: FRAME_CHANNEL, type, value}, '*')
  }

  function boundedInt(value, max) {
    return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, Math.max(0, max)) : 0
  }

  function scrollPosition(value) {
    return boundedInt(Math.round(value), 10_000_000)
  }

  function savePane([type, arg, scroll], index) {
    const y = scrollPosition(index === stack.length - 1 ? dollar('.pane-body')?.scrollTop : scroll)
    if (containerPanes.has(type)) return {type, y}
    if (experimentPanes.has(type) || type === 'entry') return {type, id: arg, y}
    if (type === 'doc') {
      const doc = docs[arg]
      if (!doc) return null
      return doc.formal
        ? {type, id: doc.exp, revision: doc.rev, y}
        : {type, id: doc.exp, digest: doc.sha, y}
    }
    // Figures and charts are configured selections whose array indices may move.
    return null
  }

  function publish() {
    if (!initialized) return
    const value = {
      version: 1,
      view: state.view,
      mode: state.mode,
      offset: state.offset,
      date: state.date,
      exp: state.exp,
      status: state.status,
      logType: state.logType,
      sort: state.sort,
      page: state.page,
      chart: charts[+state.chart] ? {id: charts[+state.chart].id, label: charts[+state.chart].label} : null,
      query: state.query.slice(0, queryLimit),
      read: [...state.read].slice(-512),
      y: scrollPosition(window.scrollY),
      panes: pane.open ? stack.slice(-stackLimit).map((item, i, list) => (
        savePane(item, stack.length - list.length + i)
      )).filter(Boolean) : [],
    }
    const serialized = JSON.stringify(value)
    if (lastState !== serialized) {
      lastState = serialized
      send('state', value)
    }
  }

  function readPane(ref) {
    if (!ref || typeof ref !== 'object') return null
    const {type, id, revision, digest} = ref
    const y = boundedInt(ref.y, 10_000_000)
    if (containerPanes.has(type)) return [type, undefined, y]
    if (typeof id !== 'string' || id.length > 128) return null
    if (experimentPanes.has(type)) return getExp(id) ? [type, id, y] : null
    if (type === 'entry') return Object.hasOwn(byId, id) ? [type, id, y] : null
    if (type !== 'doc') return null
    const match = docs.filter(doc => doc.exp === id && (doc.formal
      ? Number.isSafeInteger(revision) && revision > 0 && doc.rev === revision
      : typeof digest === 'string' && /^[\da-f]{64}$/i.test(digest) && doc.sha === digest))
    return match.length === 1 ? [type, match[0].i, y] : null
  }

  function readState(saved) {
    if (!saved || typeof saved !== 'object' || saved.version !== 1) return
    if (sections.some(([id]) => id === saved.view)) state.view = saved.view
    if ([summaryMode, '活动分布'].includes(saved.mode)) state.mode = saved.mode
    const maximumOffset = Math.floor(Math.max(0, exps.length - 1) / cols) * cols
    state.offset = Math.floor(boundedInt(saved.offset, maximumOffset) / cols) * cols
    if (days.includes(saved.date)) state.date = saved.date
    if (saved.exp === '@none' || (typeof saved.exp === 'string' && getExp(saved.exp))) state.exp = saved.exp
    if (typeof saved.status === 'string' && Object.hasOwn(statuses, saved.status)) state.status = saved.status
    if (types.includes(saved.logType) && rows.some(row => typeName[row.type] === saved.logType)) {
      state.logType = saved.logType
    }
    if (saved.sort === '最早在前') state.sort = saved.sort
    if (typeof saved.query === 'string') state.query = saved.query.slice(0, queryLimit)
    if (saved.chart && typeof saved.chart.id === 'string' && typeof saved.chart.label === 'string') {
      const matches = charts.filter(c => c.id === saved.chart.id && c.label === saved.chart.label)
      if (matches.length === 1) state.chart = String(charts.indexOf(matches[0]))
    }
    if (Array.isArray(saved.read)) {
      state.read = new Set(saved.read.slice(-512).filter(id => typeof id === 'string' && Object.hasOwn(byId, id)))
    }

    if (state.view === 'log') {
      // Match the filters used by the timeline. Clamp after deletion or narrowing.
      const count = rows.filter(row => (
        (!state.exp || (state.exp === '@none' ? !row.exp : row.exp === state.exp))
        && (!state.date || row.date === state.date)
        && (!state.status || row.status === state.status)
        && (state.logType === '全部' || state.logType === typeName[row.type])
      )).length
      state.page = boundedInt(saved.page, Math.ceil(count / 12) - 1)
    }

    render()
    window.scrollTo(0, boundedInt(saved.y, 10_000_000))
    if (Array.isArray(saved.panes)) {
      for (const ref of saved.panes.slice(-stackLimit)) {
        const item = readPane(ref)
        if (item) stack.push(item)
      }
    }
    if (stack.length) {
      paintPane()
      dollar('.pane-body').scrollTop = stack.at(-1)[2]
    }
  }

  function applyHostTheme(value) {
    if (value === 'dark' || value === 'light') theme(value === 'dark')
  }

  document.body.classList.add('rwb-embedded')
  window.addEventListener('message', event => {
    const data = event.data
    if (event.source !== window.parent || data?.rwb !== 1 || data.channel !== FRAME_CHANNEL) return
    if (data.type === 'theme') {
      applyHostTheme(data.theme)
    }
    if (data.type === 'init' && !initialized) {
      applyHostTheme(data.theme)
      readState(data.value)
      initialized = true
      publish()
    }
  })

  // These listeners run after the embedded view handles the same interaction.
  for (const name of ['click', 'input', 'change', 'keydown']) {
    document.addEventListener(name, publish)
  }
  pane.addEventListener('close', publish)
  pane.addEventListener('cancel', publish)
  window.addEventListener('scroll', () => {
    if (scrollTimer !== undefined) return
    scrollTimer = setTimeout(() => {
      scrollTimer = undefined
      publish()
    }, 100)
  }, {capture: true, passive: true})

  send('ready')
}
