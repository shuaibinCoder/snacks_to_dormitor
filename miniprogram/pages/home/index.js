const api = require('../../utils/api')
const backend = require('../../utils/backend')
const location = require('../../utils/campus-location')
const { ALL_CAMPUSES, campusOptions, validPoint, NEARBY_CAMPUS_RADIUS_KM } = require('../../utils/campus')
const { matchCampusIds, queryAvailableStores } = require('../../utils/nearby-visit')
const { decorateStore } = require('../../utils/format')
const { refreshUnreadBadge } = require('../../utils/notifications')

// 附近结果会过期，用户手选的浏览校区不会。
const NEARBY_MATCH_TTL_MS = 10 * 60 * 1000

Page({
  data: {
    forwardingStore: false, query: '', stores: [], loading: true, searched: false, loadError: false,
    campusId: '', campusLabel: '选择校区', campusChoices: [], campusMenuOpen: false,
    showNearby: false, locating: false, nearbyChecked: false, nearbyRadiusKm: NEARBY_CAMPUS_RADIUS_KM,
    nearbyState: '', nearbyStores: [], missingLastCampus: false, suggestCampusSwitch: false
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
    this._hidden = false
    this.expireNearbyMatch()
    refreshUnreadBadge()
    return this.refreshHome()
  },

  onHide() {
    this._hidden = true
    this.closeCampusMenu()
  },

  onUnload() {
    this._campusSequence = (this._campusSequence || 0) + 1
    this._storeSequence = (this._storeSequence || 0) + 1
    this.invalidateNearbyRequest()
    this.clearNearbyMatch()
  },

  onPullDownRefresh() {
    const visit = typeof getApp === 'function' ? getApp()?.refreshNearbyVisit?.() : null
    this.refreshHome(visit).finally(() => wx.stopPullDownRefresh())
  },

  async refreshHome(visit = typeof getApp === 'function' ? getApp()?.nearbyVisit : null) {
    const sequence = this._campusSequence = (this._campusSequence || 0) + 1
    if (visit && this._appliedVisit !== visit && this.data.showNearby && !this.data.locating) {
      this.setData({ nearbyState: 'checking', nearbyStores: [] })
    }
    try {
      // 旧后端兼容；临时失败不更改已知的浏览模式。
      const discovery = await (visit ? visit.discovery : api.request('getCampusDiscovery').catch(() => null)) || {
        campuses: await api.request('listCampuses'), nearbyEnabled: this.data.showNearby
      }
      if (sequence !== this._campusSequence) return
      this._campuses = campusOptions(discovery.campuses)
      const showNearby = discovery.nearbyEnabled === true
      if (!showNearby && this.data.showNearby) {
        this.invalidateNearbyRequest()
        this.clearNearbyMatch()
        this.setData({ locating: false, nearbyState: '', nearbyStores: [] })
      }
      this.syncCampusChoices(showNearby)
    } catch (error) {
      if (sequence !== this._campusSequence) return
      // 网络异常不等于管理员下线了校区；保留之前成功加载的校区数据。
      this.syncCampusChoices()
    }
    const loadingStores = this.loadStores()
    if (this.data.showNearby && visit && this._appliedVisit !== visit && !this.data.locating) {
      this.setData({ nearbyState: 'checking', nearbyStores: [] })
      const locationSequence = this._locationSequence
      visit.result.then(result => {
        if (!result || sequence !== this._campusSequence || this._hidden || !this.data.showNearby ||
            this.data.locating || locationSequence !== this._locationSequence) return
        this._appliedVisit = visit
        this.showNearbyResult(result)
      })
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
    const suggestCampusSwitch = Boolean(current && match && match.departedCampusId === current._id &&
      choices.some(item => item._id !== current._id))
    const defaultLabel = missingLastCampus ? '选择校区' : showNearby ? (choices.length ? '选择附近校区' : '定位找校区') : ALL_CAMPUSES.label
    this.setData({ showNearby, nearbyChecked: !!match, campusChoices: showNearby ? choices : [ALL_CAMPUSES, ...choices],
      campusId: current ? current._id : '', campusLabel: current ? current.label : defaultLabel,
      missingLastCampus, suggestCampusSwitch })
  },

  invalidateNearbyRequest() {
    this._locationSequence = (this._locationSequence || 0) + 1
  },

  clearNearbyMatch() {
    if (this._nearbyTimer != null) clearTimeout(this._nearbyTimer)
    this._nearbyTimer = null
    this._nearbyMatch = null
  },

  expireNearbyMatch() {
    if (!this._nearbyMatch || Date.now() < this._nearbyMatch.expiresAt) return
    this.clearNearbyMatch()
    this.setData({ nearbyState: '', nearbyStores: [] })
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

  showNearbyResult(result, suggest = true) {
    if (result.ids) {
      const current = this.data.campusId
      const departed = suggest && current && result.outsideIds.includes(current) && result.ids.length > 0
      this.clearNearbyMatch()
      this._nearbyMatch = { ids: result.ids, expiresAt: Date.now() + NEARBY_MATCH_TTL_MS,
        departedCampusId: departed ? current : '' }
      this._nearbyTimer = setTimeout(() => this.expireNearbyMatch(), NEARBY_MATCH_TTL_MS)
    } else {
      this.clearNearbyMatch()
    }
    const names = new Map((this._campuses || []).map(item => [item._id, item.label]))
    this.setData({ nearbyState: result.state, nearbyStores: (result.stores || []).slice(0, 4)
      .map(store => ({ ...store, campusLabel: names.get(store.campusId) || '' })) })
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
    this.dismissCampusSuggestion()
    wx.setStorageSync(backend.cacheKey('snacks_home_campus'), { campusId: campus._id })
    this.syncCampusChoices()
    this.setData({ campusMenuOpen: false, query: '' })
    return this.loadStores()
  },

  async findNearby(event) {
    if (!this.data.showNearby || this.data.locating) return
    if (!location.included) return wx.showToast({ title: '附近校区定位暂未开通', icon: 'none' })
    if (!location.available()) return wx.showToast({ title: '当前微信不支持定位，可直接搜店', icon: 'none' })
    if (!(this._campuses || []).some(validPoint)) return wx.showToast({ title: '暂无可推荐的校区，可直接搜店', icon: 'none' })
    this.invalidateNearbyRequest()
    const sequence = this._locationSequence
    this.setData({ locating: true, nearbyState: 'checking', nearbyStores: [] })
    try {
      const point = await location.getPoint()
      if (sequence !== this._locationSequence || !this.data.showNearby) return
      if (!validPoint(point)) throw new Error('无有效位置')
      const match = matchCampusIds(point, this._campuses || [])
      const result = backend.provider() === 'cloudrun' ? await queryAvailableStores(match.ids) : { state: 'empty' }
      if (sequence !== this._locationSequence || !this.data.showNearby) return
      this.showNearbyResult({ ...match, ...result }, false)
      if (!this._hidden && event?.currentTarget?.dataset?.menu !== 'no') this.showCampusMenu()
    } catch (error) {
      if (sequence === this._locationSequence && !this._hidden) {
        this.showNearbyResult({ state: 'permission' })
        wx.showToast({ title: '暂未获取定位，可在设置开启后重试', icon: 'none' })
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
