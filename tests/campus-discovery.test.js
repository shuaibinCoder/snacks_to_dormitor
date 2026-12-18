const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { execFileSync } = require('node:child_process')
const { nearbyCampuses } = require('../miniprogram/utils/campus')

const a = { _id: 'east', schoolName: '测试大学', campusName: '东校区', latitude: 30.01, longitude: 120 }
const b = { _id: 'main', schoolName: '测试大学', campusName: '本部', latitude: 30, longitude: 120 }
const c = { _id: 'manual', schoolName: '另一大学', campusName: '本部', latitude: null, longitude: null }
const remote = { _id: 'far', schoolName: '远处大学', campusName: '西校区', latitude: 30.04, longitude: 120 }
const point = { latitude: 30, longitude: 120 }
const key = 'snacks_home_campus:test'
const settle = () => new Promise(resolve => setImmediate(resolve))
const select = index => ({ detail: { value: String(index) } })
const tapCampus = id => ({ currentTarget: { dataset: { id } } })
const setNearby = value => ({ detail: { value } })

const plain = value => JSON.parse(JSON.stringify(value))
function locationDriver(wx, driver = 'campus-location') {
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(require.resolve(`../tools/${driver}.enabled`), 'utf8'), { wx, module })
  return module.exports
}
function mount(name, { rows = [a, b], custom, storage = new Map(), enableLocation = false, nearbyEnabled = false, apiSupported = true, locFail = false, locate, chooseLocation, includeMapPicker = false,
  locationGranted = true, privacyNeeded = false, authorizationApis = true } = {}) {
  const calls = [], toasts = [], navigations = []
  const timers = new Map()
  let page, visit, actionSheet, modal, locationCalls = 0, now = 0, timerId = 0
  const wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, plain(value)),
    showToast: options => toasts.push(options.title), showActionSheet: options => { actionSheet = options },
    showModal: options => { modal = options },
    showLoading() {}, hideLoading() {}, setNavigationBarTitle() {},
    getSetting: ({ success }) => success({ authSetting: { 'scope.userFuzzyLocation': locationGranted } }),
    getPrivacySetting: ({ success }) => success({ needAuthorization: privacyNeeded }),
    navigateTo: ({ url }) => navigations.push(url),
    getFuzzyLocation: ({ type, success, fail }) => {
      locationCalls++
      assert.equal(type, 'gcj02')
      if (locate) locate({ success, fail })
      else if (locFail) fail({ errMsg: 'permission denied' })
      else success(point)
    }
  }
  if (!apiSupported) delete wx.getFuzzyLocation
  if (!authorizationApis) delete wx.getPrivacySetting
  if (chooseLocation) wx.chooseLocation = chooseLocation
  async function request(action, data = {}) {
    calls.push([action, plain(data)])
    if (custom) {
      const result = custom(action, data)
      if (result !== undefined) return result
    }
    if (action === 'getCampusDiscovery') return { campuses: rows, nearbyEnabled }
    if (action === 'listCampuses') return rows
    if (action === 'listStores') return [{ _id: 'shop', campusId: b._id }]
    if (action === 'listNearbyAvailableStores') return [{ _id: 'open-shop', campusId: b._id, name: '营业中的店铺' }]
    if (action === 'getMyIdentity') return {}
    throw new Error(`Unexpected action ${action}`)
  }
  const file = require.resolve(`../miniprogram/pages/${name}/index`)
  const real = createRequire(file)
  const driver = enableLocation ? locationDriver(wx) : { included: false, available: () => false }
  const nearbyFile = require.resolve('../miniprogram/utils/nearby-visit')
  const nearbyModule = { exports: {} }
  vm.runInNewContext(fs.readFileSync(nearbyFile, 'utf8'), { module: nearbyModule, require: id => ({
    './api': { request }, './backend': { provider: () => 'cloudrun' }, './campus-location': driver
  }[id] || createRequire(nearbyFile)(id)) })
  const scoped = id => ({
    '../../utils/api': { request }, '../../utils/backend': { cacheKey: name => `${name}:test`, provider: () => 'cloudrun' },
    '../../utils/notifications': { refreshUnreadBadge() {} },
    '../../utils/campus-location': driver, '../../utils/nearby-visit': nearbyModule.exports,
    '../../utils/campus-map-picker': includeMapPicker ? locationDriver(wx, 'campus-map-picker') : { included: false, available: () => false }
  }[id] || real(id))
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    wx, require: scoped, getApp: () => ({ nearbyVisit: visit }), Page: value => { page = value }, Date: { now: () => now },
    setTimeout: (fn, delay) => { timers.set(++timerId, { fn, due: now + delay }); return timerId },
    clearTimeout: id => timers.delete(id)
  }, { filename: file })
  page.setData = patch => Object.entries(patch).forEach(([field, value]) => {
    const [key, subkey] = field.split('.')
    if (subkey) page.data[key][subkey] = value
    else page.data[key] = value
  })
  const advanceTime = elapsed => {
    now += elapsed
    for (const [id, timer] of timers) {
      if (timer.due <= now) { timers.delete(id); timer.fn() }
    }
  }
  return { appShow() { visit?.stop(); visit = nearbyModule.exports.startNearbyVisit(); return visit },
    appHide() { visit?.stop(); visit = null }, page, calls, storage, toasts, navigations, sheet: () => actionSheet, modal: () => modal, locationCalls: () => locationCalls, advanceTime }
}

test('唯一校区默认推荐，全部校区可记住，跨校搜店名，分享不依赖定位', async () => {
  const first = mount('home', { rows: [b] })
  first.page.onLoad({ storeId: 'shop-share' })
  await first.page.refreshHome()
  assert.deepEqual(first.navigations, ['/pages/store/index?id=shop-share'])
  assert.equal(first.page.data.campusId, b._id)
  assert.deepEqual(first.calls.at(-1), ['listStores', { campusId: b._id }])
  assert.equal(first.page.data.stores[0].campusLabel, '测试大学 · 本部')
  assert.equal(first.page.data.showNearby, false)
  first.page.onInput({ detail: { value: ' 跨校零食店 ' } })
  await first.page.onSearch()
  assert.deepEqual(first.calls.at(-1), ['listStores', { query: '跨校零食店' }])
  await first.page.clearSearch()
  assert.deepEqual(first.calls.at(-1), ['listStores', { campusId: b._id }])
  first.page.toggleCampusMenu()
  assert.equal(first.page.data.campusMenuOpen, true)
  await first.page.changeCampus(tapCampus(''))
  assert.equal(first.page.data.campusMenuOpen, false)
  const again = mount('home', { rows: [b], storage: first.storage })
  await again.page.refreshHome()
  assert.equal(again.page.data.campusId, '')
  assert.deepEqual(again.calls.at(-1), ['listStores', {}])
  assert.equal(first.locationCalls(), 0)
})

test('目录不可用时仍加载店铺；慢返回的店铺请求不能覆盖新搜索', async () => {
  let resolveSlow
  const home = mount('home', { custom: (action, data) => {
    if (action === 'getCampusDiscovery' || action === 'listCampuses') return Promise.reject(new Error('目录不可用'))
    if (action === 'listStores' && !data.query) return new Promise(resolve => { resolveSlow = resolve })
  } })
  const refresh = home.page.refreshHome()
  await new Promise(resolve => setImmediate(resolve))
  await home.page.onInput({ detail: { value: '可乐' } })
  await home.page.onSearch()
  resolveSlow([{ _id: 'stale' }])
  await refresh
  assert.equal(home.page.data.stores[0]._id, 'shop')
  assert.equal(home.page.data.showNearby, false)
})

test('3 公里范围含边界以内，按距离排序，不用旧版 5 项上限', () => {
  const degrees = km => km * 180 / (6371 * Math.PI)
  const justInside = { ...a, _id: 'edge-in', latitude: degrees(2.999) }
  const justOutside = { ...a, _id: 'edge-out', latitude: degrees(3.001) }
  assert.deepEqual(nearbyCampuses({ latitude: 0, longitude: 120 }, [justOutside, c, justInside]).map(item => item._id), ['edge-in'])
  assert.deepEqual(nearbyCampuses(point, [a, c, remote, b]).map(item => item._id), [b._id, a._id])
  assert.equal(nearbyCampuses({ latitude: null, longitude: 120 }, [a]).length, 0)
  assert.equal(nearbyCampuses(point, Array.from({ length: 8 }, (_, index) => ({ ...b, _id: String(index) }))).length, 8)
})

test('主动定位后左上角仅展示近校区；确认才记住校区，禁用全部浏览但全站搜索仍可用', async () => {
  const nearby = mount('home', { enableLocation: true, nearbyEnabled: true, rows: [a, c, remote, b] })
  await nearby.page.refreshHome()
  assert.equal(nearby.page.data.showNearby, true)
  assert.equal(nearby.page.data.nearbyRadiusKm, 3)
  assert.equal(nearby.page.data.campusId, '')
  assert.deepEqual(plain(nearby.page.data.campusChoices), [])
  nearby.page.toggleCampusMenu()
  assert.equal(nearby.page.data.campusMenuOpen, true)
  assert.equal(nearby.locationCalls(), 0)
  await nearby.page.findNearby()
  assert.equal(nearby.page.data.campusMenuOpen, true)
  assert.equal(nearby.locationCalls(), 1)
  assert.equal(nearby.sheet(), undefined)
  assert.deepEqual(plain(nearby.page.data.campusChoices.map(item => item._id)), ['main', 'east'])
  assert.deepEqual(Object.keys(nearby.page._nearbyMatch).sort(), ['departedCampusId', 'expiresAt', 'ids'])
  await nearby.page.changeCampus(tapCampus(remote._id))
  await nearby.page.changeCampus(tapCampus(''))
  assert.equal(nearby.page.data.campusId, '')
  assert.deepEqual(nearby.calls, [['getCampusDiscovery', {}], ['listNearbyAvailableStores', { campusIds: ['main', 'east'] }]])
  assert.equal(nearby.storage.has(key), false)
  await nearby.page.changeCampus(tapCampus(a._id))
  assert.equal(nearby.page.data.campusMenuOpen, false)
  assert.equal(nearby.page.data.campusLabel, '测试大学 · 东校区')
  assert.deepEqual(nearby.storage.get(key), { campusId: a._id })
  assert.deepEqual(nearby.calls.at(-1), ['listStores', { campusId: a._id }])
  nearby.page.onInput({ detail: { value: '外校旧店' } })
  await nearby.page.onSearch()
  assert.deepEqual(nearby.calls.at(-1), ['listStores', { query: '外校旧店' }])
})

test('拒绝定位、无近校区或不支持时不退回全部校区；可直接搜店', async () => {
  for (const [options, message] of [
    [{ enableLocation: false }, '附近校区定位暂未开通'],
    [{ enableLocation: true, apiSupported: false }, '当前微信不支持定位'],
    [{ enableLocation: true, rows: [c] }, '暂无可推荐的校区'],
    [{ enableLocation: true, locFail: true }, '暂未获取定位'],
    [{ enableLocation: true, rows: [remote] }, null]
  ]) {
    const home = mount('home', { ...options, nearbyEnabled: true })
    await home.page.refreshHome()
    assert.equal(home.page.data.showNearby, true)
    assert.equal(home.locationCalls(), 0)
    home.page.toggleCampusMenu()
    await home.page.findNearby()
    assert.equal(home.page.data.campusMenuOpen, true)
    assert.equal(home.locationCalls(), options.locFail || !message ? 1 : 0)
    assert.equal(home.sheet(), undefined)
    assert.equal(home.page.data.locating, false)
    assert.equal(home.page.data.nearbyChecked, !message)
    assert.deepEqual(plain(home.page.data.campusChoices), [])
    if (message) assert.ok(home.toasts.at(-1).includes(message))
    else assert.equal(home.toasts.length, 0)
    assert.equal(home.calls.some(([action]) => action === 'listStores'), false)
    home.page.onInput({ detail: { value: '零食铺' } })
    await home.page.onSearch()
    assert.deepEqual(home.calls.at(-1), ['listStores', { query: '零食铺' }])
  }
})

test('附近候选过期、重新打开都不清空上次校区和店铺', async () => {
  const storage = new Map([[key, { campusId: b._id }]])
  const home = mount('home', { storage, enableLocation: true, nearbyEnabled: true })
  await home.page.onShow()
  assert.equal(home.page.data.campusId, b._id)
  assert.equal(home.locationCalls(), 0)
  await home.page.findNearby()
  assert.equal(home.page.data.nearbyChecked, true)
  home.advanceTime(10 * 60 * 1000)
  assert.equal(home.page.data.campusId, b._id)
  assert.equal(home.page.data.nearbyChecked, false)
  assert.equal(home.page.data.stores.length, 1)
  assert.equal(home.page._nearbyMatch, null)
  assert.deepEqual(storage.get(key), { campusId: b._id })
  assert.equal(home.locationCalls(), 1)
  const reopened = mount('home', { storage, enableLocation: true, nearbyEnabled: true })
  await reopened.page.refreshHome()
  assert.equal(reopened.page.data.campusId, b._id)
  assert.deepEqual(reopened.calls, [['getCampusDiscovery', {}], ['listStores', { campusId: b._id }]])
})

test('已授权首开即时查附近可用店、保留上次校区、不传坐标和不阻塞列表', async () => {
  let pendingLocation
  const storage = new Map([[key, { campusId: remote._id }]])
  const h = mount('home', { rows: [remote, b, a], enableLocation: true, nearbyEnabled: true, storage,
    locate: request => { pendingLocation = request } })
  h.appShow()
  await h.page.onShow()
  assert.equal(h.page.data.campusId, remote._id)
  assert.equal(h.page.data.loading, false)
  assert.equal(h.page.data.nearbyState, 'checking')
  pendingLocation.success(point)
  await settle()
  assert.equal(h.page.data.suggestCampusSwitch, true)
  assert.equal(h.page.data.campusMenuOpen, false)
  assert.equal(h.modal(), undefined)
  assert.deepEqual(storage.get(key), { campusId: remote._id })
  assert.deepEqual(h.calls.filter(([action]) => action === 'listNearbyAvailableStores'),
    [['listNearbyAvailableStores', { campusIds: [b._id, a._id] }]])
  assert.equal(h.page.data.nearbyStores[0]._id, 'open-shop')
  await h.page.changeCampus(tapCampus(a._id))
  assert.equal(h.page.data.campusId, a._id)
  assert.equal(h.page.data.suggestCampusSwitch, false)
})

test('每次 App 回到前台都查，不要求专门开关；小程序页面之间切换不重复定位', async () => {
  const h = mount('home', { rows: [remote, a, b], enableLocation: true, nearbyEnabled: true })
  const first = h.appShow()
  await first.result
  assert.equal(h.locationCalls(), 1) // 不依赖先打开找店页
  await h.page.onShow()
  h.page.onHide()
  await h.page.onShow()
  assert.equal(h.locationCalls(), 1)
  h.page.onHide(); h.appHide()
  const second = h.appShow()
  await h.page.onShow(); await second.result; await settle()
  assert.equal(h.locationCalls(), 2)
  assert.equal(h.page.data.nearbyState, 'ready')
})

test('未授权、隐私未确认、运营关闭不主动取定位，位置或接口失败不冒充无店', async () => {
  for (const [options, state, expected] of [
    [{ locationGranted: false }, 'permission', 0], [{ privacyNeeded: true }, 'permission', 0],
    [{ authorizationApis: false }, 'permission', 0], [{ nearbyEnabled: false }, 'off', 0],
    [{ rows: [c] }, 'no-directory', 0], [{ locFail: true }, 'error', 1],
    [{ rows: [remote] }, 'empty', 1],
    [{ custom: action => action === 'listNearbyAvailableStores' ? Promise.reject(new Error('网络错误')) : undefined }, 'error', 1]
  ]) {
    const h = mount('home', { rows: [a, remote], enableLocation: true, nearbyEnabled: true,
      storage: new Map([[key, { campusId: remote._id }]]), ...options })
    const visit = h.appShow()
    await h.page.onShow()
    assert.equal((await visit.result).state, state)
    assert.equal(h.locationCalls(), expected)
    assert.deepEqual(h.storage.get(key), { campusId: remote._id })
    if (state !== 'no-directory') assert.equal(h.page.data.campusId, remote._id)
    assert.deepEqual(h.toasts, [])
    assert.equal(h.modal(), undefined)
  }
})

test('切到微信后台立即作废未完成的模糊定位，不用过时位置向服务端查店', async () => {
  let pendingLocation
  const h = mount('home', { rows: [remote, a], enableLocation: true, nearbyEnabled: true,
    storage: new Map([[key, { campusId: remote._id }]]), locate: request => { pendingLocation = request } })
  const visit = h.appShow()
  await h.page.onShow(); await settle()
  h.page.onHide(); h.appHide()
  pendingLocation.success(point)
  assert.equal(await visit.result, null)
  assert.equal(h.page.data.suggestCampusSwitch, false)
  assert.equal(h.calls.some(([action]) => action === 'listNearbyAvailableStores'), false)
})

test('上次校区从公开目录下线后，提示重新选择而不随机跳到其他校区', async () => {
  for (const nearbyEnabled of [true, false]) {
    let rows = [remote, a]
    const home = mount('home', { rows, enableLocation: true, nearbyEnabled,
      storage: new Map([[key, { campusId: remote._id }]]),
      custom: action => action === 'getCampusDiscovery' ? { campuses: rows, nearbyEnabled } : undefined })
    await home.page.refreshHome()
    assert.equal(home.page.data.campusId, remote._id)
    rows = [a]
    await home.page.refreshHome()
    assert.equal(home.page.data.missingLastCampus, true)
    assert.equal(home.page.data.campusId, '')
    assert.equal(home.page.data.stores.length, 0)
    assert.equal(home.locationCalls(), 0)
    assert.deepEqual(home.storage.get(key), { campusId: remote._id })
    home.page.onInput({ detail: { value: '新店' } })
    await home.page.onSearch()
    assert.deepEqual(home.calls.at(-1), ['listStores', { query: '新店' }])
  }
})

test('附近模式接口临时失败不放开校区，关闭开关后丢弃在途位置', async () => {
  let enabled = true
  let unavailable = false
  let locationRequest
  const home = mount('home', { rows: [b, remote], enableLocation: true,
    locate: request => { locationRequest = request },
    custom: action => {
      if (action !== 'getCampusDiscovery') return
      if (unavailable) return Promise.reject(new Error('临时失败'))
      return { campuses: [b, remote], nearbyEnabled: enabled }
    }
  })
  await home.page.refreshHome()
  unavailable = true
  await home.page.refreshHome()
  assert.equal(home.page.data.showNearby, true)
  assert.deepEqual(plain(home.page.data.campusChoices), [])
  const pending = home.page.findNearby()
  assert.equal(home.page.data.locating, true)
  unavailable = false
  enabled = false
  await home.page.refreshHome()
  enabled = true
  await home.page.refreshHome()
  locationRequest.success(point)
  await pending
  assert.equal(home.page._nearbyMatch, null)
  assert.equal(home.page.data.locating, false)
  assert.deepEqual(plain(home.page.data.campusChoices), [])
})

test('运营开关关闭或无法读取时隐藏入口，仍可手动选校区', async () => {
  for (const options of [
    { enableLocation: true, nearbyEnabled: false },
    { enableLocation: true, nearbyEnabled: true, custom: action => action === 'getCampusDiscovery' ? Promise.reject(new Error('旧后端')) : undefined }
  ]) {
    const home = mount('home', options)
    await home.page.refreshHome()
    assert.equal(home.page.data.showNearby, false)
    assert.ok(home.page.data.campusChoices.length > 1)
    home.page.toggleCampusMenu()
    assert.equal(home.page.data.campusMenuOpen, true)
    home.page.onHide()
    assert.equal(home.page.data.campusMenuOpen, false)
    await home.page.findNearby()
    assert.equal(home.locationCalls(), 0)
    assert.equal(home.toasts.length, 0)
  }
})

test('首页刷新读取运营开关变化，关闭后不能发起新定位', async () => {
  let nearbyEnabled = false
  const home = mount('home', { enableLocation: true, custom: action => {
    if (action === 'getCampusDiscovery') return { campuses: [b], nearbyEnabled }
  } })
  await home.page.refreshHome()
  assert.equal(home.page.data.showNearby, false)
  nearbyEnabled = true
  await home.page.refreshHome()
  assert.equal(home.page.data.showNearby, true)
  nearbyEnabled = false
  await home.page.refreshHome()
  await home.page.findNearby()
  assert.equal(home.locationCalls(), 0)
  assert.equal(home.page.data.campusId, b._id)
})

test('管理员可预先保存运营开关，失败回滚；普通用户无管理入口', async () => {
  let fail = false
  const admin = mount('admin-campuses', { rows: [b, c], custom: (action, data) => {
    if (action === 'getMyIdentity') return { platformRole: 'PLATFORM_ADMIN' }
    if (action === 'setCampusLocationEnabled') {
      return fail ? Promise.reject(new Error('写入失败')) : { nearbyEnabled: data.nearbyEnabled }
    }
  } })
  await admin.page.loadData()
  assert.equal(admin.page.data.locationIncluded, false)
  assert.equal(admin.page.data.nearbyReadyCount, 1)
  await admin.page.changeNearbyEnabled(setNearby(true))
  assert.equal(admin.page.data.nearbyEnabled, true)
  assert.deepEqual(admin.calls.at(-1), ['setCampusLocationEnabled', { nearbyEnabled: true }])
  fail = true
  await admin.page.changeNearbyEnabled(setNearby(false))
  assert.equal(admin.page.data.nearbyEnabled, true)
  assert.equal(admin.toasts.at(-1), '写入失败')

  const denied = mount('admin-campuses')
  await denied.page.loadData()
  await denied.page.changeNearbyEnabled(setNearby(true))
  assert.deepEqual(denied.calls, [['getMyIdentity', {}]])
})

test('管理员地图选点只填坐标不自动保存，点击保存才提交', async () => {
  let selection
  let count = 0
  const admin = mount('admin-campuses', {
    includeMapPicker: true,
    chooseLocation: options => { count++; selection = options },
    custom: (action, data) => {
      if (action === 'getMyIdentity') return { platformRole: 'SUPER_ADMIN' }
      if (action === 'saveCampus') return data.campus
    }
  })
  await admin.page.loadData()
  admin.page.setData({ form: { _id: 'east', schoolName: '测试大学', campusName: '东校区', latitude: '30.01', longitude: '120' } })
  assert.equal(count, 0)
  const picking = admin.page.chooseMapPoint()
  assert.equal(selection.latitude, 30.01)
  assert.equal(selection.longitude, 120)
  await admin.page.chooseMapPoint()
  await admin.page.saveCampus()
  assert.equal(count, 1)
  assert.equal(admin.calls.some(([action]) => action === 'saveCampus'), false)
  selection.success({ latitude: 30.12345678, longitude: 120.98765432, name: '图书馆', address: '测试大学东校区' })
  await picking
  assert.equal(admin.page.data.pickingMap, false)
  assert.deepEqual(plain(admin.page.data.form), { _id: 'east', schoolName: '测试大学', campusName: '东校区', latitude: '30.123457', longitude: '120.987654' })
  assert.equal(admin.page.data.selectedMapPlace, '图书馆 · 测试大学东校区')
  assert.equal(admin.calls.some(([action]) => action === 'saveCampus'), false)
  await admin.page.saveCampus()
  assert.deepEqual(admin.calls.find(([action]) => action === 'saveCampus')[1], {
    campus: { _id: 'east', schoolName: '测试大学', campusName: '东校区', latitude: '30.123457', longitude: '120.987654' }
  })
  assert.equal(admin.page.data.selectedMapPlace, '')
})

test('地图选点未启用或被拒绝时可手填，取消和无效结果不覆盖已有坐标', async () => {
  for (const [options, expectedToast] of [
    [{}, /尚未启用/],
    [{ includeMapPicker: true }, /不支持/],
    [{ includeMapPicker: true, chooseLocation: ({ fail }) => fail({ errMsg: 'chooseLocation:fail cancel' }) }, null],
    [{ includeMapPicker: true, chooseLocation: ({ fail }) => fail({ errMsg: 'chooseLocation:fail auth deny' }) }, /手动填写/],
    [{ includeMapPicker: true, chooseLocation: ({ success }) => success({ latitude: 120, longitude: 30 }) }, /未获取有效坐标/]
  ]) {
    const admin = mount('admin-campuses', { ...options, custom: action => {
      if (action === 'getMyIdentity') return { platformRole: 'PLATFORM_ADMIN' }
    } })
    await admin.page.loadData()
    admin.page.setData({ 'form.latitude': '30', 'form.longitude': '120' })
    await admin.page.chooseMapPoint()
    assert.equal(admin.page.data.form.latitude, '30')
    assert.equal(admin.page.data.form.longitude, '120')
    assert.equal(admin.page.data.pickingMap, false)
    if (expectedToast) assert.match(admin.toasts.at(-1), expectedToast)
    else assert.equal(admin.toasts.length, 0)
  }
  const student = mount('admin-campuses', { includeMapPicker: true, chooseLocation: () => assert.fail('非管理员不能打开地图') })
  await student.page.loadData()
  await student.page.chooseMapPoint()
})

test('入驻必选校区，旧申请需管理员补选后才发送审核请求', async () => {
  const ap = mount('merchant-apply', { rows: [b], custom: (action, data) => {
    if (action === 'submitMerchantApplication') return { ...data.application, status: 'SUBMITTED' }
  } })
  await ap.page.loadData()
  ap.page.setData({ storeName: '测试店', ownerName: '同学', phone: '13800000000' })
  await ap.page.submit()
  assert.match(ap.toasts.at(-1), /请选择服务校区/)
  assert.equal(ap.page.data.campusChoices[0]._id, '')
  ap.page.changeCampus(select(1))
  await ap.page.submit()
  const submit = ap.calls.find(([action]) => action === 'submitMerchantApplication')
  assert.equal(submit[1].application.campusId, b._id)

  const admin = mount('admin-application', { custom: (action) => {
    if (action === 'getMyIdentity') return { platformRole: 'PLATFORM_ADMIN' }
    if (action === 'getMerchantApplicationDetail') return { application: { status: 'PAID', storeName: '旧店' } }
    if (action === 'approveMerchantApplication') return true
  } })
  await admin.page.loadData()
  admin.page.approve()
  assert.match(admin.toasts.at(-1), /请先确认服务校区/)
  admin.page.chooseLegacyCampus(select(1))
  admin.page.approve()
  assert.match(admin.modal().content, /东校区/)
  await admin.modal().success({ confirm: true })
  assert.equal(admin.calls.find(([action]) => action === 'approveMerchantApplication')[1].campusId, a._id)
})

test('关闭定位的构建不声明也不打包定位 API，打开脚本可配套恢复', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-location-test-'))
  try {
    for (const dir of ['tools', 'miniprogram', 'miniprogram/utils']) fs.mkdirSync(path.join(temp, dir))
    for (const file of ['miniprogram/app.json', 'tools/campus-location.enabled.js', 'tools/set-campus-location.js']) {
      fs.copyFileSync(path.resolve(__dirname, '..', file), path.join(temp, file))
    }
    const app = () => JSON.parse(fs.readFileSync(path.join(temp, 'miniprogram/app.json'), 'utf8'))
    const driver = () => fs.readFileSync(path.join(temp, 'miniprogram/utils/campus-location.js'), 'utf8')
    for (const cmd of ['disable', 'enable', 'enable', 'disable']) {
      execFileSync(process.execPath, [path.join(temp, 'tools/set-campus-location.js'), cmd])
      assert.equal((app().requiredPrivateInfos || []).filter(name => name === 'getFuzzyLocation').length, cmd === 'enable' ? 1 : 0)
      assert.equal(driver().includes('wx.getFuzzyLocation'), cmd === 'enable')
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
})


test('地图选点和首页模糊定位独立打包，共用的权限描述不会被误删', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-map-picker-test-'))
  try {
    for (const dir of ['tools', 'miniprogram', 'miniprogram/utils']) fs.mkdirSync(path.join(temp, dir))
    for (const file of ['miniprogram/app.json', 'miniprogram/utils/campus-location.js', 'tools/campus-location.enabled.js',
      'tools/campus-map-picker.enabled.js', 'tools/set-campus-location.js']) {
      fs.copyFileSync(path.resolve(__dirname, '..', file), path.join(temp, file))
    }
    const app = () => JSON.parse(fs.readFileSync(path.join(temp, 'miniprogram/app.json'), 'utf8'))
    const code = file => fs.readFileSync(path.join(temp, 'miniprogram/utils', file), 'utf8')
    const fuzzyInitiallyEnabled = (app().requiredPrivateInfos || []).includes('getFuzzyLocation')
    for (const [cmd, hasFuzzy, hasMap] of [
      ['disable-map', fuzzyInitiallyEnabled, false],
      ['enable', true, false], ['enable-map', true, true], ['enable-map', true, true],
      ['disable', false, true], ['disable-map', false, false], ['enable', true, false],
      ['enable-map', true, true], ['disable-map', true, false]
    ]) {
      execFileSync(process.execPath, [path.join(temp, 'tools/set-campus-location.js'), cmd])
      assert.equal((app().requiredPrivateInfos || []).filter(name => name === 'getFuzzyLocation').length, Number(hasFuzzy))
      assert.equal((app().requiredPrivateInfos || []).filter(name => name === 'chooseLocation').length, Number(hasMap))
      assert.equal(!!app().permission?.['scope.userLocation']?.desc, hasFuzzy || hasMap)
      if (hasMap) assert.match(app().permission['scope.userLocation'].desc, /管理员/)
      assert.equal(code('campus-location.js').includes('wx.getFuzzyLocation'), hasFuzzy)
      assert.equal(code('campus-map-picker.js').includes('wx.chooseLocation'), hasMap)
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
})
