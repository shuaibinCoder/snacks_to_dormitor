const api = require('../../utils/api')
const backend = require('../../utils/backend')
const location = require('../../utils/campus-location')
const { ALL_CAMPUSES, campusOptions, validPoint, nearbyCampuses } = require('../../utils/campus')
const { decorateStore } = require('../../utils/format')
const { refreshUnreadBadge } = require('../../utils/notifications')

Page({
  data: {
    query: '', stores: [], loading: true, searched: false, loadError: false,
    campusId: '', campusLabel: ALL_CAMPUSES.label, campusChoices: [ALL_CAMPUSES], campusMenuOpen: false,
    showNearby: false, locating: false
  },

  onLoad(options = {}) {
    if (options.storeId) {
      wx.navigateTo({ url: `/pages/store/index?id=${encodeURIComponent(options.storeId)}` })
    }
  },

  onShow() {
    this.refreshHome()
    refreshUnreadBadge()
  },

  onHide() { this.closeCampusMenu() },

  onPullDownRefresh() {
    this.refreshHome().finally(() => wx.stopPullDownRefresh())
  },

  async refreshHome() {
    const sequence = this._campusSequence = (this._campusSequence || 0) + 1
    try {
      // 旧后端或开关查询失败时，保留手动校区，定位入口按关闭处理。
      const discovery = await api.request('getCampusDiscovery').catch(async () => ({
        campuses: await api.request('listCampuses'), nearbyEnabled: false
      }))
      if (sequence !== this._campusSequence) return
      const choices = campusOptions(discovery.campuses)
      const remembered = wx.getStorageSync(backend.cacheKey('snacks_home_campus'))
      const saved = remembered && typeof remembered.campusId === 'string' ? remembered.campusId : null
      const current = saved === null && choices.length === 1 ? choices[0] : choices.find(item => item._id === saved)
      this._campuses = choices
      this.setData({ campusChoices: [ALL_CAMPUSES, ...choices], campusId: current ? current._id : '',
        campusLabel: current ? current.label : ALL_CAMPUSES.label,
        showNearby: discovery.nearbyEnabled === true })
    } catch (error) {
      if (sequence !== this._campusSequence) return
      // 校区目录不可用或 Java 尚未升级时，全站搜店和分享进店仍可用。
      this._campuses = []
      this.setData({ campusChoices: [ALL_CAMPUSES], campusId: '', campusLabel: ALL_CAMPUSES.label, showNearby: false })
    }
    await this.loadStores()
  },

  async loadStores() {
    const sequence = this._storeSequence = (this._storeSequence || 0) + 1
    const query = this.data.query.trim()
    const campusId = query ? '' : this.data.campusId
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

  toggleCampusMenu() { this.setData({ campusMenuOpen: !this.data.campusMenuOpen }) },
  closeCampusMenu() { if (this.data.campusMenuOpen) this.setData({ campusMenuOpen: false }) },

  changeCampus(event) {
    const { id } = event.currentTarget.dataset
    return this.selectCampus(this.data.campusChoices.find(item => item._id === id))
  },

  selectCampus(campus) {
    if (!campus || !this.data.campusChoices.some(item => item._id === campus._id)) return
    wx.setStorageSync(backend.cacheKey('snacks_home_campus'), { campusId: campus._id })
    this.setData({ campusId: campus._id, campusLabel: campus.label, campusMenuOpen: false, query: '' })
    return this.loadStores()
  },

  async findNearby() {
    if (!this.data.showNearby || this.data.locating) return
    this.closeCampusMenu()
    // 运营开关控制入口；只有准备好定位能力与校区后才向用户申请位置。
    if (!location.included) return wx.showToast({ title: '附近校区定位暂未开通', icon: 'none' })
    if (!location.available()) return wx.showToast({ title: '当前微信暂不支持定位，可手动选择', icon: 'none' })
    if (!(this._campuses || []).some(validPoint)) return wx.showToast({ title: '暂无可推荐校区，可手动选择', icon: 'none' })
    this.setData({ locating: true })
    try {
      const point = await location.getPoint()
      if (!this.data.showNearby) return
      const choices = nearbyCampuses(point, this._campuses || [])
      if (!choices.length) return wx.showToast({ title: '附近暂无已开通校区，可手动选择', icon: 'none' })
      // 即使只有一个推荐也需要确认，定位并不代表学生就读于此。
      wx.showActionSheet({ itemList: choices.map(item => item.label),
        success: ({ tapIndex }) => { if (this.data.showNearby) return this.selectCampus(choices[tapIndex]) } })
    } catch (error) {
      wx.showToast({ title: '暂未获取定位，请手动选校区或搜店', icon: 'none' })
    } finally {
      this.setData({ locating: false })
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
