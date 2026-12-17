const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { DELIVERY_METHODS } = require('../../utils/constants')
const { money } = require('../../utils/format')
const { buildingNames, allowedBuilding } = require('../../utils/dorm-delivery')
const { requestSharedSubscription, primeNotificationConfig } = require('../../utils/notifications')

const SELF_PICKUP = '到店自取'
const DELIVERY_ADDRESS_KEY = 'snacks_checkout_dorm_address'
const chooseBuilding = { _id: '', name: '请选择收货楼栋' }

Page({
  data: {
    store: null, items: [], goodsTotal: '0.00', total: '0.00', methods: DELIVERY_METHODS, methodIndex: 0,
    contactName: '', phone: '', location: '', note: '', submitting: false, notificationLoading: true,
    buyerPushLabel: '商品送达时通知', notificationConfigured: false,
    deliveryManaged: false, deliveryLoading: false, deliveryError: '', deliveryScope: null, deliveryBuildings: '',
    buildingOptions: [chooseBuilding], buildingIndex: 0, deliveryBuildingId: '', deliveryBuildingName: '',
    addressNotice: '', rememberAddress: false, isPickup: false, feeText: '免配送费'
  },

  async onLoad() {
    try { await backend.ready() } catch (error) {
      this.setData({ notificationLoading: false })
      wx.showToast({ title: error.message || '后端尚未就绪', icon: 'none' })
      return
    }
    primeNotificationConfig(true).then(config => {
      this.setData({
        buyerPushLabel: config && config.buyerOrderPushStageLabel || '商品送达时通知',
        notificationConfigured: !!(config && config.enabled && config.templateId),
        notificationLoading: false
      })
    }).catch(() => this.setData({ notificationLoading: false }))
    const pending = backend.getPendingCheckout()
    if (!pending || !pending.store) return wx.navigateBack()
    this._requestId = pending.requestId
    this._attempt = pending.attempt || null
    const profile = api.getProfile() || {}
    this._goods = pending.items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    const deliveryManaged = backend.provider() === 'cloudrun'
    const attempt = this._attempt
    this._remembered = deliveryManaged ? wx.getStorageSync(backend.cacheKey(DELIVERY_ADDRESS_KEY)) || null : null
    const method = attempt && attempt.deliveryMethod || DELIVERY_METHODS[0]
    this.setData({
      deliveryManaged, store: pending.store, items: pending.items, goodsTotal: money(this._goods),
      contactName: (attempt || profile).contactName || '', phone: (attempt || profile).phone || '',
      location: attempt ? attempt.location || '' : deliveryManaged ? '' : profile.location || '',
      note: attempt ? attempt.note : '', deliveryBuildingId: attempt && attempt.deliveryBuildingId || '',
      methodIndex: Math.max(0, DELIVERY_METHODS.indexOf(method)), isPickup: method === SELF_PICKUP,
      rememberAddress: !!this._remembered
    })
    this.updateAmount()
    if (deliveryManaged) await this.loadDelivery(true)
  },

  async loadDelivery(restore = false) {
    if (!this.data.store || !this.data.deliveryManaged || this.data.deliveryLoading) return
    this.setData({ deliveryLoading: true, deliveryError: '' })
    try {
      const scope = await api.request('getStoreDelivery', { storeId: this.data.store._id })
      this.applyDeliveryScope(scope, restore)
    } catch (error) {
      this.setData({ deliveryError: error.message || '无法确认店铺的配送范围' })
    } finally { this.setData({ deliveryLoading: false }) }
  },

  retryDelivery() { return this.loadDelivery(!this.data.deliveryScope) },

  applyDeliveryScope(scope, restore) {
    const attempt = this._attempt
    const previous = this.data.deliveryScope
    const wasPickup = this.data.isPickup
    const methods = scope.pickupPoint || (attempt && attempt.deliveryMethod === SELF_PICKUP)
      ? DELIVERY_METHODS : DELIVERY_METHODS.filter(method => method !== SELF_PICKUP)
    const method = this.data.methods[this.data.methodIndex]
    const methodIndex = Math.max(0, methods.indexOf(method))
    const selected = restore ? (attempt || this._remembered) : {
      deliveryCampusId: previous && previous.campusId,
      deliveryBuildingId: this.data.deliveryBuildingId,
      location: this.data.location
    }
    const building = selected && allowedBuilding(scope, selected.deliveryCampusId, selected.deliveryBuildingId)
    let addressNotice = ''
    if (!attempt && selected && selected.deliveryBuildingId && !building) {
      addressNotice = restore && selected.label ? `上次地址：${selected.label}。本店不配送到那里，请重新选择。` : '配送范围已更新，请重新选择收货楼栋。'
    }
    const buildingOptions = [chooseBuilding, ...(scope.buildings || [])]
    this.setData({
      deliveryScope: scope, deliveryBuildings: buildingNames(scope), buildingOptions, methods, methodIndex,
      isPickup: methods[methodIndex] === SELF_PICKUP, addressNotice: wasPickup && methods[methodIndex] !== SELF_PICKUP ? '店铺已关闭自取，请选择配送楼栋。' : addressNotice,
      deliveryBuildingId: building ? building._id : attempt ? attempt.deliveryBuildingId || '' : '',
      deliveryBuildingName: building ? building.name : '',
      buildingIndex: building ? buildingOptions.findIndex(item => item._id === building._id) : 0,
      location: attempt ? attempt.location || '' : building ? selected.location || '' : ''
    })
    this.updateAmount()
  },

  updateAmount() {
    const scope = this.data.deliveryScope
    const fee = (this.data.deliveryManaged && this.data.isPickup) ? 0 : (scope ? scope.deliveryFee : this.data.store.deliveryFee) || 0
    this.setData({ feeText: fee ? `¥${money(fee)}` : (this.data.isPickup && this.data.deliveryManaged ? '自取免配送费' : '免配送费'),
      total: money(this._goods + fee) })
  },

  onField(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value }) },
  onMethod(event) {
    const methodIndex = Number(event.detail.value)
    this.setData({ methodIndex, isPickup: this.data.methods[methodIndex] === SELF_PICKUP })
    this.updateAmount()
  },
  onBuilding(event) {
    const buildingIndex = Number(event.detail.value)
    const building = this.data.buildingOptions[buildingIndex]
    if (!building || this.data.submitting || this._submitting) return
    const changed = !!this.data.deliveryBuildingId && this.data.deliveryBuildingId !== building._id
    this.setData({ buildingIndex, deliveryBuildingId: building._id, deliveryBuildingName: building._id ? building.name : '',
      addressNotice: '', location: changed ? '' : this.data.location })
  },
  onRememberAddress(event) {
    const rememberAddress = event.detail.value === true
    if (!rememberAddress) {
      wx.removeStorageSync(backend.cacheKey(DELIVERY_ADDRESS_KEY))
      this._remembered = null
    }
    this.setData({ rememberAddress })
  },
  backToStore() { wx.navigateBack() },

  requestBuyerOrderNotice() {
    if (!this.data.notificationConfigured) return Promise.resolve({ permission: 'UNKNOWN', grantId: '' })
    return new Promise(resolve => {
      wx.showModal({
        title: '订阅本单微信提醒',
        content: `是否订阅“${this.data.buyerPushLabel}”？每笔订单需要单独确认，本次授权只用于当前订单。`,
        confirmText: '订阅提醒',
        cancelText: '暂不订阅',
        success: modal => {
          if (!modal.confirm) return resolve({ permission: 'SKIP', grantId: '' })
          // 必须直接在用户点击本弹窗“订阅提醒”的回调中调用微信授权API。
          const request = requestSharedSubscription('ORDER_SUBMIT', 'BUYER')
          request.then(resolve).catch(error => resolve({ permission: 'UNKNOWN', grantId: '', errorMessage: error.message }))
        },
        fail: () => resolve({ permission: 'SKIP', grantId: '' })
      })
    })
  },

  async submitOrder() {
    if (this.data.submitting || this._submitting) return
    const { store, contactName, phone, location, methodIndex, methods, deliveryManaged, deliveryScope, deliveryBuildingId } = this.data
    if (!store) return
    const method = methods[methodIndex]
    if (deliveryManaged && !this._attempt) {
      if (this.data.deliveryLoading) return wx.showToast({ title: '正在确认店铺配送范围', icon: 'none' })
      if (!deliveryScope?.ready || this.data.deliveryError) return wx.showToast({ title: '店铺暂不能下单，请核对配送范围', icon: 'none' })
      if (method === SELF_PICKUP && !deliveryScope.pickupPoint) return wx.showToast({ title: '店铺暂不支持到店自取', icon: 'none' })
      if (method !== SELF_PICKUP && !allowedBuilding(deliveryScope, deliveryScope.campusId, deliveryBuildingId)) {
        return wx.showToast({ title: '请选择本店可配送的收货楼栋', icon: 'none' })
      }
    }
    if (!contactName.trim()) return wx.showToast({ title: '请填写联系人', icon: 'none' })
    if (!/^1\d{10}$/.test(phone)) return wx.showToast({ title: '请输入正确手机号', icon: 'none' })
    if (!location.trim() && method !== SELF_PICKUP) return wx.showToast({ title: '请填写送达位置', icon: 'none' })
    if (!this._attempt && this.data.notificationLoading) return wx.showToast({ title: '微信提醒配置加载中，请稍后再点', icon: 'none' })

    this._submitting = true
    try {
      const input = {
        requestId: this._requestId, storeId: this.data.store._id,
        items: this.data.items.map(item => ({ productId: item._id, quantity: item.quantity })),
        contactName: contactName.trim(), phone, location: location.trim(),
        deliveryMethod: method, note: this.data.note.trim()
      }
      // 旧版本在途请求按旧协议重试，不给原请求凭空加入新字段。
      if (deliveryManaged && (!this._attempt || 'deliveryCampusId' in this._attempt)) {
        input.deliveryCampusId = method === SELF_PICKUP ? '' : (this._attempt?.deliveryCampusId || deliveryScope?.campusId || '')
        input.deliveryBuildingId = method === SELF_PICKUP ? '' : deliveryBuildingId
        if (method === SELF_PICKUP) input.location = ''
      }
      if (this._attempt && Object.keys(input).some(key => JSON.stringify(input[key]) !== JSON.stringify(this._attempt[key]))) {
        throw new Error('上次下单结果待确认，请先查看订单列表，或按原信息重试')
      }
      const subscribeResult = this._attempt || this._retryGrant != null ? { permission: 'SKIP' } : await this.requestBuyerOrderNotice()
      this.setData({ submitting: true })
      if (subscribeResult.permission !== 'ACCEPT' && subscribeResult.permission !== 'SKIP') {
        wx.showToast({ title: subscribeResult.errorMessage || '微信提醒未开启，将使用站内消息', icon: 'none' })
      }

      const attempt = this._attempt || { ...input, buyerNotificationGrantId: this._retryGrant ?? (subscribeResult.permission === 'ACCEPT' ? String(subscribeResult.grantId || '') : '') }
      // 发送前保存完整请求；超时后重试沿用原编号及授权，不重复弹授权框。
      backend.saveCheckoutAttempt(attempt)
      this._attempt = attempt
      const order = await api.request('createOrder', { order: attempt })
      backend.clearPendingCheckout()
      this._attempt = null
      this.saveSuccessfulAddress(attempt)
      wx.redirectTo({ url: backend.withBackend(`/pages/order/index?id=${order._id}&created=1`) })
    } catch (error) {
      if (error.code === 'DELIVERY_SCOPE_INVALID' && this._attempt) {
        this._retryGrant = this._attempt.buyerNotificationGrantId || ''
        backend.clearCheckoutAttempt(this._requestId)
        this._attempt = null
        await this.loadDelivery()
      }
      wx.showToast({ title: error.message || '下单失败', icon: 'none' })
    } finally {
      this._submitting = false
      this.setData({ submitting: false })
    }
  },

  saveSuccessfulAddress(attempt) {
    // 本地保存失败也不能把已成功的订单显示为下单失败。
    try {
      const profile = { ...api.getProfile(), contactName: attempt.contactName, phone: attempt.phone }
      if (!this.data.deliveryManaged) profile.location = attempt.location
      api.saveProfile(profile)
      if (!this.data.deliveryManaged || attempt.deliveryMethod === SELF_PICKUP || !attempt.deliveryBuildingId) return
      const key = backend.cacheKey(DELIVERY_ADDRESS_KEY)
      if (!this.data.rememberAddress) return wx.removeStorageSync(key)
      const scope = this.data.deliveryScope
      const building = allowedBuilding(scope, attempt.deliveryCampusId, attempt.deliveryBuildingId)
      if (building) wx.setStorageSync(key, {
        deliveryCampusId: attempt.deliveryCampusId, deliveryBuildingId: attempt.deliveryBuildingId,
        location: attempt.location, label: `${scope.campusLabel} · ${building.name}`
      })
    } catch (error) { /* 已下单，忽略本机缓存异常 */ }
  }
})
