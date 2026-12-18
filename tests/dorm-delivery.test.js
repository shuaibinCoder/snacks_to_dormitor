const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const addressKey = 'snacks_checkout_dorm_address'
const bookKey = 'snacks_dorm_address_book'
const first = { _id: 'dorm1', name: '1号楼' }
const second = { _id: 'dorm2', name: '2号楼' }
const scope = { campusId: 'east', campusLabel: '示例大学 · 东校区', baseBuildingId: first._id, baseBuildingName: first.name,
  ready: true, buildings: [first, second], pickupPoint: '', deliveryFee: 100, minimumOrder: 0 }
const store = { _id: 'shop', campusId: 'east', name: '补给站', approvalStatus: 'APPROVED', phone: '13800000000', deliveryFee: 100 }
const items = [{ _id: 'goods', price: 350, quantity: 2 }]
const picker = value => ({ detail: { value } })
const field = (key, value) => ({ currentTarget: { dataset: { field: key } }, detail: { value } })
const plain = value => JSON.parse(JSON.stringify(value))

function mount(name, { book = { defaultId: '', addresses: [] }, custom, initialScope = scope, initialStore = store } = {}) {
  const calls = [], toasts = [], navigations = []
  const storage = new Map()
  let page, authorizationCount = 0
  let profile = { contactName: '小蓝', phone: '13800000000', location: '旧版自由地址 999' }
  let pending = { requestId: 'checkout-test', store: initialStore, items }
  let remoteBook = plain(book)
  const api = {
    getProfile: () => profile,
    saveProfile: data => { profile = data },
    request: async (action, input = {}) => {
      calls.push([action, plain(input)])
      if (custom) {
        const result = custom(action, input)
        if (result !== undefined) return result
      }
      if (action === 'getStoreDelivery') return initialScope
      if (action === 'createOrder') return { _id: 'created' }
      if (action === 'listBuyerAddresses') return plain(remoteBook)
      if (action === 'saveBuyerAddress') {
        const saved = { ...plain(input.address), id: 'from-order' }
        remoteBook.addresses.push(saved)
        return saved
      }
      if (action === 'getMyStore') return initialStore
      if (action === 'listCampuses') return [{ _id: 'east', schoolName: '示例大学', campusName: '东校区' }]
      if (action === 'listCampusBuildings') return { campusLabel: scope.campusLabel, buildings: [first, second] }
      if (action === 'saveStoreDelivery') return initialScope
      throw new Error(`Unknown action: ${action}`)
    }
  }
  const wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, plain(value)),
    removeStorageSync: key => storage.delete(key), showToast: ({ title }) => toasts.push(title),
    showModal: ({ success }) => success({ confirm: true }), redirectTo: ({ url }) => navigations.push(url),
    setNavigationBarTitle() {}, navigateBack() {}
  }
  const backend = {
    ready: async () => {}, provider: () => 'cloudrun', cacheKey: name => name, withBackend: url => url,
    getPendingCheckout: () => pending, saveCheckoutAttempt: (attempt, rememberAddress) => { pending.attempt = plain(attempt); pending.rememberAddress = rememberAddress },
    clearCheckoutAttempt: id => { if (id === pending.requestId) delete pending.attempt },
    clearPendingCheckout: () => { pending = null }
  }
  const file = require.resolve(`../miniprogram/pages/${name}/index`)
  const real = createRequire(file)
  const buyer = { listBuyerAddresses: () => api.request('listBuyerAddresses'),
    saveBuyerAddress: address => api.request('saveBuyerAddress', { address }) }
  const mock = id => ({ '../../utils/buyer-account': buyer, '../../utils/api': api, '../../utils/backend': backend, '../../utils/notifications': {
    primeNotificationConfig: async () => ({ enabled: true, templateId: 'tpl' }),
    requestSharedSubscription: async () => { authorizationCount++; return { permission: 'ACCEPT', grantId: 'grant-once' } }
  } }[id] || real(id))
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { Page: value => { page = value }, wx, require: mock })
  page.setData = patch => Object.assign(page.data, patch)
  return { page, calls, toasts, storage, setBook: book => { remoteBook = plain(book) }, book: () => plain(remoteBook), navigations, pending: () => pending, authorizations: () => authorizationCount }
}

const fillContact = page => { page.onField(field('contactName', '小蓝')); page.onField(field('phone', '13800000000')) }

const deliveryRequests = result => result.calls.filter(([action]) => action === 'createOrder').map(([, data]) => data.order)

test('异校同名楼栋不误复用，首次结算需确认楼栋，校验发生在订阅请求前', async () => {
  const old = { id: 'west', deliveryCampusId: 'west', deliveryBuildingId: 'west1', label: '示例大学 · 西校区 · 1号楼', location: '101' }
  const checkout = mount('checkout', { book: { defaultId: old.id, addresses: [old] } })
  await checkout.page.onLoad()
  assert.match(checkout.page.data.addressNotice, /西校区.*不配送/)
  assert.equal(checkout.page.data.deliveryBuildingId, '')
  assert.equal(checkout.page.data.location, '')
  await checkout.page.submitOrder()
  assert.equal(checkout.authorizations(), 0)
  assert.equal(deliveryRequests(checkout).length, 0)
  checkout.page.onBuilding(picker('2'))
  checkout.page.onField(field('location', '三楼楼梯口'))
  fillContact(checkout.page)
  checkout.page.onRememberAddress(picker(true))
  await checkout.page.submitOrder()
  const [order] = deliveryRequests(checkout)
  assert.equal(order.deliveryCampusId, 'east')
  assert.equal(order.deliveryBuildingId, 'dorm2')
  assert.equal(order.location, '三楼楼梯口')
  assert.equal(order.buyerNotificationGrantId, 'grant-once')
  const saved = checkout.book()
  assert.equal(saved.addresses.length, 2)
  assert.deepEqual(saved.addresses[1], { id: 'from-order', deliveryCampusId: 'east', deliveryBuildingId: 'dorm2',
    location: '三楼楼梯口', contactName: '小蓝', phone: '13800000000' })
  assert.equal(saved.defaultId, old.id)
  assert.equal(checkout.storage.has(bookKey), false)
  assert.deepEqual(checkout.calls.filter(([action]) => ['createOrder', 'saveBuyerAddress'].includes(action)).map(([action]) => action),
    ['createOrder', 'saveBuyerAddress'])
  assert.match(checkout.navigations[0], /created=1/)
})

test('只使用云端默认地址，忽略旧本机缓存，换楼清空寝室号且关闭保存不删除已有地址', async () => {
  const saved = { id: 'remote', deliveryCampusId: 'east', deliveryBuildingId: 'dorm1', location: '原寝室101', contactName: '云端联系人', phone: '13800000000' }
  const checkout = mount('checkout', { book: { defaultId: saved.id, addresses: [saved] } })
  checkout.storage.set(addressKey, { ...saved, location: '旧本机数据', contactName: '旧联系人' })
  await checkout.page.onLoad()
  assert.equal(checkout.page.data.deliveryBuildingId, 'dorm1')
  assert.equal(checkout.page.data.location, '原寝室101')
  assert.equal(checkout.page.data.rememberAddress, false)
  assert.equal(checkout.page.data.contactName, '云端联系人')
  checkout.page.onBuilding(picker('2'))
  assert.equal(checkout.page.data.location, '')
  checkout.page.onRememberAddress(picker(false))
  checkout.page.onField(field('location', '交接大厅'))
  fillContact(checkout.page)
  await checkout.page.submitOrder()
  assert.equal(checkout.storage.has(addressKey), true)
  assert.deepEqual(checkout.book().addresses, [saved])
  assert.equal(checkout.calls.some(([action]) => action === 'saveBuyerAddress'), false)
  assert.equal(deliveryRequests(checkout).length, 1)
})

test('店铺改配送名单时明确失败，重新选择可提交并沿用本单的提醒授权', async () => {
  let fresh = scope
  const checkout = mount('checkout', { custom: action => {
    if (action === 'getStoreDelivery') return fresh
    if (action === 'createOrder' && fresh === scope) {
      fresh = { ...scope, buildings: [second] }
      return Promise.reject(Object.assign(new Error('此楼栋不在店铺配送范围内'), { code: 'DELIVERY_SCOPE_INVALID' }))
    }
  } })
  await checkout.page.onLoad()
  checkout.page.onBuilding(picker('1'))
  checkout.page.onField(field('location', '旧地址'))
  fillContact(checkout.page)
  await checkout.page.submitOrder()
  assert.equal(checkout.pending().attempt, undefined)
  assert.equal(checkout.page.data.deliveryBuildingId, '')
  assert.equal(checkout.page.data.location, '')
  assert.match(checkout.page.data.addressNotice, /重新选择/)
  checkout.page.onBuilding(picker('1'))
  checkout.page.onField(field('location', '新地址'))
  await checkout.page.submitOrder()
  const orders = deliveryRequests(checkout)
  assert.deepEqual(orders.map(order => order.deliveryBuildingId), ['dorm1', 'dorm2'])
  assert.deepEqual(orders.map(order => order.buyerNotificationGrantId), ['grant-once', 'grant-once'])
  assert.equal(checkout.authorizations(), 1)
})

test('未配置店铺不能提交；自取只在商家配置地点时出现，不拼接学生地址', async () => {
  const unconfigured = mount('checkout', { initialScope: { ...scope, ready: false, buildings: [] } })
  await unconfigured.page.onLoad()
  assert.equal(unconfigured.page.data.methods.includes('到店自取'), false)
  await unconfigured.page.submitOrder()
  assert.equal(unconfigured.authorizations(), 0)
  assert.equal(deliveryRequests(unconfigured).length, 0)

  const pickup = mount('checkout', { initialScope: { ...scope, pickupPoint: '一楼大厅' } })
  await pickup.page.onLoad()
  pickup.page.onMethod(picker('3'))
  assert.equal(pickup.page.data.isPickup, true)
  assert.equal(pickup.page.data.feeText, '自取免配送费')
  assert.equal(pickup.page.data.total, '7.00')
  fillContact(pickup.page)
  await pickup.page.submitOrder()
  const [order] = deliveryRequests(pickup)
  assert.equal(order.deliveryMethod, '到店自取')
  assert.equal(order.deliveryBuildingId, '')
  assert.equal(order.location, '')
})

test('商家选择本栋即可保存；邻楼是显式操作，自取必须填公开交接点', async () => {
  const merchant = mount('merchant-store')
  await merchant.page.onLoad()
  merchant.page.onBaseBuilding(picker('1'))
  await merchant.page.saveDelivery()
  assert.deepEqual(merchant.calls.at(-1), ['saveStoreDelivery', {
    storeId: 'shop', delivery: { campusId: 'east', baseBuildingId: 'dorm1', additionalBuildingIds: [], pickupPoint: '' }
  }])
  merchant.page.onAdditionalBuildings(picker(['dorm2']))
  merchant.page.onPickupEnabled(picker(true))
  await merchant.page.saveDelivery()
  assert.match(merchant.toasts.at(-1), /填写.*交接点/)
  merchant.page.onField(field('pickupPoint', '一楼公共区'))
  await merchant.page.saveDelivery()
  assert.deepEqual(merchant.calls.at(-1)[1].delivery, { campusId: 'east', baseBuildingId: 'dorm1', additionalBuildingIds: ['dorm2'], pickupPoint: '一楼公共区' })
})

test('结算只列可送地址，不跨校自动回填；返回管理页不覆盖正在手填的内容', async () => {
  const east = { id: 'east-1', deliveryCampusId: 'east', deliveryBuildingId: 'dorm1', location: '东校寝室', contactName: '东校联系人', phone: '13800000000' }
  const west = { ...east, id: 'west-1', deliveryCampusId: 'west', location: '西校寝室', label: '西校同名楼栋' }
  const checkout = mount('checkout', { book: { defaultId: west.id, addresses: [west, east] } })
  await checkout.page.onLoad()
  const page = checkout.page
  assert.equal(page.data.deliveryBuildingId, '')
  assert.equal(page.data.contactName, '')
  assert.equal(page.data.addressChoices.length, 2)
  assert.match(page.data.addressChoices[1], /东校寝室/)
  assert.match(page.data.addressNotice, /西校同名楼栋.*不配送/)
  page.selectAddress(picker('1'))
  assert.equal(page.data.contactName, '东校联系人')
  assert.equal(page.data.location, '东校寝室')
  page.onField(field('location', '临时交接位置'))
  checkout.setBook({ defaultId: '', addresses: [] })
  await page.onShow()
  assert.equal(page.data.addressChoices.length, 1)
  assert.equal(page.data.location, '临时交接位置')
})

test('配送默认地址和自取联系人各自记住，选自取不会把收货地址提交或存进地址簿', async () => {
  const saved = { id: 'dorm-address', deliveryCampusId: 'east', deliveryBuildingId: 'dorm1', location: '寝室101', contactName: '配送联系人', phone: '13900000000' }
  const checkout = mount('checkout', { book: { defaultId: saved.id, addresses: [saved] }, initialScope: { ...scope, pickupPoint: '一楼大厅' } })
  const page = checkout.page
  await page.onLoad()
  assert.equal(page.data.location, '寝室101')
  page.onRememberAddress(picker(true))
  page.onMethod(picker('3'))
  assert.equal(page.data.location, '')
  assert.equal(page.data.contactName, '')
  fillContact(page)
  page.onMethod(picker('0'))
  assert.equal(page.data.location, '寝室101')
  assert.equal(page.data.contactName, '配送联系人')
  page.onMethod(picker('3'))
  assert.equal(page.data.contactName, '小蓝')
  await page.submitOrder()
  const [order] = deliveryRequests(checkout)
  assert.equal(order.location, '')
  assert.equal(order.contactName, '小蓝')
  assert.equal(order.deliveryCampusId, '')
  assert.equal(checkout.book().addresses.length, 1)
  assert.equal(checkout.book().addresses[0].contactName, '配送联系人')
})


test('地址簿请求迟到不覆盖手填，失败仍能下单；失败保存不能把成功订单显示成失败', async () => {
  let finishLookup
  const checkout = mount('checkout', { custom: action => {
    if (action === 'listBuyerAddresses') return new Promise(resolve => { finishLookup = resolve })
    if (action === 'saveBuyerAddress') return Promise.reject(new Error('地址簿不可用'))
  } })
  const loading = checkout.page.onLoad()
  while (!finishLookup || checkout.page.data.deliveryLoading) await new Promise(resolve => setImmediate(resolve))
  const page = checkout.page
  page.onBuilding(picker('2'))
  page.onField(field('location', '手填交接点'))
  fillContact(page)
  finishLookup({ defaultId: 'stale', addresses: [{ id: 'stale', deliveryCampusId: 'east', deliveryBuildingId: 'dorm1', location: '旧地址', contactName: '旧联系人', phone: '13900000000' }] })
  await loading
  assert.equal(page.data.location, '手填交接点')
  page.onRememberAddress(picker(true))
  await page.submitOrder()
  assert.match(checkout.navigations[0], /created=1/)
  assert.equal(deliveryRequests(checkout).length, 1)
  assert.equal(checkout.toasts.at(-1), '订单已提交，常用地址未保存')
})

test('地址簿读取失败不阻断手填下单', async () => {
  const checkout = mount('checkout', { custom: action => action === 'listBuyerAddresses' ? Promise.reject(new Error('超时')) : undefined })
  await checkout.page.onLoad()
  assert.equal(checkout.page.data.addressError, true)
  checkout.page.onBuilding(picker('1'))
  checkout.page.onField(field('location', '三楼'))
  fillContact(checkout.page)
  await checkout.page.submitOrder()
  assert.equal(deliveryRequests(checkout).length, 1)
})
