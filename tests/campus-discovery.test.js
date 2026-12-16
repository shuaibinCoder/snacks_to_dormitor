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
const remote = { _id: 'far', schoolName: '远处大学', campusName: '西校区', latitude: 31, longitude: 120 }
const point = { latitude: 30, longitude: 120 }
const key = 'snacks_home_campus:test'
const select = index => ({ detail: { value: String(index) } })
const tapCampus = id => ({ currentTarget: { dataset: { id } } })
const setNearby = value => ({ detail: { value } })

const plain = value => JSON.parse(JSON.stringify(value))
function locationDriver(wx, driver = 'campus-location') {
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(require.resolve(`../tools/${driver}.enabled`), 'utf8'), { wx, module })
  return module.exports
}
function mount(name, { rows = [a, b], custom, storage = new Map(), enableLocation = false, nearbyEnabled = false, apiSupported = true, locFail = false, chooseLocation, includeMapPicker = false } = {}) {
  const calls = [], toasts = [], navigations = []
  let page, actionSheet, modal, locationCalls = 0
  const wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, plain(value)),
    showToast: options => toasts.push(options.title), showActionSheet: options => { actionSheet = options },
    showModal: options => { modal = options },
    showLoading() {}, hideLoading() {}, setNavigationBarTitle() {},
    navigateTo: ({ url }) => navigations.push(url),
    getFuzzyLocation: ({ type, success, fail }) => {
      locationCalls++
      assert.equal(type, 'gcj02')
      if (locFail) fail({ errMsg: 'permission denied' })
      else success(point)
    }
  }
  if (!apiSupported) delete wx.getFuzzyLocation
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
    if (action === 'getMyIdentity') return {}
    throw new Error(`Unexpected action ${action}`)
  }
  const file = require.resolve(`../miniprogram/pages/${name}/index`)
  const real = createRequire(file)
  const scoped = id => ({
    '../../utils/api': { request }, '../../utils/backend': { cacheKey: name => `${name}:test` },
    '../../utils/notifications': { refreshUnreadBadge() {} },
    '../../utils/campus-location': enableLocation ? locationDriver(wx) : { included: false, available: () => false },
    '../../utils/campus-map-picker': includeMapPicker ? locationDriver(wx, 'campus-map-picker') : { included: false, available: () => false }
  }[id] || real(id))
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { wx, require: scoped, Page: value => { page = value } }, { filename: file })
  page.setData = patch => Object.entries(patch).forEach(([field, value]) => {
    const [key, subkey] = field.split('.')
    if (subkey) page.data[key][subkey] = value
    else page.data[key] = value
  })
  return { page, calls, storage, toasts, navigations, sheet: () => actionSheet, modal: () => modal, locationCalls: () => locationCalls }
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

test('位置推荐只选有坐标且在范围内的校区，先确认再保存校区 ID，坐标不发请求也不写缓存', async () => {
  assert.deepEqual(nearbyCampuses(point, [a, c, remote, b]).map(item => item._id), [b._id, a._id])
  assert.equal(nearbyCampuses({ latitude: null, longitude: 120 }, [a]).length, 0)
  assert.equal(nearbyCampuses(point, Array(8).fill(b)).length, 5)
  const nearby = mount('home', { enableLocation: true, nearbyEnabled: true, rows: [a, c, remote, b] })
  await nearby.page.refreshHome()
  assert.equal(nearby.page.data.showNearby, true)
  nearby.page.toggleCampusMenu()
  assert.equal(nearby.page.data.campusMenuOpen, true)
  assert.equal(nearby.locationCalls(), 0)
  await nearby.page.findNearby()
  assert.equal(nearby.page.data.campusMenuOpen, false)
  assert.equal(nearby.locationCalls(), 1)
  assert.deepEqual(plain(nearby.sheet().itemList), ['测试大学 · 本部', '测试大学 · 东校区'])
  assert.deepEqual(nearby.calls, [['getCampusDiscovery', {}], ['listStores', {}]])
  assert.equal(nearby.storage.size, 0)
  await nearby.sheet().success({ tapIndex: 1 })
  assert.deepEqual(nearby.storage.get(key), { campusId: a._id })
  assert.deepEqual(nearby.calls.at(-1), ['listStores', { campusId: a._id }])
  const denied = mount('home', { enableLocation: true, nearbyEnabled: true, locFail: true })
  await denied.page.refreshHome()
  await denied.page.findNearby()
  assert.match(denied.toasts.at(-1), /手动选校区或搜店/)
  assert.equal(denied.storage.size, 0)
  await denied.page.changeCampus(tapCampus(a._id))
  assert.equal(denied.page.data.campusId, a._id)
})

test('运营开关开启就显示入口；未开通、不支持或无校区时只提示，不取位置', async () => {
  for (const [options, message] of [
    [{ enableLocation: false }, '附近校区定位暂未开通'],
    [{ enableLocation: true, apiSupported: false }, '当前微信暂不支持定位'],
    [{ enableLocation: true, rows: [c] }, '暂无可推荐校区']
  ]) {
    const home = mount('home', { ...options, nearbyEnabled: true })
    await home.page.refreshHome()
    assert.equal(home.page.data.showNearby, true)
    assert.equal(home.locationCalls(), 0)
    home.page.toggleCampusMenu()
    await home.page.findNearby()
    assert.equal(home.page.data.campusMenuOpen, false)
    assert.equal(home.locationCalls(), 0)
    assert.equal(home.sheet(), undefined)
    assert.equal(home.page.data.locating, false)
    assert.ok(home.toasts.at(-1).includes(message))
    assert.ok(home.page.data.campusChoices.length > 1)
    await home.page.changeCampus(tapCampus(home.page.data.campusChoices[1]._id))
    assert.ok(home.page.data.campusId)
  }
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
