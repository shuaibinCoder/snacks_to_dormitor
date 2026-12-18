const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { DELIVERY_METHODS } = require('../../utils/constants')
const { money } = require('../../utils/format')
const { buildingNames, allowedBuilding } = require('../../utils/dorm-delivery')
const { listBuyerAddresses, saveBuyerAddress } = require('../../utils/buyer-account')
const { requestSharedSubscription, primeNotificationConfig } = require('../../utils/notifications')

const SELF_PICKUP = '到店自取'
const chooseBuilding = { _id: '', name: '请选择收货楼栋' }

Page({
  data: {
    store: null, items: [], goodsTotal: '0.00', total: '0.00', methods: DELIVERY_METHODS, methodIndex: 0,
    contactName: '', phone: '', location: '', note: '', submitting: false, notificationLoading: true,
    buyerPushLabel: '商品送达时通知', notificationConfigured: false,
    deliveryManaged: false, deliveryLoading: false, deliveryError: '', deliveryScope: null, deliveryBuildings: '',
    buildingOptions: [chooseBuilding], buildingIndex: 0, deliveryBuildingId: '', deliveryBuildingName: '',
    addressNotice: '', addressError: false, addressLoading: false, addressChoices: [], addressIndex: 0, rememberAddress: false, attemptLocked: false,
    isPickup: false, feeText: '免配送费'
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
    this._goods = pending.items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    const deliveryManaged = backend.provider() === 'cloudrun'
    const attempt = this._attempt
    const profile = deliveryManaged ? {} : api.getProfile() || {}
    const method = attempt && attempt.deliveryMethod || DELIVERY_METHODS[0]
    this.setData({
      deliveryManaged, store: pending.store, items: pending.items, goodsTotal: money(this._goods),
      contactName: (attempt || profile).contactName || '', phone: (attempt || profile).phone || '',
      location: attempt ? attempt.location || '' : deliveryManaged ? '' : profile.location || '',
      note: attempt ? attempt.note : '', deliveryBuildingId: attempt && attempt.deliveryBuildingId || '',
      methodIndex: Math.max(0, DELIVERY_METHODS.indexOf(method)), isPickup: method === SELF_PICKUP,
      rememberAddress: !!(attempt && pending.rememberAddress), attemptLocked: !!attempt
    })
    this.updateAmount()
    if (deliveryManaged) await Promise.all([this.loadDelivery(true), this.loadSavedAddresses(true)])
  },

  onShow() {
    // 返回地址簿时只刷新可选项，不覆盖用户已在结算页输入或提交的内容。
    if (this.data.deliveryScope && !this.data.deliveryError) return this.loadSavedAddresses()
  },

  retryAddresses() { return this.loadSavedAddresses() },

  async loadSavedAddresses(restore = false) {
    if (!this.data.deliveryManaged || this.data.addressLoading) return
    this.setData({ addressLoading: true, addressError: false })
    try { this._addressBook = await listBuyerAddresses() }
    catch (error) {
      this._addressBook = null
      this.setData({ addressError: true })
    } finally {
      if (this.data.deliveryScope && !this.data.deliveryError) {
        this.refreshSavedAddresses(this.data.deliveryScope)
        if (restore) this.restoreDefaultAddress()
      }
      this.setData({ addressLoading: false })
    }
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
    const isPickup = methods[methodIndex] === SELF_PICKUP
    const selected = attempt || {
      deliveryCampusId: previous && previous.campusId,
      deliveryBuildingId: this.data.deliveryBuildingId,
      location: this.data.location
    }
    const building = !isPickup && allowedBuilding(scope, selected.deliveryCampusId, selected.deliveryBuildingId)
    const changed = !attempt && selected.deliveryBuildingId && !building
    if (!building) this._selectedAddressId = ''
    const buildingOptions = [chooseBuilding, ...(scope.buildings || [])]
    this.setData({
      deliveryScope: scope, deliveryBuildings: buildingNames(scope), buildingOptions, methods, methodIndex,
      isPickup, addressNotice: wasPickup && !isPickup ? '店铺已关闭自取，请选择配送楼栋。' :
        changed ? '配送范围已更新，请重新选择收货楼栋。' : '',
      deliveryBuildingId: building ? building._id : attempt ? attempt.deliveryBuildingId || '' : '',
      deliveryBuildingName: building ? building.name : '',
      buildingIndex: building ? buildingOptions.findIndex(item => item._id === building._id) : 0,
      location: attempt ? attempt.location || '' : changed ? '' : this.data.location
    })
    this.refreshSavedAddresses(scope)
    if (restore) this.restoreDefaultAddress()
    this.updateAmount()
  },

  restoreDefaultAddress() {
    const scope = this.data.deliveryScope
    if (!scope?.ready || this.formLocked() || this.data.isPickup || this._addressTouched || this._restoredDefault) return
    const book = this._addressBook
    const address = book?.addresses.find(item => item.id === book.defaultId)
    if (!address) return
    this._restoredDefault = true
    if (allowedBuilding(scope, address.deliveryCampusId, address.deliveryBuildingId)) this.applyAddress(address)
    else this.setData({ addressNotice: `默认地址：${address.label}。本店不配送到那里，请选择其他地址或手动填写。` })
  },

  refreshSavedAddresses(scope) {
    const book = this._addressBook || { addresses: [], defaultId: '' }
    this._eligibleAddresses = [null, ...book.addresses.filter(item => allowedBuilding(scope, item.deliveryCampusId, item.deliveryBuildingId))]
    if (this._selectedAddressId) {
      const selected = this._eligibleAddresses[this.addressIndex()]
      const { deliveryBuildingId, location, contactName, phone } = this.data
      if (!selected || selected.deliveryBuildingId !== deliveryBuildingId || selected.location !== location ||
        selected.contactName !== contactName || selected.phone !== phone) this._selectedAddressId = ''
    }
    const addressChoices = this._eligibleAddresses.map(address => {
      if (!address) return '手动填写'
      const building = allowedBuilding(scope, address.deliveryCampusId, address.deliveryBuildingId)
      return `${address.id === book.defaultId ? '默认 · ' : ''}${building.name} · ${address.location} · ${address.contactName}`
    })
    this.setData({ addressChoices, addressIndex: this.addressIndex() })
  },

  addressIndex() {
    return Math.max(0, (this._eligibleAddresses || []).findIndex(address => address && address.id === this._selectedAddressId))
  },

  applyAddress(address) {
    const scope = this.data.deliveryScope
    const building = address && allowedBuilding(scope, address.deliveryCampusId, address.deliveryBuildingId)
    if (address && !building) return
    this._selectedAddressId = address ? address.id || '' : ''
    this.setData({ addressNotice: '', addressIndex: this.addressIndex(), buildingIndex: building ? this.data.buildingOptions.findIndex(item => item._id === building._id) : 0,
      deliveryBuildingId: building ? building._id : '', deliveryBuildingName: building ? building.name : '',
      location: address?.location || '', contactName: address?.contactName || '', phone: address?.phone || '' })
  },

  selectAddress(event) {
    if (this.formLocked() || this.data.deliveryLoading || this.data.deliveryError || this.data.isPickup) return
    const address = this._eligibleAddresses?.[Number(event.detail.value)]
    if (address !== undefined) { this._addressTouched = true; this.applyAddress(address) }
  },
  manageAddresses() {
    if (!this.formLocked()) wx.navigateTo({ url: '/pages/addresses/index' })
  },
  formLocked() { return Boolean(this._attempt || this._submitting || this.data.submitting) },

  updateAmount() {
    const scope = this.data.deliveryScope
    const fee = (this.data.deliveryManaged && this.data.isPickup) ? 0 : (scope ? scope.deliveryFee : this.data.store.deliveryFee) || 0
    this.setData({ feeText: fee ? `¥${money(fee)}` : (this.data.isPickup && this.data.deliveryManaged ? '自取免配送费' : '免配送费'),
      total: money(this._goods + fee) })
  },

  onField(event) {
    if (this.formLocked()) return
    const { field } = event.currentTarget.dataset
    if (field !== 'note') { this._addressTouched = true; this._selectedAddressId = '' }
    this.setData({ [field]: event.detail.value, addressIndex: this.addressIndex() })
  },
  onMethod(event) {
    if (this.formLocked()) return
    const methodIndex = Number(event.detail.value)
    if (!this.data.methods[methodIndex]) return
    this._addressTouched = true
    const isPickup = this.data.methods[methodIndex] === SELF_PICKUP
    if (this.data.deliveryManaged && isPickup !== this.data.isPickup) {
      const { contactName, phone, location, deliveryScope, deliveryBuildingId } = this.data
      if (isPickup) {
        this._deliveryDraft = { contactName, phone, location, deliveryBuildingId, deliveryCampusId: deliveryScope?.campusId, id: this._selectedAddressId }
        this.applyAddress(null)
        this.setData(this._pickupDraft || { contactName: '', phone: '' })
      } else {
        this._pickupDraft = { contactName, phone }
        const draft = this._deliveryDraft
        this.applyAddress(draft && allowedBuilding(deliveryScope, draft.deliveryCampusId, draft.deliveryBuildingId) ? draft : null)
        if (draft && !draft.deliveryBuildingId && draft.deliveryCampusId === deliveryScope?.campusId) {
          this.setData({ contactName: draft.contactName, phone: draft.phone, location: draft.location })
        }
      }
    }
    this.setData({ methodIndex, isPickup })
    this.updateAmount()
  },
  onBuilding(event) {
    const buildingIndex = Number(event.detail.value)
    const building = this.data.buildingOptions[buildingIndex]
    if (!building || this.formLocked() || this.data.deliveryLoading || this.data.deliveryError) return
    this._addressTouched = true
    const changed = !!this.data.deliveryBuildingId && this.data.deliveryBuildingId !== building._id
    if (changed) this._selectedAddressId = ''
    this.setData({ buildingIndex, deliveryBuildingId: building._id, deliveryBuildingName: building._id ? building.name : '',
      addressIndex: this.addressIndex(), addressNotice: '', location: changed ? '' : this.data.location })
  },
  onRememberAddress(event) {
    if (!this.formLocked()) this.setData({ rememberAddress: event.detail.value === true })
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
      backend.saveCheckoutAttempt(attempt, this.data.rememberAddress)
      this._attempt = attempt
      this.setData({ attemptLocked: true })
      const order = await api.request('createOrder', { order: attempt })
      backend.clearPendingCheckout()
      this._attempt = null
      const addressSave = this.saveSuccessfulAddress(attempt)
      wx.redirectTo({ url: backend.withBackend(`/pages/order/index?id=${order._id}&created=1`) })
      await addressSave
    } catch (error) {
      if (error.code === 'DELIVERY_SCOPE_INVALID' && this._attempt) {
        this._retryGrant = this._attempt.buyerNotificationGrantId || ''
        backend.clearCheckoutAttempt(this._requestId)
        this._attempt = null
        this.setData({ attemptLocked: false })
        await this.loadDelivery()
      }
      wx.showToast({ title: error.message || '下单失败', icon: 'none' })
    } finally {
      this._submitting = false
      this.setData({ submitting: false })
    }
  },

  async saveSuccessfulAddress(attempt) {
    // 独立的地址簿写入失败时，已确认成功的订单照常跳转，不能提示重新下单。
    try {
      if (!this.data.deliveryManaged) {
        api.saveProfile({ ...api.getProfile(), contactName: attempt.contactName, phone: attempt.phone, location: attempt.location })
        return
      }
      if (!this.data.rememberAddress || attempt.deliveryMethod === SELF_PICKUP) return
      const { deliveryCampusId, deliveryBuildingId, contactName, phone, location } = attempt
      if (deliveryCampusId && deliveryBuildingId) {
        await saveBuyerAddress({ deliveryCampusId, deliveryBuildingId, contactName, phone, location })
      }
    } catch (error) { wx.showToast({ title: '订单已提交，常用地址未保存', icon: 'none' }) }
  }
})
