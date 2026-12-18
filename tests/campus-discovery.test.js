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
    navigateTo: ({ url }) => navigations.push(url), stopPullDownRefresh() {},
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
    if (action === 'listStores') return [{ _id: 'shop', campusId: data.campusId || b._id }]
    if (action === 'listNearbyAvailableStores') return [{ _id: 'open-shop', campusId: b._id, name: '营业中的店铺' }]
    if (action === 'getMyIdentity') return {}
    throw new Error(`Unexpected action ${action}`)
  }
  const file = require.resolve(`../miniprogram/pages/${name}/index`)
  const real = createRequire(file)
  const driver = enableLocation ? locationDriver(wx) : { included: false, available: () => false }
  const nearbyFile = require.resolve('../miniprogram/utils/nearby-visit')
  const nearbyModule = { exports: {} }
  vm.runInNewContext(fs.readFileSync(nearbyFile, 'utf8'), { module: nearbyModule, Date: { now: () => now }, require: id => ({
    './api': { request }, './backend': { provider: () => 'cloudrun' }, './campus-location': driver
  }[id] || createRequire(nearbyFile)(id)) })
  const newVisit = options => { visit?.stop(); visit = nearbyModule.exports.startNearbyVisit({}, options); return visit }
  const scoped = id => ({
    '../../utils/api': { request }, '../../utils/backend': { cacheKey: name => `${name}:test`, provider: () => 'cloudrun', recordLinkError: () => '', settings: () => ({}) },
    '../../utils/notifications': { refreshUnreadBadge() {} },
    '../../utils/campus-location': driver, '../../utils/nearby-visit': nearbyModule.exports,
    '../../utils/campus-map-picker': includeMapPicker ? locationDriver(wx, 'campus-map-picker') : { included: false, available: () => false }
  }[id] || real(id))
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    wx, require: scoped, getApp: () => ({ nearbyVisit: visit, refreshNearbyVisit: newVisit }), Page: value => { page = value }, Date: { now: () => now },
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
  return { appShow: newVisit,
    appHide() { visit?.stop(); visit = null }, page, calls, storage, toasts, navigations, sheet: () => actionSheet, modal: () => modal, locationCalls: () => locationCalls, advanceTime }
}

test('3 公里边界内按距离排序，超距或无坐标的校区不可选', () => {
  const degrees = km => km * 180 / (6371 * Math.PI)
  const justInside = { ...a, _id: 'edge-in', latitude: degrees(2.999) }
  const justOutside = { ...a, _id: 'edge-out', latitude: degrees(3.001) }
  assert.deepEqual(nearbyCampuses({ latitude: 0, longitude: 120 }, [justOutside, c, justInside]).map(item => item._id), ['edge-in'])
  assert.deepEqual(nearbyCampuses(point, [a, c, remote, b]).map(item => item._id), [b._id, a._id])
  assert.equal(nearbyCampuses({ latitude: null, longitude: 120 }, [a]).length, 0)
})

test('唯一校区也不自动选，只有核验内的点击才触发校区店铺查询', async () => {
  const h = mount('home', { rows: [a, c, remote], enableLocation: true, nearbyEnabled: true })
  h.appShow(); await h.page.onShow()
  assert.deepEqual(plain(h.page.data.campusChoices.map(item => item._id)), [a._id])
  assert.equal(h.page.data.campusId, '')
  assert.equal(h.calls.some(([action]) => action === 'listStores'), false)
  await h.page.toggleCampusMenu()
  for (const id of ['', remote._id, c._id]) await h.page.changeCampus(tapCampus(id))
  assert.equal(h.storage.has(key), false)
  await h.page.changeCampus(tapCampus(a._id))
  assert.equal(h.page.data.campusId, a._id)
  assert.equal(h.page.data.campusMenuOpen, false)
  assert.deepEqual(h.storage.get(key), { campusId: a._id })
  assert.deepEqual(h.calls.at(-1), ['listStores', { campusId: a._id }])
  assert.equal(h.page.data.stores[0].campusId, a._id)
})

test('每次回前台重新查：从 A 移到 B 或无校区区域不保留 A，回到 A 恢复偏好', async () => {
  let current = point
  const storage = new Map([[key, { campusId: b._id }]])
  const h = mount('home', { rows: [b, remote], storage, enableLocation: true, nearbyEnabled: true,
    locate: ({ success }) => success(current) })
  const resume = () => { h.appShow(); return h.page.onShow() }
  const hide = () => { h.page.onHide(); h.appHide() }
  await resume()
  assert.equal(h.page.data.campusId, b._id)
  assert.equal(h.page.data.stores[0].campusId, b._id)
  current = { latitude: remote.latitude, longitude: remote.longitude }
  hide(); const arriving = resume()
  assert.equal(h.page.data.campusId, '')
  assert.deepEqual(plain(h.page.data.stores), [])
  await arriving
  assert.equal(h.page.data.missingLastCampus, true)
  assert.deepEqual(plain(h.page.data.campusChoices.map(item => item._id)), [remote._id])
  assert.equal(h.page.data.campusId, '')
  current = { latitude: 31, longitude: 120 }
  hide(); await resume()
  assert.equal(h.page.data.campusState, 'empty')
  assert.deepEqual(plain(h.page.data.campusChoices), [])
  assert.equal(h.page.data.nearbyStores.length, 0)
  assert.deepEqual(storage.get(key), { campusId: b._id })
  current = point
  hide(); await resume()
  assert.equal(h.page.data.campusId, b._id)
  assert.equal(h.locationCalls(), 4)
  assert.equal(h.calls.filter(([action]) => action === 'listStores').length, 2)
  assert.equal(h.modal(), undefined)
})

test('打开下拉时立即失效，重新定位期间拒绝旧选项和旧卡片，迟到的旧查询不能复活', async () => {
  let locateCalls = 0, completeLookup, releaseStores
  const h = mount('home', { rows: [b, remote], enableLocation: true, nearbyEnabled: true,
    storage: new Map([[key, { campusId: b._id }]]), locate: request => {
      if (++locateCalls === 1) request.success(point)
      else completeLookup = request
    }, custom: (action, params) => {
      if (action === 'listStores' && params.campusId === b._id) return new Promise(resolve => { releaseStores = resolve })
    } })
  h.appShow(); const first = h.page.onShow(); await settle()
  assert.equal(h.page.data.campusId, b._id)
  const checking = h.page.toggleCampusMenu()
  assert.equal(h.page.data.campusState, 'checking')
  assert.equal(h.page.data.campusId, '')
  assert.deepEqual(plain(h.page.data.campusChoices), [])
  h.page.openStore({ currentTarget: { dataset: { id: 'open-shop', nearby: 'yes' } } })
  await h.page.changeCampus(tapCampus(b._id))
  assert.equal(h.navigations.length, 0)
  await settle()
  releaseStores([{ _id: 'stale', campusId: b._id }]); await first
  assert.deepEqual(plain(h.page.data.stores), [])
  completeLookup.success({ latitude: remote.latitude, longitude: remote.longitude })
  await checking
  assert.deepEqual(plain(h.page.data.campusChoices.map(item => item._id)), [remote._id])
  assert.equal(h.page.data.campusId, '')
  assert.equal(h.page.data.campusMenuOpen, true)
})

test('校区资格独立于推荐结果：推荐慢、打烊售罄或失败都不误清可浏览校区', async () => {
  for (const fail of [false, true]) {
    let finish
    const h = mount('home', { rows: [b], enableLocation: true, nearbyEnabled: true,
      storage: new Map([[key, { campusId: b._id }]]), custom: action => {
        if (action === 'listNearbyAvailableStores') return new Promise((resolve, reject) => {
          finish = () => fail ? reject(new Error('暂时不可用')) : resolve([])
        })
      } })
    h.appShow(); await h.page.onShow()
    assert.equal(h.page.data.campusId, b._id)
    assert.equal(h.page.data.stores[0].campusId, b._id)
    assert.equal(h.page.data.nearbyState, 'checking')
    finish(); await settle()
    assert.deepEqual(plain(h.page.data.campusChoices.map(item => item._id)), [b._id])
    assert.equal(h.page.data.nearbyState, fail ? 'error' : 'empty')
    assert.deepEqual(h.calls.find(([action]) => action === 'listNearbyAvailableStores'),
      ['listNearbyAvailableStores', { campusIds: [b._id] }])
  }
})

test('未授权、获取失败、入口关闭或没有校区均只能搜店，禁止无筛选查询', async () => {
  for (const [options, state, locationCalls] of [
    [{ locationGranted: false }, 'permission', 0],
    [{ privacyNeeded: true }, 'permission', 0],
    [{ authorizationApis: false }, 'permission', 0],
    [{ nearbyEnabled: false }, 'off', 0],
    [{ enableLocation: false }, 'unavailable', 0],
    [{ apiSupported: false }, 'unavailable', 0],
    [{ rows: [c] }, 'no-directory', 0],
    [{ rows: [remote] }, 'empty', 1],
    [{ locFail: true }, 'location-error', 1],
    [{ custom: action => action === 'getCampusDiscovery' ? Promise.reject(new Error('目录失败')) : undefined }, 'directory-error', 0]
  ]) {
    const h = mount('home', { rows: [b, remote], enableLocation: true, nearbyEnabled: true,
      storage: new Map([[key, { campusId: b._id }]]), ...options })
    h.appShow(); await h.page.onShow()
    assert.equal(h.locationCalls(), locationCalls)
    assert.equal(h.page.data.campusState, state)
    assert.equal(h.page.data.campusId, '')
    assert.deepEqual(plain(h.page.data.campusChoices), [])
    assert.deepEqual(h.storage.get(key), { campusId: b._id })
    assert.equal(h.calls.some(([action]) => action === 'listStores' || action === 'listCampuses'), false)
    assert.deepEqual(h.toasts, [])
    h.page.onInput({ detail: { value: '外校店铺' } }); await h.page.onSearch()
    assert.deepEqual(h.calls.at(-1), ['listStores', { query: '外校店铺' }])
    h.page.openStore({ currentTarget: { dataset: { id: 'shop' } } })
    assert.deepEqual(h.navigations, ['/pages/store/index?id=shop'])
    await h.page.clearSearch()
    assert.equal(h.page.data.stores.length, 0)
  }
})

test('首次只有手动入口才获取未授权定位；分享直达不依赖附近资格', async () => {
  const h = mount('home', { enableLocation: true, nearbyEnabled: true, locationGranted: false })
  h.page.onLoad({ storeId: 'shop from link' })
  assert.deepEqual(h.navigations, ['/pages/store/index?id=shop%20from%20link'])
  h.appShow(); await h.page.onShow()
  assert.equal(h.locationCalls(), 0)
  await h.page.findNearby({ currentTarget: { dataset: { menu: 'yes' } } })
  assert.equal(h.locationCalls(), 1)
  assert.equal(h.page.data.campusMenuOpen, true)
  assert.equal(h.page.data.campusChoices.length, 2)
})

test('位置过期清空资格和展示，不抹掉偏好；重新拉取才恢复', async () => {
  const h = mount('home', { rows: [b], enableLocation: true, nearbyEnabled: true,
    storage: new Map([[key, { campusId: b._id }]]) })
  h.appShow(); await h.page.onShow(); await settle()
  h.advanceTime(10 * 60 * 1000)
  assert.equal(h.page.data.campusState, 'expired')
  assert.equal(h.page.data.campusId, '')
  assert.equal(h.page.data.stores.length, 0)
  assert.equal(h.page.data.nearbyStores.length, 0)
  assert.deepEqual(h.storage.get(key), { campusId: b._id })
  await h.page.onPullDownRefresh()
  assert.equal(h.page.data.campusId, b._id)
  assert.equal(h.locationCalls(), 2)
})

test('已在后台的定位结果不能查店或者填充校园，从后台返回仍能独立搜店', async () => {
  let completeLookup
  const h = mount('home', { enableLocation: true, nearbyEnabled: true, locate: request => { completeLookup = request } })
  const first = h.appShow(); const opening = h.page.onShow(); await settle()
  h.page.onHide(); h.appHide()
  completeLookup.success(point)
  await opening
  assert.equal(await first.campuses, null)
  assert.equal(h.calls.some(([action]) => action === 'listNearbyAvailableStores'), false)
  h.appShow(); const resuming = h.page.onShow(); await settle()
  h.page.onInput({ detail: { value: '同学的店' } }); await h.page.onSearch()
  assert.equal(h.page.data.stores[0]._id, 'shop')
  completeLookup.success({ latitude: 31, longitude: 120 }); await resuming
  assert.equal(h.page.data.campusId, '')
  assert.equal(h.page.data.campusState, 'empty')
  assert.equal(h.page.data.searched, true)
  assert.equal(h.page.data.stores[0]._id, 'shop')
})

test('切换运营开关后旧结果不得覆盖，前台刷新检测到关闭不继续定位', async () => {
  let enabled = true, finish
  const h = mount('home', { enableLocation: true, nearbyEnabled: true,
    storage: new Map([[key, { campusId: b._id }]]), locate: request => { finish = request }, custom: (action, data) => {
      if (action === 'getCampusDiscovery') return { campuses: [b], nearbyEnabled: enabled }
    } })
  h.appShow(); const old = h.page.onShow(); await settle()
  assert.equal(h.locationCalls(), 1)
  enabled = false
  await h.page.onPullDownRefresh()
  finish.success(point); await old
  assert.equal(h.page.data.campusState, 'off')
  assert.equal(h.page.data.campusId, '')
  assert.equal(h.page.data.stores.length, 0)
  assert.equal(h.locationCalls(), 1)
  assert.equal(h.calls.some(([action]) => action === 'listNearbyAvailableStores'), false)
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
