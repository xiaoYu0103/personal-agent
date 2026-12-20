const $ = (id) => document.getElementById(id)
const content = $('content'),
  login = $('login'),
  board = $('board')
const esc = (x) =>
  String(x ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
const fmt = (x, opts) => new Date(x).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', ...opts })
const clock = (x) => fmt(x, { hour: '2-digit', minute: '2-digit', hour12: false })
const date = (x) => fmt(x, { month: 'numeric', day: 'numeric' })
const day = (x) => new Date(x).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const labels = {
  published: '已归档',
  review: '待确认',
  pending: '待整理',
  draft: '草稿',
  discarded: '已放弃',
}
let data,
  tab = 0,
  filter = '',
  query = '',
  limit = 20,
  version = 0
async function api(path, body = {}) {
  const res = await fetch('/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  })
  if (!res.ok) throw res.status
  return res.json()
}
function clear() {
  data = null
  board.hidden = true
  content.replaceChildren()
  $('stamp').textContent = ''
  query = filter = ''
  tab = 0
}
function error(e) {
  $('error').textContent =
    e === 429
      ? '尝试过于频繁，请稍后再试。'
      : e === 401
        ? '配对码无效或已过期，请重新生成。'
        : '暂时无法连接，请稍后重试。'
}
async function refresh() {
  const n = ++version
  try {
    const next = await api('view')
    if (n !== version) return
    if (
      data &&
      content.childElementCount &&
      (document.activeElement?.id === 'search' || document.querySelector('details[open]')) &&
      JSON.stringify(data.events) === JSON.stringify(next.events)
    )
      return
    data = next
    login.hidden = true
    board.hidden = false
    $('retry').hidden = true
    $('error').textContent = ''
    $('stamp').textContent = clock(data.at) + ' 更新 · 北京时间'
    render()
  } catch (e) {
    if (n !== version) return
    clear()
    login.hidden = e !== 401
    $('retry').hidden = !login.hidden
    $('error').textContent = ''
    if (e !== 401) error(e)
  }
}
document.querySelector('form').onsubmit = async (e) => {
  e.preventDefault()
  const code = $('code').value.replace(/[\s-]/g, '').toLowerCase()
  $('code').value = ''
  try {
    await api('pair', { code })
    await refresh()
  } catch (e) {
    error(e)
  }
}
$('retry').onclick = refresh
function list(rows) {
  return (
    rows
      .map(
        (r) =>
          '<details><summary><div class="row"><i class="' +
          (r.state === 'published' ? '' : 'wait') +
          '">' +
          esc(r.tag || '随记') +
          ' · ' +
          labels[r.state] +
          '</i><span>' +
          esc(r.date) +
          ' ﹀</span></div><b>' +
          esc(r.title) +
          '</b><p>' +
          esc(r.text) +
          '</p><small>收录于 ' +
          (r.recorded ? day(r.recorded) + ' ' + clock(r.recorded) : '未知') +
          '</small></summary></details>',
      )
      .join('') || '<p class="empty">暂无符合条件的记忆</p>'
  )
}
function search() {
  const rows = data.events.filter(
    (r) =>
      (!filter || filter === r.state) &&
      [r.title, r.text, r.tag, r.date].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  $('results').innerHTML =
    list(rows.slice(0, limit)) + (rows.length > limit ? '<button id="more">加载更多</button>' : '')
}
const row = (key, value) => '<div class="row"><span>' + key + '</span><b>' + esc(value) + '</b></div>'
const price = (b) => '¥' + Number(b.costCNY.toFixed(5))
function render() {
  const { events, batches, budget: b, auth } = data
  document
    .querySelectorAll('nav button')
    .forEach((btn) => btn.classList.toggle('active', Number(btn.dataset.tab) === tab))
  if (tab === 0) {
    const today = events.filter((r) => r.recorded && day(r.recorded) === day(data.at)).length
    const count = (s) => events.filter((r) => r.state === s).length
    content.innerHTML =
      '<div class="hero"><small>' +
      fmt(data.at, { month: 'long', day: 'numeric', weekday: 'long' }) +
      '</small><div><b>' +
      events.length +
      '</b>条记忆</div><p>今日新增 ' +
      today +
      ' 条 · 已归档 ' +
      count('published') +
      ' 条</p></div>' +
      '<div class="tiles"><button data-tab="1" data-select="pending"><small>待整理</small><strong>' +
      count('pending') +
      '</strong></button><button data-tab="1" data-select="review"><small>待确认</small><strong>' +
      count('review') +
      '</strong></button><button data-tab="2"><small>本月 API 估算</small><strong>' +
      (b.costCNY > 0 && b.costCNY < 0.01 ? '不足1分' : '¥' + b.costCNY.toFixed(2)) +
      '</strong></button></div>' +
      '<div class="row"><h2>最近收录</h2><button class="link" data-tab="1">查看全部 ›</button></div>' +
      list(events.slice(0, 6))
  } else if (tab === 1) {
    content.innerHTML =
      '<h1>记忆时间线</h1><input id="search" type="search" aria-label="搜索记忆" placeholder="搜索标题、正文、标签或日期"><div class="filters">' +
      ['', 'published', 'pending', 'review']
        .map(
          (k) =>
            '<button data-filter="' +
            k +
            '" class="' +
            (filter === k ? 'active' : '') +
            '">' +
            (labels[k] || '全部') +
            '</button>',
        )
        .join('') +
      '</div><div id="results"></div>'
    $('search').value = query
    $('search').oninput = (e) => {
      query = e.target.value
      limit = 20
      search()
    }
    search()
  } else {
    content.innerHTML =
      '<h1>运行与设备</h1><h2>' +
      esc(b.month) +
      ' · 按量 API</h2><div class="panel">' +
      row('预估费用', price(b) + ' / ¥' + b.limitCNY) +
      row('输入 Token', b.tokensIn.toLocaleString()) +
      row('输出 Token', b.tokensOut.toLocaleString()) +
      row('未结算请求', b.uncertain) +
      '<p>仅统计记入本地预算的 API 调用，含预留金额。火山 Agent Plan 套餐用量未计入。</p></div>' +
      '<h2>最近整理</h2><div class="panel">' +
      (batches
        .map((r) =>
          row(
            date(r.created) + ' ' + clock(r.created),
            r.size + ' 条 · ' + (labels[r.status] || r.status),
          ),
        )
        .join('') || '暂无批次') +
      '</div>' +
      '<h2>本机授权</h2><div class="panel">' +
      row('设备编号', auth.id) +
      row('登录到期', day(auth.expires)) +
      '<p>只读看板 · 收录数量按事件去重，不含已撤回、被替代的内容和手写散页。</p></div><button id="logout">退出并撤销本机登录</button>'
  }
}
board.onclick = async (e) => {
  const btn = e.target.closest('button')
  if (!btn) return
  if (btn.dataset.tab !== undefined) {
    tab = Number(btn.dataset.tab)
    filter = btn.dataset.select || ''
    query = ''
    limit = 20
    render()
    window.scrollTo(0, 0)
  }
  if (btn.dataset.filter !== undefined) {
    filter = btn.dataset.filter
    limit = 20
    render()
  }
  if (btn.id === 'more') {
    limit += 20
    search()
  }
  if (btn.id === 'logout') {
    ++version
    try {
      await api('logout')
      clear()
      login.hidden = false
      $('error').textContent = ''
    } catch (e) {
      if (e === 401) {
        clear()
        login.hidden = false
      } else error(e)
    }
  }
}
document.onvisibilitychange = () => {
  if (document.hidden) {
    document.body.classList.add('blurred')
    return
  }
  if (data) {
    content.replaceChildren()
    refresh()
  }
  document.body.classList.remove('blurred')
}
window.onpageshow = (e) => {
  if (e.persisted) {
    clear()
    refresh()
  }
}
setInterval(() => {
  if (data && !document.hidden) refresh()
}, 60000)
refresh()
