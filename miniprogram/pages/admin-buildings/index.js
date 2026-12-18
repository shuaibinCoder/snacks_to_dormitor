const api = require('../../utils/api')
const backend = require('../../utils/backend')

Page({
  data: { campusLabel: '', buildings: [], editingId: '', name: '', canManage: false, loading: true, saving: false, error: '', linkError: '' },

  onLoad(options = {}) {
    const linkError = backend.recordLinkError(options)
    if (linkError) { this.setData({ linkError, loading: false }); return }
    this._campusId = options.id || ''
    return this.loadData()
  },
  onPullDownRefresh() { this.loadData().finally(() => wx.stopPullDownRefresh()) },

  async loadData() {
    if (this.data.linkError) return
    this.setData({ loading: true, error: '' })
    try {
      const identity = await api.request('getMyIdentity')
      if (!['PLATFORM_ADMIN', 'SUPER_ADMIN'].includes(identity.platformRole)) throw new Error('仅平台管理员可以维护楼栋')
      const directory = await api.request('listCampusBuildings', { campusId: this._campusId })
      this.setData({ canManage: true, buildings: directory.buildings, campusLabel: directory.campusLabel })
    } catch (error) { this.setData({ canManage: false, error: error.message || '楼栋目录加载失败' }) }
    finally { this.setData({ loading: false }) }
  },

  onName(event) { this.setData({ name: event.detail.value }) },
  editBuilding(event) {
    if (this.data.saving) return
    const item = this.data.buildings.find(building => building._id === event.currentTarget.dataset.id)
    if (item) this.setData({ editingId: item._id, name: item.name })
  },
  resetForm() { if (!this.data.saving) this.setData({ editingId: '', name: '' }) },

  async saveBuilding() {
    if (!this.data.canManage || this.data.saving || this.data.loading) return
    const name = this.data.name.trim()
    if (!name) return wx.showToast({ title: '请填写楼栋名称', icon: 'none' })
    this.setData({ saving: true })
    try {
      await api.request('saveCampusBuilding', { building: { _id: this.data.editingId, name, campusId: this._campusId } })
      this.setData({ editingId: '', name: '' })
      await this.loadData()
      wx.showToast({ title: '楼栋已保存' })
    } catch (error) { wx.showToast({ title: error.message || '楼栋保存失败', icon: 'none' }) }
    finally { this.setData({ saving: false }) }
  }
})
