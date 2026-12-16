const api = require('../../utils/api')
const backend = require('../../utils/backend')
const location = require('../../utils/campus-location')
const { ALL_CAMPUSES, campusOptions, pickerCampus, nearbyCampuses } = require('../../utils/campus')
const { decorateStore } = require('../../utils/format')
const { refreshUnreadBadge } = require('../../utils/notifications')

Page({
  data: {
    query: '', stores: [], loading: true, searched: false, loadError: false,
    campusId: '', campusIndex: 0, campusLabel: ALL_CAMPUSES.label, campusChoices: [ALL_CAMPUSES],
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

  onPullDownRefresh() {
    this.refreshHome().finally(() => wx.stopPullDownRefresh())
  },

  async refreshHome() {
    const sequence = this._campusSequence = (this._campusSequence || 0) + 1
    try {
      const rows = await api.request('listCampuses')
      if (sequence !== this._campusSequence) return
      const choices = campusOptions(rows)
      const remembered = wx.getStorageSync(backend.cacheKey('snacks_home_campus'))
      const saved = remembered && typeof remembered.campusId === 'string' ? remembered.campusId : null
      const current = saved === null && choices.length === 1 ? choices[0] : choices.find(item => item._id === saved)
      this._campuses = choices
      this.setData({ campusChoices: [ALL_CAMPUSES, ...choices], campusId: current ? current._id : '', campusIndex: current ? choices.indexOf(current) + 1 : 0,
        campusLabel: current ? current.label : ALL_CAMPUSES.label,
        showNearby: location.available() && choices.some(item => Number.isFinite(item.latitude) && Number.isFinite(item.longitude)) })
    } catch (error) {
      if (sequence !== this._campusSequence) return
      // 校区目录不可用或 Java 尚未升级时，全站搜店和分享进店仍可用。
      this._campuses = []
      this.setData({ campusChoices: [ALL_CAMPUSES], campusId: '', campusIndex: 0, campusLabel: ALL_CAMPUSES.label, showNearby: false })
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

  changeCampus(event) {
    return this.selectCampus(pickerCampus(this.data.campusChoices, event))
  },

  selectCampus(campus) {
    if (!campus) return
    wx.setStorageSync(backend.cacheKey('snacks_home_campus'), { campusId: campus._id })
    this.setData({ campusId: campus._id, campusIndex: this.data.campusChoices.findIndex(item => item._id === campus._id), campusLabel: campus.label, query: '' })
    return this.loadStores()
  },

  async findNearby() {
    if (!this.data.showNearby || this.data.locating || !location.available()) return
    this.setData({ locating: true })
    try {
      const point = await location.getPoint()
      const choices = nearbyCampuses(point, this._campuses || [])
      if (!choices.length) return wx.showToast({ title: '附近暂无已开通校区，可手动选择', icon: 'none' })
      // 即使只有一个推荐也需要确认，定位并不代表学生就读于此。
      wx.showActionSheet({ itemList: choices.map(item => item.label),
        success: ({ tapIndex }) => this.selectCampus(choices[tapIndex]) })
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
