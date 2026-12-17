const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const addressKey = 'snacks_checkout_dorm_address'
const first = { _id: 'dorm1', name: '1号楼' }
const second = { _id: 'dorm2', name: '2号楼' }
const scope = { campusId: 'east', campusLabel: '示例大学 · 东校区', baseBuildingId: first._id, baseBuildingName: first.name,
  ready: true, buildings: [first, second], pickupPoint: '', deliveryFee: 100, minimumOrder: 0 }
const store = { _id: 'shop', campusId: 'east', name: '补给站', approvalStatus: 'APPROVED', phone: '13800000000', deliveryFee: 100 }
const items = [{ _id: 'goods', price: 350, quantity: 2 }]
const picker = value => ({ detail: { value } })
const field = (key, value) => ({ currentTarget: { dataset: { field: key } }, detail: { value } })
const plain = value => JSON.parse(JSON.stringify(value))

function mount(name, { remembered, custom, initialScope = scope, initialStore = store } = {}) {
  const calls = [], toasts = [], navigations = []
  const storage = new Map()
  let page, authorizationCount = 0
  let profile = { contactName: '小蓝', phone: '13800000000', location: '旧版自由地址 999' }
  let pending = { requestId: 'checkout-test', store: initialStore, items }
  if (remembered) storage.set(addressKey, remembered)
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
    getPendingCheckout: () => pending, saveCheckoutAttempt: attempt => { pending.attempt = plain(attempt) },
    clearCheckoutAttempt: id => { if (id === pending.requestId) delete pending.attempt },
    clearPendingCheckout: () => { pending = null }
  }
  const file = require.resolve(`../miniprogram/pages/${name}/index`)
  const real = createRequire(file)
  const mock = id => ({ '../../utils/api': api, '../../utils/backend': backend, '../../utils/notifications': {
    primeNotificationConfig: async () => ({ enabled: true, templateId: 'tpl' }),
    requestSharedSubscription: async () => { authorizationCount++; return { permission: 'ACCEPT', grantId: 'grant-once' } }
  } }[id] || real(id))
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { Page: value => { page = value }, wx, require: mock })
  page.setData = patch => Object.assign(page.data, patch)
  return { page, calls, toasts, storage, navigations, pending: () => pending, authorizations: () => authorizationCount }
}

const deliveryRequests = result => result.calls.filter(([action]) => action === 'createOrder').map(([, data]) => data.order)

test('异校同名楼栋不误复用，首次结算需确认楼栋，校验发生在订阅请求前', async () => {
  const checkout = mount('checkout', { remembered: { deliveryCampusId: 'west', deliveryBuildingId: 'west1', label: '示例大学 · 西校区 · 1号楼', location: '101' } })
  await checkout.page.onLoad()
  assert.match(checkout.page.data.addressNotice, /西校区.*不配送/)
  assert.equal(checkout.page.data.deliveryBuildingId, '')
  assert.equal(checkout.page.data.location, '')
  await checkout.page.submitOrder()
  assert.equal(checkout.authorizations(), 0)
  assert.equal(deliveryRequests(checkout).length, 0)
  checkout.page.onBuilding(picker('2'))
  checkout.page.onField(field('location', '三楼楼梯口'))
  await checkout.page.submitOrder()
  const [order] = deliveryRequests(checkout)
  assert.equal(order.deliveryCampusId, 'east')
  assert.equal(order.deliveryBuildingId, 'dorm2')
  assert.equal(order.location, '三楼楼梯口')
  assert.equal(order.buyerNotificationGrantId, 'grant-once')
  assert.deepEqual(checkout.storage.get(addressKey), { deliveryCampusId: 'east', deliveryBuildingId: 'dorm2', location: '三楼楼梯口', label: '示例大学 · 东校区 · 2号楼' })
  assert.match(checkout.navigations[0], /created=1/)
})

test('本校区旧地址可复用，手动换楼栋清空旧寝室号，可取消记忆', async () => {
  const checkout = mount('checkout', { remembered: { deliveryCampusId: 'east', deliveryBuildingId: 'dorm1', label: '东校区 1号楼', location: '原寝室101' } })
  await checkout.page.onLoad()
  assert.equal(checkout.page.data.deliveryBuildingId, 'dorm1')
  assert.equal(checkout.page.data.location, '原寝室101')
  assert.equal(checkout.page.data.rememberAddress, true)
  checkout.page.onBuilding(picker('2'))
  assert.equal(checkout.page.data.location, '')
  checkout.page.onRememberAddress(picker(false))
  checkout.page.onField(field('location', '交接大厅'))
  await checkout.page.submitOrder()
  assert.equal(checkout.storage.has(addressKey), false)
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
