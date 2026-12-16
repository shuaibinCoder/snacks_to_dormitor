const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { money } = require('../../utils/format')

const POLL_DELAY = 12000
const ALERT_PREFS = 'merchant_shift_alerts'
const ALERT_CALLBACK_TIMEOUT = 4000
const MAX_REMEMBERED_ALERTS = 300
const ALERT_SOUNDS = [
  { key: 'chime', label: '短提示音', path: '/audio/order-chime.m4a' },
  { key: 'double', label: '双响提示', path: '/audio/order-double.m4a' },
  { key: 'voice', label: '语音 · 你有新订单来了', path: '/audio/order-voice.m4a' }
]
const ALERT_VIBRATIONS = [
  { key: 'short', label: '短震' },
  { key: 'long', label: '长震' }
]

function readAlertPrefs() {
  try {
    const value = wx.getStorageSync(ALERT_PREFS)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch (error) { console.warn('读取接单提醒设置失败', error) }
  return {}
}

function alertPrefsView(prefs) {
  return {
    soundEnabled: !!prefs.sound,
    vibrationEnabled: !!prefs.vibration,
    soundIndex: Math.max(0, ALERT_SOUNDS.findIndex(item => item.key === prefs.soundStyle)),
    soundVolume: Number.isFinite(prefs.soundVolume) ? Math.round(Math.max(0, Math.min(100, prefs.soundVolume))) : 100,
    vibrationIndex: Math.max(0, ALERT_VIBRATIONS.findIndex(item => item.key === prefs.vibrationStyle))
  }
}

function pendingCount(stats) {
  return Number(stats.pending === undefined ? stats.pendingOrders : stats.pending) || 0
}

function rememberedOrders(key) {
  try {
    const saved = wx.getStorageSync(key)
    if (Array.isArray(saved)) return new Set(saved.slice(-MAX_REMEMBERED_ALERTS))
  } catch (error) { console.warn('读取接单提醒记录失败', error) }
  return new Set()
}

function alertError(error) {
  const message = error && (error.errMsg || error.message) || '微信未返回具体原因'
  const code = error && (error.errCode === undefined ? error.code : error.errCode)
  return `${message}${code === undefined || code === null ? '' : `（${code}）`}`.slice(0, 140)
}

Page({
  data: {
    store: null, unreadCount: 0, stats: { pending: 0, delivering: 0, todayOrders: 0, lowStock: 0 },
    todayAmountText: '0.00', oldestWait: '', noticeText: '', noticeOrderId: '', refreshError: '',
    ...alertPrefsView({}),
    soundNames: ALERT_SOUNDS.map(item => item.label), vibrationNames: ALERT_VIBRATIONS.map(item => item.label),
    soundFeedback: '', vibrationFeedback: '', toggling: false
  },
  onShow() {
    this._alertPrefs = readAlertPrefs()
    this.setData({ ...alertPrefsView(this._alertPrefs), soundFeedback: '', vibrationFeedback: '' })
    this._visible = true
    return this.refresh(true)
  },
  onHide() { this.stop() },
  onUnload() { this.stop() },
  stop() {
    this._visible = false
    this._session = (this._session || 0) + 1
    clearTimeout(this._poll)
    this.releaseAlertAudio()
    this.clearAlertVibrationRequest()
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
        let [stats, unread] = await Promise.all([
          api.request('getMerchantStats'),
          api.request('getUnreadNotificationCount').catch(() => null)
        ])
        if (!current()) return
        const liveStore = { ...store }
        if (typeof stats.isOpen === 'boolean') liveStore.isOpen = stats.isOpen
        if (stats.platformStatus) liveStore.platformStatus = stats.platformStatus
        const java = backend.provider() === 'cloudrun'
        let detailsError = ''
        // 旧版 Java 统计只返回笔数，不能用笔数判断哪些订单已经提醒过。
        if (java && this.canMonitor(liveStore) && pendingCount(stats) > 0 && !Array.isArray(stats.pendingOrderIds)) {
          try {
            const orders = await api.request('listOrders', { role: 'merchant' })
            if (!Array.isArray(orders)) throw new Error('订单列表返回格式不正确')
            stats = { ...stats, pendingOrderIds: orders.filter(order => order && order.storeId === liveStore._id && order.status === 'CREATED').map(order => order._id) }
          } catch (error) {
            detailsError = `读取待接单明细失败：${error.message || '请稍后重试'}`
          }
        }
        if (!current()) return
        this.setData({ store: liveStore })
        this.applyStats(liveStore, stats, java, detailsError)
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
  applyStats(store, stats, java, detailsError) {
    const pending = pendingCount(stats)
    const ids = Array.isArray(stats.pendingOrderIds)
      ? [...new Set(stats.pendingOrderIds.filter(id => typeof id === 'string' && !!id))] : null
    const key = backend.cacheKey(`merchant_reminded_orders:${store._id}`)
    if (!this._seen || this._seen.key !== key) this._seen = { key, ids: rememberedOrders(key), initialized: false, pending: 0 }
    const seen = this._seen
    const firstSnapshot = !seen.initialized
    const fresh = ids ? ids.filter(id => !seen.ids.has(id)) : []
    const newlyPending = ids ? fresh.length : (!java && !firstSnapshot ? Math.max(0, pending - seen.pending) : 0)
    seen.initialized = true
    seen.pending = pending
    const started = Number(stats.oldestPendingCreatedAt)
    const minutes = started > 0 ? Math.floor(Math.max(0, (Number(stats.serverTime) || Date.now()) - started) / 60000) : 0
    const oldestWait = started > 0 && pending ? (minutes ? `最早一单已等 ${minutes} 分钟` : '最早一单等待不足 1 分钟') : ''
    const patch = { stats: { ...stats, pending }, todayAmountText: money(stats.todayAmount), oldestWait, refreshError: detailsError || '' }
    const alert = newlyPending > 0 && this.canMonitor(store)
    if (alert) {
      patch.noticeText = firstSnapshot ? `还有 ${newlyPending} 笔待接单` : `收到 ${newlyPending} 笔待接新订单`
      patch.noticeOrderId = fresh[0] || ''
      // 只记已提示的订单，打烊时看到待接单不能算已提醒。按后端、店铺分开保存。
      if (fresh.length) {
        for (const id of fresh.slice().reverse()) seen.ids.add(id)
        const recent = Array.from(seen.ids).slice(-MAX_REMEMBERED_ALERTS)
        seen.ids = new Set(recent)
        try { wx.setStorageSync(key, recent) } catch (error) { console.warn('保存接单提醒记录失败', error) }
      }
    } else if (!pending || !this.canMonitor(store) || (ids && this.data.noticeOrderId && !ids.includes(this.data.noticeOrderId))) {
      patch.noticeText = ''
      patch.noticeOrderId = ''
    }
    this.setData(patch)
    // 试听 / 试震与新单共用设备调用，任一通道失败不影响新单卡片或另一通道。
    if (alert && this.data.vibrationEnabled) this.runAlertVibration()
    if (alert && this.data.soundEnabled) this.playAlertSound()
  },
  releaseAlertAudio() {
    clearTimeout(this._soundTimer)
    const audio = this._audio
    this._audio = null
    if (audio) {
      try { audio.destroy() } catch (error) { console.warn('提示音资源清理失败', error) }
    }
  },
  playAlertSound() {
    if (!this._visible) return
    this.releaseAlertAudio()
    const sound = ALERT_SOUNDS[this.data.soundIndex] || ALERT_SOUNDS[0]
    const volume = this.data.soundVolume
    if (volume === 0) {
      this.setData({ soundFeedback: '提示音音量为 0%，调高后可播放。' })
      return
    }
    if (typeof wx.createInnerAudioContext !== 'function') {
      this.setData({ soundFeedback: '当前微信不支持小程序音频播放。' })
      return
    }
    this.setData({ soundFeedback: '正在请求播放…' })
    try {
      const audio = wx.createInnerAudioContext()
      this._audio = audio
      const current = () => this._visible && this._audio === audio
      this._soundTimer = setTimeout(() => {
        if (current()) {
          this.setData({ soundFeedback: '微信未确认播放开始，请重试。' })
          this.releaseAlertAudio()
        }
      }, ALERT_CALLBACK_TIMEOUT)
      audio.onPlay(() => {
        if (!current()) return
        clearTimeout(this._soundTimer)
        this.setData({ soundFeedback: '微信已开始播放；如果没听到，请检查媒体音量或蓝牙输出。' })
      })
      audio.onError(error => {
        if (!current()) return
        this.setData({ soundFeedback: `播放失败：${alertError(error)}` })
        this.releaseAlertAudio()
      })
      audio.onEnded(() => { if (current()) this.releaseAlertAudio() })
      audio.volume = volume / 100
      audio.src = sound.path
      if (current()) audio.play()
    } catch (error) {
      this.setData({ soundFeedback: `播放失败：${alertError(error)}` })
      this.releaseAlertAudio()
    }
  },
  clearAlertVibrationRequest() {
    this._vibrationRequest = null
    clearTimeout(this._vibrationTimer)
  },
  runAlertVibration() {
    if (!this._visible) return
    this.clearAlertVibrationRequest()
    const request = {}
    this._vibrationRequest = request
    const current = () => this._visible && this._vibrationRequest === request
    const finish = message => {
      if (!current()) return
      this.clearAlertVibrationRequest()
      this.setData({ vibrationFeedback: message })
    }
    const mode = ALERT_VIBRATIONS[this.data.vibrationIndex] || ALERT_VIBRATIONS[0]
    const useLong = mode.key === 'long'
    if (typeof (useLong ? wx.vibrateLong : wx.vibrateShort) !== 'function') {
      finish(`当前微信不支持小程序${mode.label}。`)
      return
    }
    this.setData({ vibrationFeedback: '正在请求震动…' })
    this._vibrationTimer = setTimeout(() => finish('微信未返回震动结果，请重试。'), ALERT_CALLBACK_TIMEOUT)
    const runLong = fallback => {
      const failure = error => finish(`${fallback ? '短震等级不支持，备用长震也失败' : '长震失败'}：${alertError(error)}`)
      const success = () => finish(fallback ? '短震等级不支持，微信已接受备用长震请求。' : '微信已接受长震请求；实际震感以手机为准。')
      try { wx.vibrateLong({ success, fail: failure }) } catch (error) { failure(error) }
    }
    if (useLong) return runLong(false)

    let tryingLong = false
    const shortFailure = error => {
      if (!current() || tryingLong) return
      const detail = alertError(error)
      if (/style is not support|不支持设置震动等级/i.test(detail) && typeof wx.vibrateLong === 'function') {
        tryingLong = true
        runLong(true)
      } else finish(`震动失败：${detail}`)
    }
    try {
      wx.vibrateShort({
        type: 'medium',
        success: () => { if (!tryingLong) finish('微信已接受短震请求；实际震感以手机为准。') },
        fail: shortFailure
      })
    } catch (error) { shortFailure(error) }
  },
  saveAlertPreference(event) {
    const key = event.currentTarget.dataset.kind
    if (key !== 'sound' && key !== 'vibration') return
    const enabled = !!event.detail.value
    if (!enabled && key === 'sound') this.releaseAlertAudio()
    if (!enabled && key === 'vibration') this.clearAlertVibrationRequest()
    this.updateAlertPrefs({ [key]: enabled }, { [`${key}Feedback`]: '' })
  },
  selectAlertSound(event) {
    const choice = ALERT_SOUNDS[Number(event.detail.value)]
    if (!choice) return
    this.releaseAlertAudio()
    this.updateAlertPrefs({ soundStyle: choice.key }, { soundFeedback: '' })
  },
  changeAlertVolume(event) {
    const volume = Number(event.detail.value)
    if (!Number.isFinite(volume)) return
    this.releaseAlertAudio()
    this.updateAlertPrefs({ soundVolume: Math.round(Math.max(0, Math.min(100, volume))) }, { soundFeedback: '' })
  },
  selectAlertVibration(event) {
    const choice = ALERT_VIBRATIONS[Number(event.detail.value)]
    if (!choice) return
    this.clearAlertVibrationRequest()
    this.updateAlertPrefs({ vibrationStyle: choice.key }, { vibrationFeedback: '' })
  },
  updateAlertPrefs(patch, feedback) {
    const prefs = { ...(this._alertPrefs || readAlertPrefs()), ...patch }
    this._alertPrefs = prefs
    this.setData({ ...alertPrefsView(prefs), ...feedback })
    try { wx.setStorageSync(ALERT_PREFS, prefs) } catch (error) { console.warn('保存接单提醒设置失败', error) }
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
