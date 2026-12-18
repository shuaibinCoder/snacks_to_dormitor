const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { campusOptions, NEARBY_CAMPUS_RADIUS_KM } = require('../../utils/campus')
const { startNearbyVisit } = require('../../utils/nearby-visit')
const { decorateStore } = require('../../utils/format')
const { refreshUnreadBadge } = require('../../utils/notifications')

// 定位资格只在内存里保留；本机记住的校区只是偏好，不是下次逛店的凭证。
const NEARBY_MATCH_TTL_MS = 10 * 60 * 1000
const STATUS_TEXT = {
  checking: '正在确认附近校区…',
  ready: '只显示当前位置 3 公里内有上线店铺的校区。',
  off: '平台未开启附近校区浏览，请直接搜索店名。',
  unavailable: '当前版本无法使用模糊定位，请直接搜索店名。',
  permission: '请先授权模糊定位，再选择附近校区。也可以直接搜店。',
  empty: '附近 3 公里内没有可选校区，可以直接搜索店名。',
  'no-directory': '暂没有可定位浏览的校区，可以直接搜索店名。',
  'directory-error': '暂时无法确认校区，请重试或直接搜店。',
  'location-error': '暂未取得定位。若已拒绝授权，请在右上角设置中开启，或直接搜店。',
  expired: '位置已过期，请重新确认附近校区，或直接搜店。'
}
const RETRY_STATES = ['permission', 'empty', 'location-error', 'directory-error', 'expired']

Page({
  data: {
    forwardingStore: false, query: '', stores: [], loading: false, searched: false, loadError: false,
    campusId: '', campusLabel: '选择附近校区', campusChoices: [], campusMenuOpen: false,
    campusState: 'checking', campusStatusText: STATUS_TEXT.checking, canLocate: false, nearbyRadiusKm: NEARBY_CAMPUS_RADIUS_KM,
    nearbyState: '', nearbyStores: [], missingLastCampus: false
  },

  onLoad(options = {}) {
    if (!options.storeId) return
    const linkError = backend.recordLinkError(options)
    if (linkError) { wx.showToast({ title: linkError, icon: 'none' }); return }
    this.setData({ forwardingStore: true })
    wx.navigateTo({ url: `/pages/store/index?id=${encodeURIComponent(options.storeId)}`,
      fail: () => this.setData({ forwardingStore: false }) })
  },

  onShow() {
    if (this.data.forwardingStore && this._hidden) this.setData({ forwardingStore: false })
    this._hidden = false
    refreshUnreadBadge()
    const visit = this.app()?.nearbyVisit
    return this.refreshHome(visit && (visit.checkedAt == null || Date.now() - visit.checkedAt < NEARBY_MATCH_TTL_MS)
      ? visit : this.newVisit())
  },

  onHide() {
    this._hidden = true
    this.closeCampusMenu()
    this._campusSequence = (this._campusSequence || 0) + 1
    this.clearCampusMatch('checking')
  },

  onUnload() {
    this._hidden = true
    this._campusSequence = (this._campusSequence || 0) + 1
    this._storeSequence = (this._storeSequence || 0) + 1
    this._ownVisit?.stop()
    clearTimeout(this._nearbyTimer)
  },

  onPullDownRefresh() {
    const visit = this.newVisit()
    const search = this._searchQuery ? this.loadStores() : null
    return Promise.all([this.refreshHome(visit), search]).finally(() => wx.stopPullDownRefresh())
  },

  app() { return typeof getApp === 'function' ? getApp() : null },

  newVisit(options) {
    const app = this.app()
    if (app?.refreshNearbyVisit) return app.refreshNearbyVisit(options)
    this._ownVisit?.stop()
    this._ownVisit = startNearbyVisit(backend.settings(), options)
    return this._ownVisit
  },

  async refreshHome(visit = this.newVisit()) {
    const sequence = this._campusSequence = (this._campusSequence || 0) + 1
    const current = () => !this._hidden && this._campusSequence === sequence
    this.clearCampusMatch('checking')

    const match = await visit.campuses
    if (!current()) return
    if (match?.state !== 'ready') {
      this.clearCampusMatch(match?.state || 'location-error')
      return
    }
    const remaining = match.checkedAt + NEARBY_MATCH_TTL_MS - Date.now()
    if (remaining <= 0) { this.clearCampusMatch('expired'); return }

    const choices = campusOptions(match.choices)
    this._campusMatch = { expiresAt: match.checkedAt + NEARBY_MATCH_TTL_MS, choices }
    this._nearbyTimer = setTimeout(() => this.expireCampusMatch(), remaining)
    this.setData({ campusChoices: choices, ...this.campusState('ready'), nearbyState: 'checking' })
    this.restoreCampusChoice()

    visit.recommendations.then(result => {
      if (!result || !current() || !this.campusMatchIsFresh()) return
      const names = new Map(this._campusMatch.choices.map(campus => [campus._id, campus.label]))
      const nearbyStores = result.stores.filter(store => names.has(store.campusId)).slice(0, 4)
        .map(store => ({ ...store, campusLabel: names.get(store.campusId) }))
      this.setData({ nearbyState: result.state, nearbyStores })
    })
    if (!this._searchQuery) return this.loadStores()
  },

  campusState(state) {
    return { campusState: state, campusStatusText: STATUS_TEXT[state], canLocate: RETRY_STATES.includes(state) }
  },

  clearCampusMatch(state) {
    clearTimeout(this._nearbyTimer)
    this._campusMatch = null
    const campusList = !this._searchQuery
    if (campusList) this._storeSequence = (this._storeSequence || 0) + 1
    this.setData({ ...this.campusState(state), campusId: '', campusLabel: '选择附近校区', campusChoices: [],
      missingLastCampus: false, nearbyStores: [], nearbyState: '',
      ...(campusList ? { stores: [], loading: false, loadError: false } : {}) })
  },

  campusMatchIsFresh() { return !!this._campusMatch && Date.now() < this._campusMatch.expiresAt },
  expireCampusMatch() {
    if (this._campusMatch && !this.campusMatchIsFresh()) this.clearCampusMatch('expired')
  },

  restoreCampusChoice() {
    const saved = wx.getStorageSync(backend.cacheKey('snacks_home_campus'))?.campusId
    const campus = this._campusMatch.choices.find(item => item._id === saved)
    this.setData({ campusId: campus?._id || '', campusLabel: campus?.label || '选择附近校区',
      missingLastCampus: !!saved && !campus })
  },

  async loadStores() {
    this.expireCampusMatch()
    const sequence = this._storeSequence = (this._storeSequence || 0) + 1
    const query = this._searchQuery || ''
    const campusId = this.data.campusId
    const match = this._campusMatch
    if (!query && (!this.campusMatchIsFresh() || !match.choices.some(item => item._id === campusId))) {
      this.setData({ stores: [], loading: false, loadError: false, searched: false })
      return
    }
    const labels = new Map(this.data.campusChoices.map(item => [item._id, item.label]))
    this.setData({ stores: [], loading: true, loadError: false, searched: !!query })
    const current = () => sequence === this._storeSequence && (query ||
      (this.campusMatchIsFresh() && match === this._campusMatch && campusId === this.data.campusId))
    try {
      const stores = await api.request('listStores', query ? { query } : { campusId })
      if (!current()) return
      const scope = query ? stores : stores.filter(item => item.campusId === campusId)
      this.setData({ stores: scope.map(item => ({ ...decorateStore(item), campusLabel: labels.get(item.campusId) || item.campusLabel || '' })), loading: false })
    } catch (error) {
      if (!current()) return
      this.setData({ stores: [], loading: false, loadError: true })
      wx.showToast({ title: error.message || '加载失败', icon: 'none' })
    }
  },

  onInput(event) { this.setData({ query: event.detail.value }) },
  onSearch() {
    this._searchQuery = this.data.query.trim()
    return this.loadStores()
  },
  retryStores() { return this.loadStores() },
  clearSearch() {
    this._searchQuery = ''
    this.setData({ query: '' })
    return this.loadStores()
  },

  toggleCampusMenu() {
    if (this.data.campusMenuOpen) return this.closeCampusMenu()
    this.setData({ campusMenuOpen: true })
    return this.refreshHome(this.newVisit())
  },
  closeCampusMenu() { if (this.data.campusMenuOpen) this.setData({ campusMenuOpen: false }) },

  changeCampus(event) {
    this.expireCampusMatch()
    const { id } = event.currentTarget.dataset
    if (!this.campusMatchIsFresh() || !this._campusMatch.choices.some(campus => campus._id === id)) return
    wx.setStorageSync(backend.cacheKey('snacks_home_campus'), { campusId: id })
    this.restoreCampusChoice()
    this._searchQuery = ''
    this.setData({ campusMenuOpen: false, query: '' })
    return this.loadStores()
  },

  findNearby(event) {
    if (!this.data.canLocate) return
    if (event?.currentTarget?.dataset?.menu === 'yes') this.setData({ campusMenuOpen: true })
    return this.refreshHome(this.newVisit({ interactive: true }))
  },

  openStore(event) {
    const { id, nearby } = event.currentTarget.dataset
    this.expireCampusMatch()
    const isNearby = nearby === 'yes'
    if ((isNearby || !this._searchQuery) && !this.campusMatchIsFresh()) return
    const rows = isNearby ? this.data.nearbyStores : this.data.stores
    if (rows.some(store => store._id === id)) wx.navigateTo({ url: `/pages/store/index?id=${encodeURIComponent(id)}` })
  },

  async goOpenStore() {
    try {
      const identity = await api.request('getMyIdentity')
      const approvedStore = identity.store && identity.store.approvalStatus === 'APPROVED'
      wx.navigateTo({ url: approvedStore ? '/pages/merchant/index' : '/pages/merchant-apply/index' })
    } catch (error) { wx.showToast({ title: error.message || '身份加载失败', icon: 'none' }) }
  },

  onShareAppMessage() {
    return { title: '宿舍里的零食铺，搜店名就能下单', path: backend.withBackend('/pages/home/index') }
  }
})
