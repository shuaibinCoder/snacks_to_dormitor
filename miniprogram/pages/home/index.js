const api = require('../../utils/api')
const backend = require('../../utils/backend')
const location = require('../../utils/campus-location')
const { ALL_CAMPUSES, campusOptions, validPoint, distanceKm, nearbyCampuses, NEARBY_CAMPUS_RADIUS_KM, CAMPUS_DEPARTURE_KM } = require('../../utils/campus')
const { decorateStore } = require('../../utils/format')
const { refreshUnreadBadge } = require('../../utils/notifications')

// 候选会过期，用户手选的浏览校区不会。回访检查只在冷启动或离开较久后尝试。
const NEARBY_MATCH_TTL_MS = 10 * 60 * 1000
const AWAY_FOR_AUTO_CHECK_MS = 30 * 60 * 1000
const AUTO_CHECK_KEY = 'snacks_home_campus_auto_check'

Page({
  data: {
    forwardingStore: false, query: '', stores: [], loading: true, searched: false, loadError: false,
    campusId: '', campusLabel: '选择校区', campusChoices: [], campusMenuOpen: false,
    showNearby: false, locating: false, nearbyChecked: false, nearbyRadiusKm: NEARBY_CAMPUS_RADIUS_KM,
    autoCheckEnabled: false, offerAutoCheck: false, missingLastCampus: false, suggestCampusSwitch: false
  },

  onLoad(options = {}) {
    if (options.storeId) {
      this.setData({ forwardingStore: true })
      wx.navigateTo({ url: `/pages/store/index?id=${encodeURIComponent(options.storeId)}`,
        fail: () => this.setData({ forwardingStore: false }) })
    }
  },

  onShow() {
    if (this.data.forwardingStore && this._hidden) this.setData({ forwardingStore: false })
    const returningAfterLongAway = this._hiddenAt != null && Date.now() - this._hiddenAt >= AWAY_FOR_AUTO_CHECK_MS
    this._autoCheckOnRefresh = !this._hasShown || returningAfterLongAway
    this._hasShown = true
    this._hidden = false
    this._hiddenAt = null
    this.expireNearbyMatch()
    refreshUnreadBadge()
    return this.refreshHome()
  },

  onHide() {
    this._hidden = true
    this._hiddenAt = Date.now()
    if (this._autoChecking) this.invalidateNearbyRequest()
    this.closeCampusMenu()
  },

  onUnload() {
    this._campusSequence = (this._campusSequence || 0) + 1
    this._storeSequence = (this._storeSequence || 0) + 1
    this.invalidateNearbyRequest()
    this.clearNearbyMatch()
  },

  onPullDownRefresh() {
    this.refreshHome().finally(() => wx.stopPullDownRefresh())
  },

  async refreshHome() {
    const sequence = this._campusSequence = (this._campusSequence || 0) + 1
    try {
      // 旧后端兼容；临时失败不更改已知的浏览模式。
      const discovery = await api.request('getCampusDiscovery').catch(async () => ({
        campuses: await api.request('listCampuses'), nearbyEnabled: this.data.showNearby
      }))
      if (sequence !== this._campusSequence) return
      this._campuses = campusOptions(discovery.campuses)
      const showNearby = discovery.nearbyEnabled === true
      if (!showNearby && this.data.showNearby) {
        this.invalidateNearbyRequest()
        this.clearNearbyMatch()
        this.setData({ locating: false })
      }
      this.syncCampusChoices(showNearby)
    } catch (error) {
      if (sequence !== this._campusSequence) return
      // 网络异常不等于管理员下线了校区；保留之前成功加载的校区数据。
      this.syncCampusChoices()
    }
    const loadingStores = this.loadStores()
    if (this._autoCheckOnRefresh && !this._hidden) {
      this._autoCheckOnRefresh = false
      this.checkNearbyOnReturn()
    }
    await loadingStores
  },

  syncCampusChoices(showNearby = this.data.showNearby) {
    const campuses = this._campuses || []
    if (this._nearbyMatch && Date.now() >= this._nearbyMatch.expiresAt) this.clearNearbyMatch()
    const match = showNearby && this._nearbyMatch
    const byId = new Map(campuses.map(item => [item._id, item]))
    const choices = showNearby ? (match ? match.ids.map(id => byId.get(id)).filter(validPoint) : []) : campuses
    const remembered = wx.getStorageSync(backend.cacheKey('snacks_home_campus'))
    const saved = remembered && typeof remembered.campusId === 'string' ? remembered.campusId : null
    const current = byId.get(saved) || (!showNearby && saved === null && choices.length === 1 ? choices[0] : null)
    const missingLastCampus = Boolean(this._campuses && saved && !current)
    const autoCheckEnabled = wx.getStorageSync(backend.cacheKey(AUTO_CHECK_KEY)) === true
    const suggestCampusSwitch = Boolean(autoCheckEnabled && current && match && match.departedCampusId === current._id &&
      choices.some(item => item._id !== current._id))
    const defaultLabel = missingLastCampus ? '选择校区' : showNearby ? (choices.length ? '选择附近校区' : '定位找校区') : ALL_CAMPUSES.label
    this.setData({ showNearby, nearbyChecked: !!match, campusChoices: showNearby ? choices : [ALL_CAMPUSES, ...choices],
      campusId: current ? current._id : '', campusLabel: current ? current.label : defaultLabel,
      autoCheckEnabled, offerAutoCheck: showNearby && (autoCheckEnabled || (location.available() && Boolean(current || match))),
      missingLastCampus, suggestCampusSwitch })
  },

  invalidateNearbyRequest() {
    this._locationSequence = (this._locationSequence || 0) + 1
    this._autoChecking = false
  },

  clearNearbyMatch() {
    if (this._nearbyTimer != null) clearTimeout(this._nearbyTimer)
    this._nearbyTimer = null
    this._nearbyMatch = null
  },

  expireNearbyMatch() {
    if (!this._nearbyMatch || Date.now() < this._nearbyMatch.expiresAt) return
    this.clearNearbyMatch()
    this.syncCampusChoices()
  },

  showCampusMenu() {
    this.expireNearbyMatch()
    this.setData({ campusMenuOpen: true })
  },

  dismissCampusSuggestion() {
    if (this._nearbyMatch) this._nearbyMatch.departedCampusId = ''
    this.setData({ suggestCampusSwitch: false })
  },

  setAutoCheck(event) {
    if (!this.data.showNearby || !this.data.offerAutoCheck) return
    const enabled = event.detail.value === true
    wx.setStorageSync(backend.cacheKey(AUTO_CHECK_KEY), enabled)
    if (!enabled) {
      if (this._autoChecking) this.invalidateNearbyRequest()
      this.dismissCampusSuggestion()
    }
    this.syncCampusChoices()
  },

  async checkNearbyOnReturn() {
    if (!this.data.showNearby || !this.data.autoCheckEnabled || !this.data.campusId ||
        !location.available() || this.data.locating || this._hidden || this._autoChecking) return
    if (this._lastLocationAt != null && Date.now() - this._lastLocationAt < AWAY_FOR_AUTO_CHECK_MS) return
    const campusId = this.data.campusId
    if (!(this._campuses || []).some(item => item._id === campusId && validPoint(item))) return
    this.invalidateNearbyRequest()
    const sequence = this._locationSequence
    this._autoChecking = true
    const isCurrent = () => sequence === this._locationSequence && !this._hidden && this.data.showNearby &&
      this.data.autoCheckEnabled && campusId === this.data.campusId
    try {
      if (!(await location.canCheckSilently()) || !isCurrent()) return
      this._lastLocationAt = Date.now()
      const point = await location.getPoint()
      if (isCurrent() && validPoint(point)) this.applyNearbyMatch(point, campusId)
    } catch (error) {
      // 自动检查失败时不弹窗、不改变浏览校区。
    } finally {
      if (sequence === this._locationSequence) this._autoChecking = false
    }
  },

  applyNearbyMatch(point, checkedCampusId) {
    const campuses = this._campuses || []
    const choices = nearbyCampuses(point, campuses)
    const checkedCampus = campuses.find(item => item._id === checkedCampusId)
    const departed = validPoint(checkedCampus) && distanceKm(point, checkedCampus) > CAMPUS_DEPARTURE_KM &&
      choices.some(item => item._id !== checkedCampusId)
    this.clearNearbyMatch()
    this._nearbyMatch = { ids: choices.map(item => item._id), expiresAt: Date.now() + NEARBY_MATCH_TTL_MS,
      departedCampusId: departed ? checkedCampusId : '' }
    this._nearbyTimer = setTimeout(() => this.expireNearbyMatch(), NEARBY_MATCH_TTL_MS)
    this.syncCampusChoices()
  },

  async loadStores() {
    const sequence = this._storeSequence = (this._storeSequence || 0) + 1
    const query = this.data.query.trim()
    const campusId = query ? '' : this.data.campusId
    if (!query && !campusId && (this.data.showNearby || this.data.missingLastCampus)) {
      this.setData({ stores: [], loading: false, loadError: false, searched: false })
      return
    }
    const labels = new Map((this._campuses || []).map(item => [item._id, item.label]))
    this.setData({ loading: true, loadError: false, searched: !!query })
    try {
      const stores = await api.request('listStores', query ? { query } : (campusId ? { campusId } : {}))
      if (sequence !== this._storeSequence) return
      this.setData({ stores: stores.map(item => ({ ...decorateStore(item), campusLabel: labels.get(item.campusId) || '' })), loading: false })
    } catch (error) {
      if (sequence !== this._storeSequence) return
      this.setData({ stores: [], loading: false, loadError: true })
      wx.showToast({ title: error.message || '加载失败', icon: 'none' })
    }
  },

  onInput(event) {
    this.setData({ query: event.detail.value })
  },

  onSearch() {
    return this.loadStores()
  },

  clearSearch() {
    this.setData({ query: '' })
    return this.loadStores()
  },

  toggleCampusMenu() {
    if (this.data.campusMenuOpen) this.closeCampusMenu()
    else this.showCampusMenu()
  },
  closeCampusMenu() { if (this.data.campusMenuOpen) this.setData({ campusMenuOpen: false }) },

  changeCampus(event) {
    const { id } = event.currentTarget.dataset
    return this.selectCampus(this.data.campusChoices.find(item => item._id === id))
  },

  selectCampus(campus) {
    this.expireNearbyMatch()
    if (!campus || !this.data.campusChoices.some(item => item._id === campus._id)) return
    if (this._autoChecking) this.invalidateNearbyRequest()
    this.dismissCampusSuggestion()
    wx.setStorageSync(backend.cacheKey('snacks_home_campus'), { campusId: campus._id })
    this.syncCampusChoices()
    this.setData({ campusMenuOpen: false, query: '' })
    return this.loadStores()
  },

  async findNearby() {
    if (!this.data.showNearby || this.data.locating) return
    if (!location.included) return wx.showToast({ title: '附近校区定位暂未开通', icon: 'none' })
    if (!location.available()) return wx.showToast({ title: '当前微信不支持定位，可直接搜店', icon: 'none' })
    if (!(this._campuses || []).some(validPoint)) return wx.showToast({ title: '暂无可推荐的校区，可直接搜店', icon: 'none' })
    this.invalidateNearbyRequest()
    const sequence = this._locationSequence
    this._lastLocationAt = Date.now()
    this.setData({ locating: true })
    try {
      const point = await location.getPoint()
      if (sequence !== this._locationSequence || !this.data.showNearby) return
      if (!validPoint(point)) throw new Error('无有效位置')
      this.applyNearbyMatch(point)
      if (!this._hidden) this.showCampusMenu()
    } catch (error) {
      if (sequence === this._locationSequence && !this._hidden) {
        wx.showToast({ title: '暂未获取定位，可继续逛店或搜店', icon: 'none' })
      }
    } finally {
      if (sequence === this._locationSequence) this.setData({ locating: false })
    }
  },

  openStore(event) {
    wx.navigateTo({ url: `/pages/store/index?id=${encodeURIComponent(event.currentTarget.dataset.id)}` })
  },

  async goOpenStore() {
    try {
      const identity = await api.request('getMyIdentity')
      const approvedStore = identity.store && identity.store.approvalStatus === 'APPROVED'
      wx.navigateTo({ url: approvedStore ? '/pages/merchant/index' : '/pages/merchant-apply/index' })
    } catch (error) {
      wx.showToast({ title: error.message || '身份加载失败', icon: 'none' })
    }
  },

  onShareAppMessage() {
    return {
      title: '宿舍里的零食铺，搜店名就能下单',
      path: backend.withBackend('/pages/home/index')
    }
  }
})
