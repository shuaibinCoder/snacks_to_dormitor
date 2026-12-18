const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { decorateOrder, formatTime } = require('../../utils/format')
const { captureDeliveryPhoto, canceled, writeDeliveryPreview, removeDeliveryPreview } = require('../../utils/delivery-photo')
const { ORDER_STATUS, ORDER_REJECT_REASONS } = require('../../utils/constants')

const nextActions = {
  CREATED: { text: '接单', status: 'ACCEPTED', secondaryText: '拒绝订单', secondaryStatus: 'REJECTED' },
  ACCEPTED: { text: '开始配送', status: 'DELIVERING' },
  DELIVERING: { text: '已送达', status: 'DELIVERED' },
  DELIVERED: { text: '确认订单完成', status: 'COMPLETED' }
}
const descriptions = {
  CREATED: '商家正在确认库存，请稍等', ACCEPTED: '商家已接单，正在准备商品',
  DELIVERING: '商品正在配送，请留意交付位置', DELIVERED: '商品已送达，请确认并线下付款',
  COMPLETED: '订单已完成', CANCELED: '订单已取消，无需付款',
  REJECTED: '本单无法履约，无需付款', TIMEOUT_CLOSED: '商家未在 5 分钟内接单，订单已关闭，无需付款'
}

Page({
  data: { orderId: '', order: null, merchantMode: false, action: null, created: false, countdown: '',
    deadlineReached: false, updating: false, loading: true, loadError: '', linkError: '', photoLoading: false },
  onLoad(options = {}) {
    const linkError = backend.recordLinkError(options)
    if (linkError) { this.setData({ linkError, loadError: linkError, loading: false }); return }
    this.setData({ orderId: options.id || '', merchantMode: options.mode === 'merchant', created: options.created === '1' })
  },
  onShow() { this._visible = true; return this.loadOrder() },
  onHide() { this.stop() },
  onUnload() {
    this._unloaded = true
    this.stop()
    removeDeliveryPreview(this._photoFile)
  },
  stop() {
    this._visible = false
    this._session = (this._session || 0) + 1
    clearTimeout(this._refresh)
    clearInterval(this._clock)
  },
  onPullDownRefresh() { this.loadOrder().finally(() => wx.stopPullDownRefresh()) },
  retryLoad() { return this.loadOrder() },
  async loadOrder(quiet = false) {
    if (this.data.linkError) return
    const session = this._session
    const current = () => this._visible && this._session === session
    if (!current()) return
    // 同一页面只允许一条读取请求在途。
    if (this._loading && this._loading.session === session) return this._loading.promise
    if (!this.data.order) this.setData({ loading: true, loadError: '' })
    const promise = (async () => {
      try {
        const raw = await api.request('getOrder', { orderId: this.data.orderId })
        if (!raw) throw new Error('订单不存在')
        if (current()) this.applyOrder(raw)
      } catch (error) {
        if (current()) {
          const message = error.message || '订单加载失败'
          this.setData({ loading: false, loadError: message })
          if (!quiet && this.data.order) wx.showToast({ title: message, icon: 'none' })
        }
      }
    })().finally(() => {
      if (this._loading && this._loading.promise === promise) this._loading = null
      if (current()) this.scheduleRefresh()
    })
    this._loading = { session, promise }
    return promise
  },
  applyOrder(raw) {
    const order = decorateOrder(raw)
    order.description = descriptions[order.status] || '订单状态有更新'
    order.timeline = (raw.statusHistory || []).map(item => ({
      text: item.statusLabel || (ORDER_STATUS[item.status] || {}).text || item.status,
      time: formatTime(item.time)
    })).reverse()
    let action = null
    if (this.data.merchantMode) action = nextActions[order.status] || null
    else if (order.status === 'CREATED') action = { text: '取消订单', status: 'CANCELED', danger: true }
    else if (order.status === 'DELIVERED') action = { text: '确认收货', status: 'COMPLETED' }
    clearInterval(this._clock)
    this._deadline = order.status === 'CREATED' ? Number(order.acceptDeadlineAt) || 0 : 0
    this._serverOffset = (Number(order.serverTime) || Date.now()) - Date.now()
    this.setData({ order, action, loading: false, loadError: '' })
    this.updateCountdown()
    if (this._deadline && !this.data.deadlineReached) this._clock = setInterval(() => this.updateCountdown(), 1000)
  },
  updateCountdown() {
    if (!this._deadline) {
      this.setData({ countdown: '', deadlineReached: false })
      return
    }
    const seconds = Math.max(0, Math.ceil((this._deadline - (Date.now() + this._serverOffset)) / 1000))
    const countdown = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
    const reached = seconds === 0
    const newlyReached = reached && !this.data.deadlineReached
    this.setData({ countdown, deadlineReached: reached })
    if (reached) clearInterval(this._clock)
    if (newlyReached && !this._loading && !this.data.updating) this.loadOrder(true)
  },
  scheduleRefresh() {
    clearTimeout(this._refresh)
    const order = this.data.order
    if (this._visible && order && nextActions[order.status] && !this.data.updating) {
      this._refresh = setTimeout(() => this.loadOrder(true), this.data.deadlineReached ? 3000 : 12000)
    }
  },
  updateStatus(event) {
    if (this.data.linkError || this.data.updating || this.data.deadlineReached || this._choosing) return
    const status = event.currentTarget.dataset.status
    if (status === 'DELIVERED' && this.data.merchantMode) {
      return this.confirmDelivery()
    }
    if (status === 'REJECTED' && backend.provider() === 'cloudrun') {
      this._choosing = true
      return wx.showActionSheet({
        itemList: ORDER_REJECT_REASONS.map(reason => reason.label),
        success: res => {
          const reason = ORDER_REJECT_REASONS[res.tapIndex]
          if (reason) this.doUpdate(status, reason.code)
        },
        complete: () => { this._choosing = false }
      })
    }
    const copy = { CANCELED: ['取消订单', '确认取消这个订单吗？'], REJECTED: ['拒绝订单', '拒绝后库存将自动恢复，确认继续吗？'], COMPLETED: ['确认完成', '请确认商品已经交付并完成线下付款。'] }
    const modal = copy[status]
    if (modal) {
      this._choosing = true
      wx.showModal({ title: modal[0], content: modal[1], success: res => { if (res.confirm) this.doUpdate(status) },
        complete: () => { this._choosing = false } })
    } else this.doUpdate(status)
  },
  async confirmDelivery() {
    if (this.data.order?.status !== 'DELIVERING') return
    this._choosing = true
    try {
      let photo
      if (backend.provider() === 'cloudrun' && this.data.order.canAttachDeliveryPhoto) {
        const mode = await new Promise(resolve => wx.showActionSheet({
          itemList: ['拍照并确认送达', '不拍照，确认送达'],
          success: res => resolve(res.tapIndex), fail: () => resolve(-1)
        }))
        if (mode !== 0 && mode !== 1) return
        if (mode === 0) photo = await captureDeliveryPhoto()
      }
      if (this._unloaded) return
      const confirmed = await new Promise(resolve => wx.showModal({
        title: '确认送达', content: photo ? '照片将随订单发给买家。请确认只拍到商品和交接点，没有人脸、门牌或个人信息。'
          : '确定商品已到达约定的交接位置？本次不会上传照片。',
        success: res => resolve(res.confirm === true), fail: () => resolve(false)
      }))
      if (confirmed && !this._unloaded) await this.doUpdate('DELIVERED', '', photo)
    } catch (error) {
      if (!canceled(error) && !this._unloaded) wx.showToast({ title: error.message || '拍照未成功，可重试或选择不拍照', icon: 'none' })
    } finally { this._choosing = false }
  },
  async viewDeliveryPhoto() {
    if (!this._visible || !this.data.order?.hasDeliveryPhoto || this.data.photoLoading) return
    const session = this._session
    const current = () => this._visible && this._session === session && !this._unloaded
    this.setData({ photoLoading: true })
    try {
      const result = await api.request('getOrderDeliveryPhoto', { orderId: this.data.orderId })
      if (!current()) return
      const file = await writeDeliveryPreview(result.imageBase64)
      if (!current()) return removeDeliveryPreview(file)
      removeDeliveryPreview(this._photoFile)
      this._photoFile = file
      wx.previewImage({ urls: [file], showmenu: false, fail: () => wx.showToast({ title: '无法打开照片，请重试', icon: 'none' }) })
    } catch (error) {
      if (current()) wx.showToast({ title: error.message || '暂时无法查看送达照片，可重试', icon: 'none' })
    } finally { if (!this._unloaded) this.setData({ photoLoading: false }) }
  },
  async doUpdate(status, rejectReason, photo) {
    if (!this._visible || this.data.linkError || this.data.updating) return
    const session = this._session
    const current = () => this._visible && this._session === session
    clearTimeout(this._refresh)
    this.setData({ updating: true })
    wx.showLoading({ title: '处理中' })
    try {
      // 先等页面已发出的只读请求结束，防止它晚到覆盖写操作的结果。
      if (this._loading && this._loading.session === session) await this._loading.promise
      if (!current()) return
      const params = { orderId: this.data.orderId, status }
      if (rejectReason) params.rejectReason = rejectReason
      if (photo) params.deliveryPhotoBase64 = photo
      const raw = await api.request('updateOrderStatus', params)
      if (!current()) return
      if (raw && raw.status) this.applyOrder(raw)
      else await this.loadOrder(true)
      if (!current()) return
      if (raw && raw.status === 'TIMEOUT_CLOSED') wx.showToast({ title: '订单已超时关闭', icon: 'none' })
      else wx.showToast({ title: '操作成功' })
    } catch (error) {
      if (current()) {
        wx.showToast({ title: error.message || '操作失败', icon: 'none' })
        await this.loadOrder(true)
      }
    } finally {
      wx.hideLoading()
      this.setData({ updating: false })
      this.scheduleRefresh()
    }
  },
  reorder() {
    const order = this.data.order
    if (!order || this.data.merchantMode || !order.storeId || !order.items.length) return
    wx.navigateTo({ url: backend.withBackend(`/pages/store/index?id=${encodeURIComponent(order.storeId)}&reorderId=${encodeURIComponent(order._id)}`) })
  },
  callMerchant() {
    if (!this.data.order.phone) return
    wx.makePhoneCall({ phoneNumber: this.data.order.phone })
  },
  goOrders() { wx.switchTab({ url: '/pages/orders/index' }) }
})
