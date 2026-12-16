const api = require('../../utils/api')
const { CHOOSE_CAMPUS, campusOptions, pickerCampus } = require('../../utils/campus')
const { formatTime } = require('../../utils/format')

Page({
  data: { stores: [], loading: true, canManage: false, campusChoices: [], assigning: false },
  onShow() { this.loadData() },
  onPullDownRefresh() { this.loadData().finally(() => wx.stopPullDownRefresh()) },
  async loadData() {
    try {
      const [stores, identity, directory] = await Promise.all([
        api.request('listAdminStores'), api.request('getMyIdentity'), api.request('listCampuses', { scope: 'directory' }).catch(() => [])
      ])
      const campusChoices = [CHOOSE_CAMPUS, ...campusOptions(directory)]
      const labels = new Map(campusChoices.map(item => [item._id, item.label]))
      this.setData({ stores: stores.map(item => ({ ...item, campusLabel: labels.get(item.campusId) || '', updatedAtText: formatTime(item.updatedAt || item.createdAt) })), canManage: ['PLATFORM_ADMIN', 'SUPER_ADMIN'].includes(identity.platformRole), campusChoices, loading: false })
    } catch (error) { this.setData({ loading: false }); wx.showToast({ title: error.message || '加载失败', icon: 'none' }) }
  },
  changeCampus(event) {
    if (!this.data.canManage || this.data.assigning) return
    const campus = pickerCampus(this.data.campusChoices, event)
    const store = this.data.stores.find(item => item._id === event.currentTarget.dataset.id)
    if (!campus || !campus._id || !store || campus._id === store.campusId) return
    wx.showModal({ title: '确认服务校区', content: `将「${store.name}」归入「${campus.label}」？`, success: async result => {
      if (!result.confirm || this.data.assigning) return
      this.setData({ assigning: true })
      try {
        await api.request('setStoreCampus', { storeId: store._id, campusId: campus._id })
        await this.loadData()
        wx.showToast({ title: '服务校区已更新' })
      } catch (error) { wx.showToast({ title: error.message || '设置失败', icon: 'none' }) }
      finally { this.setData({ assigning: false }) }
    } })
  },
  preview(event) { wx.navigateTo({ url: `/pages/store/index?id=${event.currentTarget.dataset.id}` }) },
  toggle(event) {
    if (!this.data.canManage) return wx.showToast({ title: '只有管理员可以操作', icon: 'none' })
    const store = this.data.stores.find(item => item._id === event.currentTarget.dataset.id)
    const next = store.platformStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE'
    wx.showModal({ title: next === 'ACTIVE' ? '恢复店铺' : '暂停店铺', content: next === 'ACTIVE' ? '恢复后店铺将重新对学生可见。' : '暂停后店铺将从学生端隐藏且无法接单。', success: async result => { if (!result.confirm) return; try { await api.request('setStorePlatformStatus', { storeId: store._id, platformStatus: next, reason: '管理员后台操作' }); await this.loadData(); wx.showToast({ title: next === 'ACTIVE' ? '已恢复' : '已暂停' }) } catch (error) { wx.showToast({ title: error.message || '操作失败', icon: 'none' }) } } })
  }
})
