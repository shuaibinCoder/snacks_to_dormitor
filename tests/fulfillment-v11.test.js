const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { rebuildFromOrder } = require('../miniprogram/utils/reorder')

function mount(name, { request, wx = {}, now = 1_000_000 } = {}) {
  const timers = new Map()
  const storage = new Map()
  let sequence = 0
  let page
  const start = (fn, delay, repeat = false) => {
    timers.set(++sequence, { fn, delay, repeat }); return sequence
  }
  const env = {
    Page: value => { page = value },
    wx: { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), ...wx },
    Date: class TestDate extends Date { static now() { return now } },
    setTimeout: start, clearTimeout: key => timers.delete(key),
    setInterval: (fn, delay) => start(fn, delay, true), clearInterval: key => timers.delete(key)
  }
  const file = require.resolve(`../miniprogram/pages/${name}/index`)
  const requireReal = createRequire(file)
  env.require = id => id === '../../utils/api' ? { request } : id === '../../utils/backend'
    ? { ...requireReal(id), provider: () => 'cloudrun' } : requireReal(id)
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), env, { filename: file })
  page.setData = (patch, done) => { Object.assign(page.data, patch); if (done) done() }
  const run = async delay => {
    const next = [...timers].find(([, timer]) => timer.delay === delay)
    assert.ok(next, `missing timer ${delay}`)
    const [id, timer] = next
    if (!timer.repeat) timers.delete(id)
    await timer.fn()
  }
  return { page, timers, run, advance: ms => { now += ms } }
}

const store = id => ({ _id: id, approvalStatus: 'APPROVED', platformStatus: 'ACTIVE', isOpen: true })

test('营业工作台按订单 ID 发现新单，不重复响铃，跳转查看且离开后停止', async () => {
  const calls = []
  const sounds = []
  const navigation = []
  let unread = 1
  let snapshot = { pending: 1, pendingOrderIds: ['old'], oldestPendingCreatedAt: 930000, serverTime: 1000000 }
  const p = mount('merchant', {
    request: async action => {
      calls.push(action)
      if (action === 'getMyStore') return store('shop')
      if (action === 'getUnreadNotificationCount') return { total: unread }
      if (action === 'getMerchantStats') return snapshot
      throw new Error(`unexpected action ${action}`)
    },
    wx: {
      vibrateShort: () => sounds.push('vibrate'),
      createInnerAudioContext: () => ({ onError() {}, play: () => sounds.push('play'), stop() {}, destroy: () => sounds.push('destroy') }),
      navigateTo: ({ url }) => navigation.push(url)
    }
  })
  p.page.saveAlertPreference({ currentTarget: { dataset: { kind: 'vibration' } }, detail: { value: true } })
  p.page.saveAlertPreference({ currentTarget: { dataset: { kind: 'sound' } }, detail: { value: true } })
  await p.page.onShow()
  assert.equal(p.page.data.noticeText, '')
  assert.equal(p.page.data.oldestWait, '最早一单已等 1 分钟')
  assert.equal(sounds.length, 0)
  // 待接单总量不变（旧单完成，新单进来），仍应按 ID 发现新单。
  snapshot = { ...snapshot, pendingOrderIds: ['new'] }
  unread = 2
  await p.run(12000)
  assert.equal(p.page.data.noticeOrderId, 'new')
  assert.equal(p.page.data.unreadCount, 2)
  assert.deepEqual(sounds, ['vibrate', 'play'])
  p.page.openNewOrder()
  assert.equal(navigation[0], '/pages/order/index?id=new&mode=merchant')
  await p.run(12000)
  assert.deepEqual(sounds, ['vibrate', 'play'])
  assert.equal(calls.filter(action => action === 'getMyStore').length, 1)
  p.page.onHide()
  assert.equal(p.timers.size, 0)
  assert.deepEqual(sounds, ['vibrate', 'play', 'destroy'])
})

test('工作台离开时忽略在途的轮询结果；打烊时不继续请求', async () => {
  let finish
  let polling = false
  const p = mount('merchant', { request: async action => {
    if (action === 'getMyStore') return store('shop')
    if (action === 'getUnreadNotificationCount') return { total: 2 }
    if (polling) return new Promise(resolve => { finish = resolve })
    return { pending: 0, pendingOrderIds: [] }
  } })
  await p.page.onShow()
  polling = true
  const inFlight = p.run(12000)
  p.page.onHide()
  finish({ pending: 1, pendingOrderIds: ['new'] })
  await inFlight
  assert.equal(p.page.data.noticeText, '')
  assert.equal(p.timers.size, 0)
  const closed = mount('merchant', { request: async action => action === 'getMyStore' ? { ...store('shop'), isOpen: false } : {} })
  await closed.page.onShow()
  assert.equal(closed.timers.size, 0)
})

test('商家订单加载失败时仍能操作商品库存，上下架使用当前版本', async () => {
  let confirm
  const changes = []
  let status = 'ON'
  const p = mount('merchant-products', {
    request: async (action, data) => {
      if (action === 'getMyStore') return store('shop')
      if (action === 'listProducts') return [{ _id: 'p', version: 3, status }]
      if (action === 'listOrders') throw new Error('服务暂时不可用：HTTP 500')
      if (action === 'toggleProduct') { changes.push(data); status = data.status; return true }
      throw new Error(`unexpected action ${action}`)
    },
    wx: { showModal: options => { confirm = options.success }, showToast() {} }
  })
  await p.page.onShow()
  assert.equal(p.page.data.products.length, 1)
  assert.equal(p.page.data.productsError, '')
  assert.match(p.page.data.ordersError, /HTTP 500/)
  assert.equal(p.page.data.loading, false)
  p.page.toggleProduct({ currentTarget: { dataset: { id: 'p' } } })
  await confirm({ confirm: true })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].productId, 'p')
  assert.equal(changes[0].version, 3)
  assert.equal(p.page.data.products[0].status, 'OFF')
})

test('订单详情保留 HTTP 错误而非空白，重试成功后显示订单', async () => {
  let reads = 0
  const p = mount('order', { request: async () => {
    if (++reads === 1) throw new Error('云托管请求失败：HTTP 503')
    return { _id: 'o', status: 'COMPLETED' }
  } })
  p.page.onLoad({ id: 'o' })
  await p.page.onShow()
  assert.match(p.page.data.loadError, /HTTP 503/)
  assert.equal(p.page.data.loading, false)
  assert.equal(p.page.data.order, null)
  await p.page.retryLoad()
  assert.equal(p.page.data.order.status, 'COMPLETED')
  assert.equal(p.page.data.loadError, '')
})

test('待接单按服务端时间倒计时，时间到查询服务端关单并停止刷新', async () => {
  let reads = 0
  const p = mount('order', { request: async action => {
    assert.equal(action, 'getOrder')
    return { _id: 'o', storeId: 's', status: ++reads === 1 ? 'CREATED' : 'TIMEOUT_CLOSED',
      serverTime: 2000000, acceptDeadlineAt: 2001000 }
  } })
  p.page.onLoad({ id: 'o' })
  await p.page.onShow()
  assert.equal(p.page.data.countdown, '00:01')
  p.advance(1000)
  await p.run(1000)
  await p.page._loading.promise
  assert.equal(reads, 2)
  assert.equal(p.page.data.order.statusText, '超时未接单')
  assert.equal(p.page.data.order.paymentNotNeeded, true)
  assert.equal(p.page.data.action, null)
  assert.equal(p.timers.size, 0)
})

test('商家拒单按选择提交固定原因，更新返回超时不会提示接单成功', async () => {
  const requests = [], toasts = []
  let updateDone
  const done = new Promise(resolve => { updateDone = resolve })
  const p = mount('order', {
    request: async (action, data) => {
      requests.push([action, data])
      return { _id: 'o', status: action === 'getOrder' ? 'CREATED' : 'TIMEOUT_CLOSED' }
    },
    wx: {
      showActionSheet: options => { options.success({ tapIndex: 1 }); options.complete() },
      showLoading() {}, hideLoading: updateDone, showToast: option => toasts.push(option.title)
    }
  })
  p.page.onLoad({ id: 'o', mode: 'merchant' })
  await p.page.onShow()
  p.page.updateStatus({ currentTarget: { dataset: { status: 'REJECTED' } } })
  await done
  assert.equal(requests[1][1].rejectReason, 'OUT_OF_RANGE')
  assert.equal(p.page.data.action, null)
  assert.equal(toasts.at(-1), '订单已超时关闭')
  p.page.onUnload()
})

test('复购按新库存和价格重建，排除下架和售罄商品', () => {
  const result = rebuildFromOrder({ items: [
    { productId: 'a', name: '可乐', quantity: 4, price: 400 },
    { productId: 'b', name: '牛奶', quantity: 1, price: 300 },
    { productId: 'c', name: '豆干', quantity: 1, price: 300 },
    { productId: 'd', name: '辣条', quantity: 1, price: 300 }
  ] }, [
    { _id: 'a', name: '可乐', stock: 2, price: 500 },
    { _id: 'c', name: '豆干', stock: 0, price: 300 },
    { _id: 'd', name: '辣条', stock: 4, price: 300, status: 'OFF' }
  ])
  assert.deepEqual(result.cartMap, { a: 2 })
  assert.deepEqual(result.issues, ['可乐库存不足，已加入 2 件', '可乐价格已变，按当前价格结算', '牛奶已下架，未加入', '豆干库存不足，未再加入', '辣条已下架，未加入'])
})

test('店铺复购只加载当前店铺和历史订单，不自动下单', async () => {
  const calls = []
  const p = mount('store', {
    wx: { setNavigationBarTitle() {} },
    request: async (action, data) => {
      calls.push([action, data])
      if (action === 'getStore') return { store: { ...store('s'), name: '小店' }, products: [{ _id: 'a', name: '可乐', category: '饮料', stock: 2, price: 500 }] }
      if (action === 'getOrder') return { storeId: 's', items: [{ productId: 'a', quantity: 3, price: 400 }] }
      throw new Error(`unexpected action ${action}`)
    }
  })
  await p.page.onLoad({ id: 's', reorderId: 'o' })
  assert.equal(p.page.data.cartCount, 2)
  assert.equal(p.page.data.cartTotal, '10.00')
  assert.match(p.page.data.reorderMessage, /确认后再下单/)
  assert.deepEqual(calls.map(([action]) => action), ['getStore', 'getOrder'])
})
