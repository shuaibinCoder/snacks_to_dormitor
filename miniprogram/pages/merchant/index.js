const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { money } = require('../../utils/format')

const POLL_DELAY = 12000
const ALERT_PREFS = 'merchant_shift_alerts'

Page({
  data: {
    store: null, unreadCount: 0, stats: { pending: 0, delivering: 0, todayOrders: 0, lowStock: 0 },
    todayAmountText: '0.00', oldestWait: '', noticeText: '', noticeOrderId: '', refreshError: '',
    soundEnabled: false, vibrationEnabled: false, toggling: false
  },
  onShow() {
    const prefs = wx.getStorageSync(ALERT_PREFS) || {}
    this.setData({ soundEnabled: !!prefs.sound, vibrationEnabled: !!prefs.vibration })
    this._visible = true
    return this.refresh(true)
  },
  onHide() { this.stop() },
  onUnload() { this.stop() },
  stop() {
    this._visible = false
    this._session = (this._session || 0) + 1
    clearTimeout(this._poll)
    if (this._audio) { this._audio.destroy(); this._audio = null }
  },
  onPullDownRefresh() { this.refresh(true).finally(() => wx.stopPullDownRefresh()) },
  canMonitor(store) {
    return this._visible && store && store.approvalStatus === 'APPROVED' && !!store.isOpen
      && (!store.platformStatus || store.platformStatus === 'ACTIVE')
  },
  schedule() {
    clearTimeout(this._poll)
    if (this.canMonitor(this.data.store) && !this.data.toggling) {
      this._poll = setTimeout(() => this.refresh(), POLL_DELAY)
    }
  },
  refresh(full = false) {
    if (!this._visible) return Promise.resolve()
    const session = this._session
    if (this._loading && this._loading.session === session) return this._loading.promise
    const current = () => this._visible && this._session === session
    const promise = (async () => {
      try {
        const store = full ? await api.request('getMyStore') : this.data.store
        if (!current()) return
        if (!store || store.approvalStatus !== 'APPROVED') {
          this.setData({ store: null })
          return wx.redirectTo({ url: '/pages/merchant-apply/index' })
        }
        if (full) this.setData({ store })
        const [stats, unread] = await Promise.all([
          api.request('getMerchantStats'),
          api.request('getUnreadNotificationCount').catch(() => null)
        ])
        if (!current()) return
        const liveStore = { ...store }
        if (typeof stats.isOpen === 'boolean') liveStore.isOpen = stats.isOpen
        if (stats.platformStatus) liveStore.platformStatus = stats.platformStatus
        this.setData({ store: liveStore })
        this.applyStats(liveStore, stats)
        if (unread) this.setData({ unreadCount: Number(unread.total) || 0 })
      } catch (error) {
        if (current()) this.setData({ refreshError: error.message || '刷新失败，请稍后重试' })
      }
    })().finally(() => {
      if (this._loading && this._loading.promise === promise) this._loading = null
      if (current()) this.schedule()
    })
    this._loading = { session, promise }
    return promise
  },
  applyStats(store, stats) {
    const pending = Number(stats.pending === undefined ? stats.pendingOrders : stats.pending) || 0
    const ids = Array.isArray(stats.pendingOrderIds) ? stats.pendingOrderIds : null
    const key = `${backend.namespace()}:${store._id}`
    if (!this._seen || this._seen.key !== key) this._seen = { key, ids: new Set(), initialized: false, pending: 0 }
    const seen = this._seen
    const fresh = ids && seen.initialized ? ids.filter(id => !seen.ids.has(id)) : []
    const newlyPending = ids ? fresh.length : (seen.initialized ? Math.max(0, pending - seen.pending) : 0)
    if (ids) ids.forEach(id => seen.ids.add(id))
    // 保留近期 ID，避免在待接单列表边界变动时把旧单当新单。
    if (seen.ids.size > 300) seen.ids = new Set(Array.from(seen.ids).slice(-200))
    seen.initialized = true
    seen.pending = pending
    const started = Number(stats.oldestPendingCreatedAt)
    const minutes = started > 0 ? Math.floor(Math.max(0, (Number(stats.serverTime) || Date.now()) - started) / 60000) : 0
    const oldestWait = started > 0 && pending ? (minutes ? `最早一单已等 ${minutes} 分钟` : '最早一单等待不足 1 分钟') : ''
    const patch = { stats: { ...stats, pending }, todayAmountText: money(stats.todayAmount), oldestWait, refreshError: '' }
    const alert = newlyPending > 0 && this.canMonitor(store)
    if (alert) {
      patch.noticeText = `收到 ${newlyPending} 笔待接新订单`
      patch.noticeOrderId = fresh[0] || ''
    } else if (!pending || !this.canMonitor(store) || (ids && this.data.noticeOrderId && !ids.includes(this.data.noticeOrderId))) {
      patch.noticeText = ''
      patch.noticeOrderId = ''
    }
    this.setData(patch)
    // 手机不支持其中一个音效 API 时，仍保留新单卡片、数量和另一种提示。
    if (alert && this.data.vibrationEnabled && typeof wx.vibrateShort === 'function') {
      try { wx.vibrateShort({ type: 'medium', fail() {} }) } catch (error) { console.warn('新单震动不可用', error) }
    }
    if (alert && this.data.soundEnabled && typeof wx.createInnerAudioContext === 'function') {
      try {
        if (!this._audio) {
          this._audio = wx.createInnerAudioContext()
          this._audio.src = '/audio/order-chime.m4a'
          this._audio.onError(error => console.warn('新单提示音播放失败', error))
        }
        this._audio.stop()
        this._audio.play()
      } catch (error) { console.warn('新单提示音不可用', error) }
    }
  },
  saveAlertPreference(event) {
    const key = event.currentTarget.dataset.kind
    if (key !== 'sound' && key !== 'vibration') return
    const enabled = !!event.detail.value
    const prefs = wx.getStorageSync(ALERT_PREFS) || {}
    wx.setStorageSync(ALERT_PREFS, { ...prefs, [key]: enabled })
    this.setData({ [`${key}Enabled`]: enabled })
  },
  async toggleOpen() {
    if (!this.data.store || this.data.toggling) return
    if (this.data.store.platformStatus && this.data.store.platformStatus !== 'ACTIVE') return
    const willOpen = !this.data.store.isOpen
    clearTimeout(this._poll)
    // 让切换营业状态前发出的查询失效，避免用旧营业状态覆盖最新结果。
    this._session = (this._session || 0) + 1
    this.setData({ toggling: true })
    try {
      const store = await api.request('setStoreOpen', { storeId: this.data.store._id, isOpen: willOpen })
      if (store && typeof store === 'object') this.setData({ store })
      if (this._visible) wx.showToast({ title: willOpen ? '已开始营业' : '已打烊' })
    } catch (error) {
      if (this._visible) wx.showToast({ title: error.message || '更新营业状态失败', icon: 'none' })
    } finally {
      this.setData({ toggling: false })
      await this.refresh(true)
    }
  },
  openNewOrder() {
    const id = this.data.noticeOrderId
    wx.navigateTo({ url: id ? `/pages/order/index?id=${encodeURIComponent(id)}&mode=merchant` : '/pages/merchant-products/index?tab=orders' })
  },
  goMessages() { wx.navigateTo({ url: '/pages/messages/index' }) },
  go(event) { wx.navigateTo({ url: event.currentTarget.dataset.url }) },
  previewStore() { if (this.data.store) wx.navigateTo({ url: `/pages/store/index?id=${this.data.store._id}` }) },
  onShareAppMessage() {
    const store = this.data.store
    return store ? { title: `${store.name}｜零食送到寝室`, path: backend.withBackend(`/pages/store/index?id=${store._id}`) } : { title: '宿舍补给站' }
  }
})
