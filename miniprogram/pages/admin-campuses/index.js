const api = require('../../utils/api')
const { campusOptions, validPoint } = require('../../utils/campus')
const location = require('../../utils/campus-location')

const emptyForm = () => ({ _id: '', schoolName: '', campusName: '', latitude: '', longitude: '' })

Page({
  data: {
    form: emptyForm(), campuses: [], canManage: false, loading: true, saving: false,
    nearbyEnabled: false, nearbyReadyCount: 0, nearbySettingsLoaded: false, savingNearby: false,
    locationIncluded: false, locationApiAvailable: false
  },
  onShow() { this.loadData() },
  onPullDownRefresh() { this.loadData().finally(() => wx.stopPullDownRefresh()) },

  async loadData() {
    if (this.data.savingNearby) return
    this.setData({ loading: true })
    try {
      const identity = await api.request('getMyIdentity')
      const canManage = ['PLATFORM_ADMIN', 'SUPER_ADMIN'].includes(identity.platformRole)
      const [directory, discovery] = canManage ? await Promise.all([
        api.request('listCampuses', { scope: 'directory' }),
        api.request('getCampusDiscovery').catch(() => null)
      ]) : [[], null]
      const nearbySettingsLoaded = !!discovery && typeof discovery.nearbyEnabled === 'boolean' && Array.isArray(discovery.campuses)
      this.setData({ canManage, campuses: campusOptions(directory), nearbySettingsLoaded,
        nearbyEnabled: nearbySettingsLoaded && discovery.nearbyEnabled,
        nearbyReadyCount: nearbySettingsLoaded ? discovery.campuses.filter(validPoint).length : 0,
        locationIncluded: location.included === true, locationApiAvailable: location.available() })
    } catch (error) {
      this.setData({ canManage: false })
      wx.showToast({ title: error.message || '无法加载校区', icon: 'none' })
    } finally { this.setData({ loading: false }) }
  },

  async changeNearbyEnabled(event) {
    if (!this.data.canManage || !this.data.nearbySettingsLoaded || this.data.loading || this.data.saving || this.data.savingNearby) return
    const nearbyEnabled = event.detail.value === true
    const previous = this.data.nearbyEnabled
    if (nearbyEnabled === previous) return
    this.setData({ nearbyEnabled, savingNearby: true })
    try {
      const result = await api.request('setCampusLocationEnabled', { nearbyEnabled })
      this.setData({ nearbyEnabled: result.nearbyEnabled === true })
      wx.showToast({ title: result.nearbyEnabled ? '已开启运营开关' : '已关闭运营开关' })
    } catch (error) {
      this.setData({ nearbyEnabled: previous })
      wx.showToast({ title: error.message || '开关保存失败', icon: 'none' })
    } finally { this.setData({ savingNearby: false }) }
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
    if (!this.data.canManage || this.data.loading || this.data.saving || this.data.savingNearby) return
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
