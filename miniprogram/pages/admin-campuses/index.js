const api = require('../../utils/api')
const { campusOptions, validPoint } = require('../../utils/campus')
const location = require('../../utils/campus-location')
const mapPicker = require('../../utils/campus-map-picker')

const emptyForm = () => ({ _id: '', schoolName: '', campusName: '', latitude: '', longitude: '' })

Page({
  data: {
    form: emptyForm(), campuses: [], canManage: false, loading: true, saving: false,
    nearbyEnabled: false, nearbyReadyCount: 0, nearbySettingsLoaded: false, savingNearby: false,
    locationIncluded: false, locationApiAvailable: false, mapPickerIncluded: mapPicker.included,
    pickingMap: false, selectedMapPlace: ''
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

  onField(event) {
    const field = event.currentTarget.dataset.field
    this.setData({ [`form.${field}`]: event.detail.value })
    if (field === 'latitude' || field === 'longitude') this.setData({ selectedMapPlace: '' })
  },

  async chooseMapPoint() {
    if (!this.data.canManage || this.data.loading || this.data.saving || this.data.pickingMap) return
    if (!mapPicker.included) return wx.showToast({ title: '地图选点尚未启用，可手动填写', icon: 'none' })
    if (!mapPicker.available()) return wx.showToast({ title: '当前微信不支持地图选点，可手动填写', icon: 'none' })

    const { latitude, longitude } = this.data.form
    const center = latitude.trim() && longitude.trim() ? { latitude: Number(latitude), longitude: Number(longitude) } : null
    this.setData({ pickingMap: true })
    try {
      const point = await mapPicker.pick(validPoint(center) ? center : {})
      if (!this.data.canManage) return
      if (!validPoint(point)) return wx.showToast({ title: '未获取有效坐标，请重试或手动填写', icon: 'none' })
      // 只更新表单。由管理员核对校区后，再通过现有保存接口提交坐标。
      this.setData({ 'form.latitude': point.latitude.toFixed(6), 'form.longitude': point.longitude.toFixed(6),
        selectedMapPlace: [point.name, point.address].filter(Boolean).join(' · ') || '已选择地图位置' })
    } catch (error) {
      if (!/cancel/i.test(String(error && (error.errMsg || error.message) || ''))) {
        wx.showToast({ title: '暂无法打开地图，可手动填写', icon: 'none' })
      }
    } finally { this.setData({ pickingMap: false }) }
  },
  manageBuildings(event) {
    if (!this.data.canManage) return
    wx.navigateTo({ url: `/pages/admin-buildings/index?id=${encodeURIComponent(event.currentTarget.dataset.id)}` })
  },
  editCampus(event) {
    if (this.data.saving || this.data.pickingMap) return
    const campus = this.data.campuses.find(item => item._id === event.currentTarget.dataset.id)
    if (!campus) return
    this.setData({ selectedMapPlace: '', form: { _id: campus._id, schoolName: campus.schoolName, campusName: campus.campusName,
      latitude: campus.latitude == null ? '' : String(campus.latitude), longitude: campus.longitude == null ? '' : String(campus.longitude) } })
    wx.pageScrollTo({ scrollTop: 0 })
  },
  resetForm() { if (!this.data.saving && !this.data.pickingMap) this.setData({ form: emptyForm(), selectedMapPlace: '' }) },
  async saveCampus() {
    if (!this.data.canManage || this.data.loading || this.data.saving || this.data.savingNearby || this.data.pickingMap) return
    const form = this.data.form
    if (!form.schoolName.trim() || !form.campusName.trim()) return wx.showToast({ title: '请填写学校和校区名', icon: 'none' })
    this.setData({ saving: true })
    try {
      await api.request('saveCampus', { campus: form })
      this.setData({ form: emptyForm(), selectedMapPlace: '' })
      await this.loadData()
      wx.showToast({ title: '校区已保存' })
    } catch (error) { wx.showToast({ title: error.message || '校区保存失败', icon: 'none' }) }
    finally { this.setData({ saving: false }) }
  }
})
