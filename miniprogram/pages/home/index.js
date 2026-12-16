const api = require('../../utils/api')
const backend = require('../../utils/backend')
const location = require('../../utils/campus-location')
const { ALL_CAMPUSES, campusOptions, validPoint, nearbyCampuses, NEARBY_CAMPUS_RADIUS_KM } = require('../../utils/campus')
const { decorateStore } = require('../../utils/format')
const { refreshUnreadBadge } = require('../../utils/notifications')

// 短时间复用匹配的校区 ID，返回首页不必反复定位。用户坐标只在本次计算中使用。
const NEARBY_MATCH_TTL_MS = 10 * 60 * 1000

Page({
  data: {
    query: '', stores: [], loading: true, searched: false, loadError: false,
    campusId: '', campusLabel: '选择校区', campusChoices: [], campusMenuOpen: false,
    showNearby: false, locating: false, nearbyChecked: false, nearbyRadiusKm: NEARBY_CAMPUS_RADIUS_KM
  },

  onLoad(options = {}) {
    if (options.storeId) {
      wx.navigateTo({ url: `/pages/store/index?id=${encodeURIComponent(options.storeId)}` })
    }
  },

  onShow() {
    this._hidden = false
    this.expireNearbyMatch()
    this.refreshHome()
    refreshUnreadBadge()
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
    this.refreshHome().finally(() => wx.stopPullDownRefresh())
  },

  async refreshHome() {
    const sequence = this._campusSequence = (this._campusSequence || 0) + 1
    try {
      // 兼容旧后端。已启用的附近模式遇到临时错误时，不退回全部校区。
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
      this._campuses = []
      this.clearNearbyMatch()
      this.invalidateNearbyRequest()
      this.setData({ locating: false })
      this.syncCampusChoices()
    }
    await this.loadStores()
  },

  syncCampusChoices(showNearby = this.data.showNearby) {
    const campuses = this._campuses || []
    if (this._nearbyMatch && Date.now() >= this._nearbyMatch.expiresAt) this.clearNearbyMatch()
    const match = showNearby && this._nearbyMatch
    const byId = new Map(campuses.map(item => [item._id, item]))
    const choices = showNearby ? (match ? match.ids.map(id => byId.get(id)).filter(validPoint) : []) : campuses
    const remembered = wx.getStorageSync(backend.cacheKey('snacks_home_campus'))
    const saved = remembered && typeof remembered.campusId === 'string' ? remembered.campusId : null
    const current = !showNearby && saved === null && choices.length === 1 ? choices[0] : choices.find(item => item._id === saved)
    const defaultLabel = showNearby ? (choices.length ? '选择附近校区' : '定位找校区') : ALL_CAMPUSES.label
    this.setData({ showNearby, nearbyChecked: !!match, campusChoices: showNearby ? choices : [ALL_CAMPUSES, ...choices],
      campusId: current ? current._id : '', campusLabel: current ? current.label : defaultLabel })
  },

  invalidateNearbyRequest() { this._locationSequence = (this._locationSequence || 0) + 1 },

  clearNearbyMatch() {
    if (this._nearbyTimer != null) clearTimeout(this._nearbyTimer)
    this._nearbyTimer = null
    this._nearbyMatch = null
  },

  expireNearbyMatch() {
    if (!this.data.showNearby || !this._nearbyMatch || Date.now() < this._nearbyMatch.expiresAt) return false
    this.clearNearbyMatch()
    this.syncCampusChoices()
    // 到期不自动定位，也不把浏览列表回退为全站；已提交的搜店结果不受影响。
    if (!this.data.searched) this.clearBrowseResults()
    return true
  },

  clearBrowseResults() {
    this._storeSequence = (this._storeSequence || 0) + 1
    this.setData({ stores: [], loading: false, loadError: false, searched: false })
  },

  async loadStores() {
    const sequence = this._storeSequence = (this._storeSequence || 0) + 1
    const query = this.data.query.trim()
    const campusId = query ? '' : this.data.campusId
    if (!query && this.data.showNearby && !campusId) {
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
    this.expireNearbyMatch()
    this.setData({ campusMenuOpen: !this.data.campusMenuOpen })
  },
  closeCampusMenu() { if (this.data.campusMenuOpen) this.setData({ campusMenuOpen: false }) },

  changeCampus(event) {
    const { id } = event.currentTarget.dataset
    return this.selectCampus(this.data.campusChoices.find(item => item._id === id))
  },

  selectCampus(campus) {
    if (this.expireNearbyMatch() || !campus || !this.data.campusChoices.some(item => item._id === campus._id)) return
    wx.setStorageSync(backend.cacheKey('snacks_home_campus'), { campusId: campus._id })
    this.setData({ campusId: campus._id, campusLabel: campus.label, campusMenuOpen: false, query: '' })
    return this.loadStores()
  },

  async findNearby() {
    if (!this.data.showNearby || this.data.locating) return
    if (!location.included) return wx.showToast({ title: '附近校区定位暂未开通', icon: 'none' })
    if (!location.available()) return wx.showToast({ title: '当前微信不支持定位，可直接搜店', icon: 'none' })
    if (!(this._campuses || []).some(validPoint)) return wx.showToast({ title: '暂无可推荐的校区，可直接搜店', icon: 'none' })
    this.invalidateNearbyRequest()
    const sequence = this._locationSequence
    this.clearNearbyMatch()
    this.syncCampusChoices()
    this.setData({ locating: true })
    if (!this.data.searched) this.clearBrowseResults()
    try {
      const point = await location.getPoint()
      if (sequence !== this._locationSequence || !this.data.showNearby) return
      if (!validPoint(point)) throw new Error('无有效位置')
      const choices = nearbyCampuses(point, this._campuses || [])
      this._nearbyMatch = { ids: choices.map(item => item._id), expiresAt: Date.now() + NEARBY_MATCH_TTL_MS }
      this._nearbyTimer = setTimeout(() => this.expireNearbyMatch(), NEARBY_MATCH_TTL_MS)
      this.syncCampusChoices()
      if (!this._hidden) this.setData({ campusMenuOpen: true })
      if (!this.data.searched && this.data.campusId) await this.loadStores()
    } catch (error) {
      if (sequence === this._locationSequence && !this._hidden) {
        wx.showToast({ title: '暂未获取定位，可直接搜店名', icon: 'none' })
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
