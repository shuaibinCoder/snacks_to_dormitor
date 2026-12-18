const assert = require('node:assert/strict')
const { test, beforeEach } = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const backend = require('../miniprogram/utils/backend')
const api = require('../miniprogram/utils/api')
const notifications = require('../miniprogram/utils/notifications')
let app, calls, storage
beforeEach(() => {
  calls = []; storage = new Map()
  app = { globalData: { useCloud: true, env: 'image-env', cloudRun: { env: 'new-env', service: 'snacks', path: '/api/snacks' } } }
  global.getApp = () => app
  global.wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key),
    showModal: value => calls.push(['modal', value]),
    cloud: {
      init: () => {},
      callFunction: () => { assert.fail('业务不能调用旧云函数') },
      callContainer: async opts => { calls.push(['container', opts]); return { statusCode: 200, data: { success: true, data: { _id: 'cr_order' } } } }
    }
  }
  notifications.updateNotificationConfigCache(null)
})
test('云端业务只使用 Java 云托管，身份不取自客户端', async () => {
  assert.deepEqual(await api.request('getMyStore'), { _id: 'cr_order' })
  const opts = calls[0][1]
  assert.equal(calls[0][0], 'container')
  assert.equal(opts.config.env, 'new-env'); assert.equal(opts.header['X-WX-SERVICE'], 'snacks')
  assert.equal(opts.header['X-WX-OPENID'], undefined); assert.equal(opts.path, '/api/snacks')
  app.globalData.backendProvider = 'cloudfunction'
  await assert.rejects(api.request('getMyStore'), /仅支持云托管/)
  assert.equal(calls.length, 1)
})
test('初始化等待且初始化不自等待；失败阻断业务', async () => {
  let ready
  app.globalData.cloudReady = new Promise(resolve => { ready = resolve })
  const request = api.request('listStores')
  assert.equal(calls.length, 0)
  await api.initializeBackend(app.globalData); assert.equal(calls.length, 1)
  ready(); await request; assert.equal(calls.length, 2)
  app.globalData.cloudReady = Promise.reject(new Error('初始化失败'))
  await assert.rejects(api.request('createOrder'), /初始化失败/)
  assert.equal(calls.length, 2)
})
test('云托管错误、缺失配置和不支持均不回退、不自动重试', async () => {
  app.globalData.backendProvider = 'cloudrun'
  wx.cloud.callContainer = async () => { calls.push('failed'); throw new Error('timeout') }
  await assert.rejects(api.request('createOrder'), /未自动重试/)
  assert.deepEqual(calls, ['failed'])
  wx.cloud.callContainer = async () => ({ statusCode: 401, data: { success: false, message: '无身份', code: 'UNAUTHENTICATED' } })
  await assert.rejects(api.request('getMyIdentity'), { message: '无身份：HTTP 401', code: 'UNAUTHENTICATED', statusCode: 401 })
  app.globalData.cloudRun.env = ''
  await assert.rejects(api.request('listStores'), /配置/)
  app.globalData.cloudRun.env = 'new-env'; delete wx.cloud.callContainer
  await assert.rejects(api.request('listStores'), /不支持云托管/)
  delete wx.cloud
  await assert.rejects(api.request('listStores'), /不支持云服务/)
  assert.equal(storage.size, 0)
})
test('本机演示显式启用且不请求云服务', async () => {
  app.globalData.useCloud = false; delete wx.cloud
  assert.equal((await api.request('listStores')).length, 3)
  assert.equal(calls.length, 0)
})
test('待结算和请求编号按演示、Java 环境和服务隔离，原有 Java 草稿兼容', () => {
  storage.set('snacks_pending_checkout', { store: { _id: 'legacy' } })
  assert.equal(backend.getPendingCheckout(), null)
  const pending = backend.savePendingCheckout({ store: { _id: 'saved' }, items: [] })
  assert.equal(pending.source, '["cloudrun","new-env","snacks"]')
  backend.saveCheckoutAttempt({ requestId: pending.requestId, note: '原请求' })
  assert.equal(backend.getPendingCheckout().attempt.note, '原请求')
  app.globalData.useCloud = false
  assert.equal(backend.getPendingCheckout(), null)
  app.globalData.useCloud = true
  app.globalData.cloudRun.service = 'other'
  assert.equal(backend.getPendingCheckout(), null)
  app.globalData.cloudRun.service = 'snacks'
  assert.equal(backend.getPendingCheckout().requestId, pending.requestId)
})
test('不由记录 ID 推断后端，显式来源标记支持新链接、旧 Java 通知和其他环境拒绝', () => {
  assert.equal(backend.recordLinkError({ id: 'cr_order' }), '')
  assert.equal(backend.recordLinkError({ id: 'cr_order', backend: 'cloudrun' }), '')
  assert.match(backend.recordLinkError({ id: 'old', backend: 'cloudfunction' }), /不适用/)
  const path = backend.withBackend('/pages/store/index?id=new')
  const query = Object.fromEntries(new URLSearchParams(path.split('?')[1]))
  assert.equal(backend.recordLinkError(query), '')
  assert.equal(backend.recordLinkError({ ...query, backendScope: encodeURIComponent(query.backendScope) }), '')
  app.globalData.cloudRun.env = 'other-env'
  assert.match(backend.recordLinkError(query), /不适用/)
})
test('云托管未加载模板时不沿用旧模板；授权 API 保持同步手势', async () => {
  storage.set('snacks_notification_config_cache_v2:' + encodeURIComponent('["cloudfunction","old-env",""]'), { templateId: 'old-template', enabled: true })
  assert.equal((await notifications.requestSharedSubscription('ORDER_SUBMIT', 'BUYER')).configured, false)
  wx.cloud.callContainer = async ({ data }) => {
    calls.push(data.action)
    return { statusCode: 200, data: { success: true, data: data.action === 'getNotificationConfig' ? { enabled: true, templateId: 'new-template' } : { grantId: 'cr_grant' } } }
  }
  await notifications.primeNotificationConfig(true); calls.length = 0
  wx.requestSubscribeMessage = opts => { calls.push('gesture'); opts.success({ 'new-template': 'accept' }) }
  const promise = notifications.requestSharedSubscription('ORDER_SUBMIT', 'BUYER')
  assert.deepEqual(calls, ['gesture'])
  assert.equal((await promise).grantId, 'cr_grant')
  assert.deepEqual(calls, ['gesture', 'recordSubscribePermission'])
})
test('结算超时重试恢复原请求和授权，内容变化阻断且成功后清理', async () => {
  app.globalData.backendProvider = 'cloudrun'
  const pending = backend.savePendingCheckout({ store: { _id: 'cr_store', deliveryFee: 0 }, items: [{ _id: 'cr_product', price: 500, quantity: 2 }] })
  api.saveProfile({ contactName: '测试同学', phone: '13800000000', location: '历史自由文本' })
  const address = { id: 'dorm-address', deliveryCampusId: 'school', deliveryBuildingId: 'dorm', location: '101门口', label: '测试大学 · 1号楼', contactName: '测试同学', phone: '13800000000' }
  const addressWrites = []
  let authorizations = 0
  const requests = [], redirects = [], toasts = []
  wx.showToast = value => toasts.push(value.title)
  wx.showModal = value => value.success({ confirm: true })
  wx.redirectTo = value => redirects.push(value.url)
  wx.cloud.callContainer = async ({ data }) => {
    if (data.action === 'getStoreDelivery') return { statusCode: 200, data: { success: true, data: {
      ready: true, campusId: 'school', campusLabel: '测试大学', buildings: [{ _id: 'dorm', name: '1号楼' }], deliveryFee: 0
    } } }
    if (data.action === 'listBuyerAddresses') return { statusCode: 200, data: { success: true, data: { defaultId: address.id, addresses: [address] } } }
    if (data.action === 'saveBuyerAddress') {
      addressWrites.push(data.address)
      return { statusCode: 200, data: { success: true, data: address } }
    }
    requests.push(JSON.parse(JSON.stringify(data)))
    assert.equal(backend.getPendingCheckout().attempt.requestId, pending.requestId)
    if (requests.length === 1) throw new Error('timeout')
    return { statusCode: 200, data: { success: true, data: { _id: 'cr_created' } } }
  }
  const source = fs.readFileSync(require.resolve('../miniprogram/pages/checkout/index'), 'utf8')
  const loadPage = async () => {
    let page
    vm.runInNewContext(source, {
      Page: value => { page = value }, wx,
      require: name => {
        if (name === '../../utils/api') return api
        if (name === '../../utils/backend') return backend
        if (name === '../../utils/constants') return require('../miniprogram/utils/constants')
        if (name === '../../utils/format') return require('../miniprogram/utils/format')
        if (name === '../../utils/dorm-delivery') return require('../miniprogram/utils/dorm-delivery')
        if (name === '../../utils/buyer-account') return require('../miniprogram/utils/buyer-account')
        if (name === '../../utils/notifications') return {
          primeNotificationConfig: async () => ({ enabled: true, templateId: 'current-template' }),
          requestSharedSubscription: () => { authorizations++; return Promise.resolve({ permission: 'ACCEPT', grantId: 'cr_grant' }) }
        }
        throw new Error(`未知依赖：${name}`)
      }
    })
    page.setData = value => Object.assign(page.data, value)
    await page.onLoad()
    await Promise.resolve()
    return page
  }
  const first = await loadPage()
  assert.equal(first.data.contactName, '测试同学')
  first.onRememberAddress({ detail: { value: true } })
  await first.submitOrder()
  assert.equal(requests.length, 1)
  assert.equal(backend.getPendingCheckout().attempt.buyerNotificationGrantId, 'cr_grant')
  assert.equal(first.data.submitting, false)
  first.data.note = '变更原请求'
  await first.submitOrder()
  assert.equal(requests.length, 1)
  assert.match(toasts.at(-1), /原信息重试/)
  api.saveProfile({ contactName: '其他联系人', phone: '13900000000', location: '其他位置' })
  const retry = await loadPage()
  assert.equal(retry.data.contactName, '测试同学')
  assert.equal(retry.data.rememberAddress, true)
  assert.equal(retry.data.attemptLocked, true)
  retry.onField({ currentTarget: { dataset: { field: 'location' } }, detail: { value: '错误的地址' } })
  assert.equal(retry.data.location, '101门口')
  await retry.submitOrder()
  assert.equal(authorizations, 1)
  assert.deepEqual(requests[1], requests[0])
  assert.equal(backend.getPendingCheckout(), null)
  assert.match(redirects[0], /id=cr_created.*backend=cloudrun/)
  assert.equal(addressWrites.length, 1)
  assert.equal(addressWrites[0].contactName, '测试同学')
})
test('响应返回前环境配置变化时拒绝旧响应且不重发', async () => {
  let release
  wx.cloud.callContainer = () => new Promise(resolve => { release = resolve })
  const pending = api.request('getMyIdentity')
  app.globalData.cloudRun.service = 'other'
  release({ statusCode: 200, data: { success: true, data: {} } })
  await assert.rejects(pending, /后端配置已变化/)
})

const path = require('node:path')
const root = path.resolve(__dirname, '../miniprogram')
const tick = () => new Promise(resolve => setImmediate(resolve))

// 独立加载真实 App/Page；每台设备的模块、存储、身份和通知缓存互不共享。
function client({ role = 'SUPER_ADMIN', storage = new Map() } = {}) {
  let instance, page
  const modules = new Map()
  const c = { calls: [], modals: [], actions: [], errors: [], storage, hook: null, role }
  const request = async (kind, opts) => {
    c.calls.push({ kind, opts })
    if (kind === 'container') {
      assert.equal(opts.path, '/api/snacks')
      assert.equal(opts.method, 'POST')
      assert.equal(opts.config.env, 'prod-d7gxd4wxib91dfd2d')
      assert.equal(opts.header['X-WX-SERVICE'], 'springboot-odu4')
      assert.equal(opts.header['X-WX-OPENID'], undefined)
    }
    if (c.hook) {
      const result = await c.hook(kind, opts)
      if (result !== undefined) return result
    }
    let data = []
    switch (opts.data.action) {
      case 'initCollections': data = true; break
      case 'getMyIdentity': data = { openid: 'same-user', platformRole: c.role }; break
      case 'getAdminDashboard': data = { role: c.role, recentLogs: [] }; break
      case 'getNotificationConfig': data = { enabled: false, templateId: '' }; break
      case 'getUnreadNotificationCount': data = { total: 0 }; break
      case 'getCampusDiscovery': data = { nearbyEnabled: false, campuses: [] }; break
    }
    return kind === 'container' ? { statusCode: 200, data: { success: true, data } } : { result: { success: true, data } }
  }
  c.wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key),
    cloud: { init: () => {}, callContainer: opts => request('container', opts), callFunction: () => assert.fail('不能调用旧云函数') },
    showModal: opts => {
      c.modals.push(opts)
      assert.ok([...(opts.confirmText || '确定')].length <= 4)
      if (opts.success) opts.success({ confirm: !!c.confirm })
    },
    showToast: opts => c.actions.push(['toast', opts.title]),
    reLaunch: opts => { c.actions.push(['reLaunch', opts.url]); if (opts.success) opts.success() },
    navigateTo: opts => c.actions.push(['navigateTo', opts.url]),
    setNavigationBarTitle: opts => c.actions.push(['title', opts.title]),
    removeTabBarBadge: opts => { if (opts.complete) opts.complete() },
    stopPullDownRefresh: () => {}
  }
  function load(file) {
    const resolved = path.resolve(root, file.endsWith('.js') ? file : `${file}.js`)
    if (modules.has(resolved)) return modules.get(resolved).exports
    const module = { exports: {} }
    modules.set(resolved, module)
    vm.runInNewContext(fs.readFileSync(resolved, 'utf8'), {
      module, exports: module.exports, wx: c.wx, getApp: () => instance,
      App: value => { instance = value }, Page: value => { page = value },
      console: { error: (...args) => c.errors.push(args), warn: (...args) => c.errors.push(args) },
      setTimeout, clearTimeout, setInterval, clearInterval,
      require: name => load(path.relative(root, path.resolve(path.dirname(resolved), name)))
    }, { filename: resolved })
    return module.exports
  }
  load('app')
  Object.assign(c, { app: instance, api: load('utils/api'), backend: load('utils/backend'), notifications: load('utils/notifications') })
  c.start = async (options = { path: 'pages/home/index' }) => {
    instance.onLaunch(options)
    instance.onShow(options)
    await instance.globalData.cloudReady
    await tick()
  }
  c.page = name => {
    modules.delete(path.resolve(root, `pages/${name}/index.js`))
    load(`pages/${name}/index`)
    page.setData = (value, callback) => {
      Object.assign(page.data, value)
      if (callback) callback()
    }
    return page
  }
  return c
}

test('管理后台保留只读云托管信息，不再有后端切换入口', async () => {
  const c = client(); await c.start()
  const admin = c.page('admin'); await admin.loadData()
  assert.equal(admin.data.backendProvider, 'cloudrun')
  assert.equal(admin.data.showBackendInfo, true)
  assert.equal(c.app.switchBackend, undefined)
  assert.equal(admin.changeBackend, undefined)
  const wxml = fs.readFileSync(path.join(root, 'pages/admin/index.wxml'), 'utf8')
  assert.doesNotMatch(wxml, /changeBackend|原云函数/)
})

test('Java 启动失败阻断业务且不回退，主动重试不会重发原下单', async () => {
  const c = client()
  c.hook = () => { throw { errMsg: 'callContainer:fail timeout' } }
  c.app.onLaunch()
  await assert.rejects(c.api.request('createOrder'), /timeout/)
  await tick()
  assert.equal(c.app.globalData.startupState, 'failed')
  assert.equal(c.backend.provider(), 'cloudrun')
  assert.equal(c.calls.length, 1)
  c.hook = null
  await c.app.startBackend(true); await tick()
  assert.equal(c.app.globalData.startupState, 'ready')
  assert.equal(c.calls.some(call => call.opts.data.action === 'createOrder'), false)
})

test('旧后端或其他环境的记录链接只阻止目标页，不污染当前 Java 会话', async () => {
  const c = client()
  const target = { id: 'cr_old', backend: 'cloudfunction', mode: 'merchant' }
  await c.start({ path: 'pages/order/index', query: target })
  c.calls.length = 0
  const order = c.page('order'); order.onLoad(target); await order.onShow(); await order.retryLoad()
  assert.match(order.data.linkError, /不适用/)
  const store = c.page('store'); await store.onLoad({ id: 'cr_store', backend: 'cloudrun', backendScope: '["cloudrun","other","service"]' })
  assert.match(store.data.linkError, /不适用/)
  assert.equal(c.calls.length, 0)
  assert.equal(c.modals.length, 0)
  const home = c.page('home'); home.onLoad({ storeId: 'cr_other', backend: 'cloudfunction' })
  assert.ok(c.actions.every(action => action[0] !== 'navigateTo'))
  home.onInput({ detail: { value: '测试店' } }); await home.onSearch()
  assert.equal(c.calls.at(-1).opts.data.keyword, '测试店')
  assert.equal((await c.api.request('getMyIdentity')).openid, 'same-user')
  order.onUnload()
})

test('工作台或微信消息进入订单，原生相机让 App 隐藏再显示，仍向 Java 提交一张照片', async () => {
  for (const query of [{ id: 'cr_order', mode: 'merchant' }, { id: 'cr_order', mode: 'merchant', backend: 'cloudrun' }]) {
    const c = client()
    const entry = { path: 'pages/order/index', query }
    let status = 'DELIVERING'
    const raw = () => ({ _id: 'cr_order', status, canAttachDeliveryPhoto: status === 'DELIVERING', hasDeliveryPhoto: status === 'DELIVERED', items: [] })
    const writes = []
    c.hook = (kind, opts) => {
      const { action, ...payload } = opts.data
      if (action === 'updateOrderStatus') {
        writes.push(JSON.parse(JSON.stringify(payload)))
        status = 'DELIVERED'
      }
      if (action === 'getOrder' || action === 'updateOrderStatus') {
        return { statusCode: 200, data: { success: true, data: raw() } }
      }
    }
    await c.start()
    const order = c.page('order'); order.onLoad(query); await order.onShow()
    Object.assign(c.wx, {
      showLoading() {}, hideLoading() {},
      showActionSheet: opts => opts.success({ tapIndex: 0 }),
      showModal: opts => opts.success({ confirm: true }),
      chooseMedia: async opts => {
        c.app.onHide(); order.onHide()
        c.app.onShow(entry); await order.onShow()
        opts.success({ tempFiles: [{ tempFilePath: '/tmp/photo.jpg' }] })
      },
      getImageInfo: opts => opts.success({ width: 1200, height: 800 }),
      compressImage: opts => opts.success({ tempFilePath: '/tmp/small.jpg' }),
      getFileSystemManager: () => ({ readFile: opts => opts.success({ data: '/9j/4ABr' }) })
    })
    try {
      await order.updateStatus({ currentTarget: { dataset: { status: 'DELIVERED' } } })
      assert.deepEqual(writes, [{ orderId: 'cr_order', status: 'DELIVERED', deliveryPhotoBase64: '/9j/4ABr' }])
      assert.equal(order.data.order.hasDeliveryPhoto, true)
      assert.equal(c.app.globalData.backendEntryError, undefined)
    } finally { order.onUnload(); c.app.onHide() }
  }
})

test('普通页面恢复不误判旧库，图片等待启动并仍使用原云存储', async () => {
  const c = client(); let release, uploaded
  c.wx.cloud.init = () => new Promise(resolve => { release = resolve })
  c.wx.cloud.uploadFile = async opts => { uploaded = opts; return { fileID: 'cloud://original/image' } }
  c.app.onLaunch({ path: 'pages/profile/index', scene: 1007 })
  const image = c.api.uploadProductImage('/tmp/product.png')
  await tick(); assert.equal(uploaded, undefined)
  release(); assert.equal(await image, 'cloud://original/image')
  assert.equal(uploaded.config.env, 'smooth-kiwi-d3gjwm74v84784b65')
  assert.equal(c.app.globalData.backendEntryError, undefined)
  c.app.onShow({ path: 'pages/admin/index', scene: 1007 })
  assert.equal(c.app.globalData.backendEntryError, undefined)
})

test('搜索店铺进入 Java 详情可加载分类与价格，空店铺也可进入', async () => {
    for (const products of [[{ _id: 'product', name: '薯片', category: '零食', price: 350, stock: 3 }], []]) {
      const c = client(); await c.start()
      c.calls.length = 0; c.actions.length = 0
      const store = { _id: 'store', name: '测试小店', isOpen: true, minimumOrder: 500, deliveryFee: 0 }
      c.hook = (kind, opts) => {
        let data
        if (opts.data.action === 'listStores') data = [store]
        else if (opts.data.action === 'getStore') {
          assert.equal(opts.data.storeId, store._id)
          data = { store, products }
        } else return
        return { statusCode: 200, data: { success: true, data } }
      }
      const home = c.page('home'); home.onInput({ detail: { value: '测试小店' } }); await home.onSearch()
      home.openStore({ currentTarget: { dataset: { id: home.data.stores[0]._id } } })
      assert.deepEqual(c.actions.at(-1), ['navigateTo', '/pages/store/index?id=store'])
      const detail = c.page('store'); detail.onLoad({ id: 'store' }); await tick()
      assert.equal(detail.data.loadError, '')
      assert.equal(detail.data.loading, false)
      assert.equal(detail.data.store._id, store._id)
      assert.equal(detail.data.store.name, store.name)
      assert.equal(detail.data.store.minimumOrderText, '5.00')
      assert.equal(detail.data.store.deliveryFeeText, '免配送费')
      assert.deepEqual(c.actions.at(-1), ['title', store.name])
      assert.equal(detail.data.displayProducts.length, products.length)
      assert.deepEqual(Array.from(detail.data.categories), products.length ? ['全部', '零食'] : ['全部'])
      if (products.length) {
        assert.equal(detail.data.displayProducts[0].priceText, '3.50')
        detail.selectCategory({ currentTarget: { dataset: { category: '零食' } } })
        assert.equal(detail.data.displayProducts[0]._id, 'product')
      }
      assert.equal(c.actions.some(action => action[0] === 'toast'), false)
      assert.equal(c.calls.filter(call => call.opts.data.action === 'getStore').length, 1)
      assert.ok(c.calls.every(call => call.kind === 'container'))
    }
})

test('店铺不可访问时保留后端错误，不自动跨库查询', async () => {
  const c = client(); await c.start(); c.calls.length = 0
  c.hook = (kind, opts) => opts.data.action === 'getStore'
    ? { statusCode: 200, data: { success: false, message: '店铺不存在或已暂停' } } : undefined
  const detail = c.page('store'); detail.onLoad({ id: 'missing' }); await tick()
  assert.equal(detail.data.loading, false)
  assert.equal(detail.data.store, null)
  assert.equal(detail.data.loadError, '店铺不存在或已暂停')
  assert.deepEqual(c.actions.at(-1), ['toast', '店铺不存在或已暂停'])
  assert.equal(c.calls.length, 1)
  assert.equal(c.calls[0].kind, 'container')
})

test('未读数失败不隐藏当前业务管理员身份', async () => {
  const c = client(); await c.start()
  c.hook = (kind, opts) => {
    if (opts.data.action === 'getUnreadNotificationCount') throw new Error('未读数失败')
  }
  const profile = c.page('profile'); await profile.loadData(); await tick()
  assert.equal(profile.data.identity.platformRole, 'SUPER_ADMIN')
  assert.equal(profile.data.unreadCount, 0)
  assert.equal(profile.data.backendLabel, '云托管 · Java')
})


test('启动时网关 HTML 503 仍展示 HTTP 状态，不转换成 JSON 格式错误或重试', async () => {
  const c = client()
  c.hook = kind => kind === 'container' ? { statusCode: 503, data: '<html>nginx upstream error</html>' } : undefined
  await assert.rejects(c.start(), { statusCode: 503, message: '云托管请求失败：HTTP 503' })
  await tick()
  assert.match(c.modals.at(-1).content, /HTTP 503/)
  assert.doesNotMatch(c.modals.at(-1).content, /格式不正确|nginx upstream error/)
  assert.equal(c.calls.length, 1)
})

test('云托管 HTTP 200 但正文不是业务 JSON，单独报格式问题', async () => {
  app.globalData.backendProvider = 'cloudrun'
  for (const data of ['<html>首页</html>', '{"status":"UP"}']) {
    wx.cloud.callContainer = async () => ({ statusCode: 200, data })
    await assert.rejects(api.request('listStores'), /格式不正确.*HTTP 200/)
  }
})


test('Java 搜店、营业开关和商品上下架使用 Java 接口字段', async () => {
  app.globalData.backendProvider = 'cloudrun'
  await api.request('listStores', { query: '文武' })
  assert.equal(calls.at(-1)[1].data.keyword, '文武')
  await api.request('setStoreOpen', { storeId: 's', isOpen: false })
  assert.deepEqual(calls.at(-1)[1].data.store, { id: 's', open: false })
  await api.request('toggleProduct', { productId: 'p', status: 'OFF', version: 0 })
  assert.deepEqual(calls.at(-1)[1].data, { action: 'toggleProduct', product: { id: 'p', status: 'OFF', version: 0 } })
  const before = calls.length
  await assert.rejects(api.request('toggleProduct', { productId: 'p', status: 'ON' }), /商品版本缺失/)
  assert.equal(calls.length, before)
})
