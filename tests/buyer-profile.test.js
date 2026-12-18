const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '../miniprogram')
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value))
const picker = value => ({ detail: { value } })
const field = (name, value) => ({ currentTarget: { dataset: { field: name } }, detail: { value } })
const row = id => ({ currentTarget: { dataset: { id } } })
const form = nickname => ({ detail: { value: { nickname } } })

function fixture({ request = async () => ({}), supportsNickname = true, storage = new Map() } = {}) {
  const actions = [], modules = new Map()
  let service = 'java-a'
  const cacheKey = name => `${service}:${name}`
  const config = { useCloud: true, backendProvider: 'cloudrun', cloudRun: { env: 'test', service } }
  const backend = { recordLinkError: () => '', settings: () => config, cacheKey, provider: () => config.backendProvider, ready: async () => {}, label: () => '云托管 · Java', errorDetail: error => error.message }
  const wx = {
    canIUse: key => { assert.equal(key, 'input.type.nickname'); return supportsNickname },
    getStorageSync: key => clone(storage.get(key)), setStorageSync: (key, value) => storage.set(key, clone(value)),
    removeStorageSync: key => storage.delete(key), navigateTo: args => actions.push(args.url), navigateBack: () => actions.push('back'),
    setNavigationBarTitle() {}, showModal: args => { actions.push(args.title); return args.success({ confirm: true }) }, showToast: args => actions.push(args.title)
  }
  const overrides = { 'utils/backend.js': backend, 'utils/api.js': {
    request, getProfile: () => { throw new Error('昵称不能读取订单联系人') }
  }, 'utils/notifications.js': { refreshUnreadBadge() {} } }
  function load(file) {
    const name = path.relative(root, file)
    if (overrides[name]) return overrides[name]
    if (modules.has(file)) return modules.get(file)
    const module = { exports: {} }
    const setup = definition => {
      const page = { ...definition, ...definition.methods }
      page.setData = patch => Object.assign(page.data, clone(patch))
      module.exports = page
    }
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { wx, module, require: dep => load(path.resolve(path.dirname(file), `${dep}.js`)), Page: setup, Component: setup })
    modules.set(file, module.exports)
    return module.exports
  }
  return { storage, actions, cacheKey, config, switchService: next => { service = next; config.cloudRun.service = next }, load: file => load(path.join(root, `${file}.js`)) }
}

const campuses = [{ _id: 'east', schoolName: '测试大学', campusName: '东校区' }, { _id: 'west', schoolName: '测试大学', campusName: '西校区' }]
const directory = id => ({ campusId: id, buildings: [{ _id: `${id}-1`, name: '1号楼' }] })
const address = id => ({ id: `${id}-address`, deliveryCampusId: id, deliveryBuildingId: `${id}-1`, label: `${id} · 1号楼`,
  location: '3 楼大厅', contactName: '收货同学', phone: '13800000000' })

function server() {
  const requests = []
  let profile, book = { defaultId: '', addresses: [] }
  const defaultNickname = '奶盖小熊'
  const request = async (action, input = {}) => {
    requests.push([action, clone(input)])
    if (action === 'getBuyerProfile') {
      if (!profile) profile = { nickname: input.legacyProfile?.nickname || defaultNickname, seen: !!input.legacyProfile?.welcomeSeen }
      const showWelcome = !!input.claimWelcome && !profile.seen
      if (showWelcome) profile.seen = true
      return { nickname: profile.nickname, defaultNickname, showWelcome }
    }
    if (action === 'saveBuyerNickname') {
      profile = { nickname: input.nickname.trim() || defaultNickname, seen: true }
      return { nickname: profile.nickname }
    }
    if (action === 'suggestBuyerNickname') return { nickname: '半糖小企鹅' }
    if (action === 'listBuyerAddresses') return clone(book)
    if (action === 'saveBuyerAddress') {
      if (!/^1\d{10}$/.test(input.address.phone)) throw new Error('请输入正确手机号')
      const id = input.addressId || `remote-${book.addresses.length + 1}`
      const next = { ...input.address, id, label: '示例大学 · 东校区 · 1号楼' }
      book.addresses = [...book.addresses.filter(item => item.id !== id), next]
      if (!book.defaultId) book.defaultId = id
      return clone(next)
    }
    if (action === 'setDefaultBuyerAddress') {
      book.defaultId = input.addressId
      return clone(book)
    }
    if (action === 'deleteBuyerAddress') {
      book.addresses = book.addresses.filter(item => input.addressId !== item.id)
      if (input.addressId === book.defaultId) book.defaultId = book.addresses[0]?.id || ''
      return clone(book)
    }
    if (action === 'listCampuses') { assert.equal(input.scope, 'directory'); return campuses }
    if (action === 'listCampusBuildings') return directory(input.campusId)
    if (action === 'getMyIdentity') return { platformRole: null }
    if (action === 'getUnreadNotificationCount') return { total: 0 }
    throw new Error(`Unknown action ${action}`)
  }
  return { request, requests, book: () => clone(book) }
}

test('默认昵称和首次引导状态由服务端保存，换设备无本机数据也一致', async () => {
  const { request, requests } = server()
  const first = fixture({ request })
  const welcome = first.load('components/nickname-welcome/index')
  await welcome.refresh()
  assert.equal(welcome.data.visible, true)
  assert.equal(welcome.data.nickname, '奶盖小熊')
  assert.deepEqual(first.actions, [])
  assert.equal(first.storage.size, 0)
  const next = fixture({ request })
  const visitor = next.load('components/nickname-welcome/index')
  await visitor.refresh()
  assert.equal(visitor.data.nickname, welcome.data.nickname)
  assert.equal(visitor.data.visible, false)
  welcome.useDefault()
  assert.equal(welcome.data.visible, false)
  assert.equal(requests.length, 2)
})

test('保留首先到达的旧昵称，成功后清理旧存储，已保存的云端昵称不被另一设备覆盖', async () => {
  const { request } = server()
  const key = 'snacks_buyer_nickname'
  const storage = new Map([[key, { nickname: '我的旧昵称', completed: true }]])
  const f = fixture({ request, storage })
  const api = f.load('utils/buyer-account')
  assert.equal((await api.getBuyerProfile(true)).nickname, '我的旧昵称')
  assert.equal(storage.has(key), false)
  await api.saveBuyerNickname('云端新昵称')
  assert.equal(storage.size, 0)
  const other = fixture({ request, storage: new Map([[key, { nickname: '另一设备的旧名' }]]) })
  assert.equal((await other.load('utils/buyer-account').getBuyerProfile(true)).nickname, '云端新昵称')
  assert.equal(other.storage.size, 0)
  const offline = fixture({ request: async () => { throw new Error('网络失败') }, storage: new Map([[key, { nickname: '未迁移昵称' }]]) })
  await assert.rejects(offline.load('utils/buyer-account').getBuyerProfile(), /网络失败/)
  assert.equal(offline.storage.has(key), true)
})

test('微信昵称入口仍用原生表单，校验失败不请求保存，保存后个人中心走服务端刷新', async () => {
  const { request, requests } = server()
  const f = fixture({ request })
  const editor = f.load('pages/nickname/index')
  await editor.onLoad({ welcome: '1' })
  editor.useWechatNickname()
  assert.equal(editor.data.focusing, true)
  assert.equal(editor.data.wechatMode, true)
  editor.onNicknameReview({ detail: { passed: false } })
  await editor.submitWechat(form(''))
  assert.ok(!requests.some(([action]) => action === 'saveBuyerNickname'))
  assert.match(editor.data.error, /微信校验/)
  editor.onInput({ detail: { value: '未通过的草稿' } })
  await editor.submitWechat(form('  一只小松鼠  '))
  const profile = f.load('pages/profile/index')
  await profile.onShow()
  assert.equal(profile.data.nickname, '一只小松鼠')
  assert.equal(f.storage.size, 0)
})

test('不支持微信昵称也可手填、向后端换建议，留空恢复分配的昵称', async () => {
  const { request } = server()
  const f = fixture({ request, supportsNickname: false })
  const editor = f.load('pages/nickname/index')
  await editor.onLoad()
  editor.useWechatNickname()
  assert.equal(editor.data.wechatMode, false)
  await editor.changeDefault()
  assert.equal(editor.data.draft, '半糖小企鹅')
  editor.onInput({ detail: { value: ' ' } })
  await editor.submitManual()
  assert.equal((await f.load('utils/buyer-account').getBuyerProfile()).nickname, '奶盖小熊')
})

test('旧地址仅确认导入后上传，云端默认不覆盖，另一设备能看到新增项', async () => {
  const remote = server()
  const f = fixture({ request: remote.request })
  const key = f.cacheKey('snacks_checkout_dorm_address')
  f.storage.set(key, { ...address('east'), contactName: '不同订单的联系人' })
  const account = f.load('utils/buyer-account')
  const west = await account.saveBuyerAddress(address('west'))
  const page = f.load('pages/addresses/index')
  await page.onShow()
  assert.equal(page.data.addresses.length, 1)
  assert.equal(page.data.defaultId, west.id)
  assert.equal(page.data.legacy[0].contactName, '')
  page.importAddress(row('legacy'))
  assert.equal(f.actions.at(-1), '/pages/address-edit/index?legacyAddressId=legacy')
  const editor = f.load('pages/address-edit/index')
  await editor.onLoad({ legacyAddressId: 'legacy' })
  assert.equal(editor.data.location, '3 楼大厅')
  assert.equal(editor.data.phone, '')
  assert.equal(remote.requests.filter(([action]) => action === 'saveBuyerAddress').length, 1)
  editor.onField(field('contactName', '实际联系人'))
  editor.onField(field('phone', '13800000000'))
  await editor.submit()
  assert.equal(f.storage.has(key), false)
  const other = fixture({ request: remote.request }).load('pages/addresses/index')
  await other.onShow()
  assert.equal(other.data.addresses.length, 2)
  assert.equal(other.data.defaultId, west.id)
  const imported = other.data.addresses.find(item => item.id !== west.id)
  assert.equal(imported.contactName, '实际联系人')
  await other.makeDefault(row(imported.id))
  await page.onShow()
  assert.equal(page.data.defaultId, imported.id)
  await other.deleteAddress(row(imported.id))
  await page.onShow()
  assert.equal(page.data.defaultId, west.id)
  assert.equal(page.data.addresses.length, 1)
})

test('地址表单快速切校区丢弃旧楼栋响应，校验错误直接展示且不写本机', async () => {
  let eastResponse
  const remote = server()
  const f = fixture({ request: (action, input) => action === 'listCampusBuildings' && input.campusId === 'east'
    ? new Promise(resolve => { eastResponse = resolve }) : remote.request(action, input) })
  const page = f.load('pages/address-edit/index')
  await page.onLoad()
  const old = page.changeCampus(picker('1'))
  await page.changeCampus(picker('2'))
  eastResponse(directory('east'))
  await old
  assert.equal(page.data.buildingOptions[1]._id, 'west-1')
  page.changeBuilding(picker('1'))
  page.onField(field('location', '二楼门口'))
  page.onField(field('contactName', '收货同学'))
  page.onField(field('phone', '123'))
  await page.submit()
  assert.match(page.data.error, /手机号/)
  assert.equal(remote.book().addresses.length, 0)
  page.onField(field('phone', '13800000000'))
  await page.submit()
  const saved = remote.book().addresses[0]
  assert.equal(saved.deliveryCampusId, 'west')
  assert.equal(saved.deliveryBuildingId, 'west-1')
  assert.equal(f.storage.size, 0)
})
