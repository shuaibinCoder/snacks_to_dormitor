const api = require('../../utils/api')
const { campusOptions } = require('../../utils/campus')

const emptyForm = () => ({ _id: '', schoolName: '', campusName: '', latitude: '', longitude: '' })

Page({
  data: { form: emptyForm(), campuses: [], canManage: false, loading: true, saving: false },
  onShow() { this.loadData() },
  onPullDownRefresh() { this.loadData().finally(() => wx.stopPullDownRefresh()) },

  async loadData() {
    this.setData({ loading: true })
    try {
      const identity = await api.request('getMyIdentity')
      const canManage = ['PLATFORM_ADMIN', 'SUPER_ADMIN'].includes(identity.platformRole)
      const campuses = canManage ? campusOptions(await api.request('listCampuses', { scope: 'directory' })) : []
      this.setData({ canManage, campuses })
    } catch (error) {
      this.setData({ canManage: false })
      wx.showToast({ title: error.message || '无法加载校区', icon: 'none' })
    } finally { this.setData({ loading: false }) }
  },

  onField(event) { this.setData({ [`form.${event.currentTarget.dataset.field}`]: event.detail.value }) },
  editCampus(event) {
    if (this.data.saving) return
    const campus = this.data.campuses.find(item => item._id === event.currentTarget.dataset.id)
    if (!campus) return
    this.setData({ form: { _id: campus._id, schoolName: campus.schoolName, campusName: campus.campusName,
      latitude: campus.latitude == null ? '' : String(campus.latitude), longitude: campus.longitude == null ? '' : String(campus.longitude) } })
    wx.pageScrollTo({ scrollTop: 0 })
  },
  resetForm() { if (!this.data.saving) this.setData({ form: emptyForm() }) },
  async saveCampus() {
    if (!this.data.canManage || this.data.loading || this.data.saving) return
    const form = this.data.form
    if (!form.schoolName.trim() || !form.campusName.trim()) return wx.showToast({ title: '请填写学校和校区名', icon: 'none' })
    this.setData({ saving: true })
    try {
      await api.request('saveCampus', { campus: form })
      this.setData({ form: emptyForm() })
      await this.loadData()
      wx.showToast({ title: '校区已保存' })
    } catch (error) { wx.showToast({ title: error.message || '校区保存失败', icon: 'none' }) }
    finally { this.setData({ saving: false }) }
  }
})
