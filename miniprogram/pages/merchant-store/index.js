const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { buildingNames } = require('../../utils/dorm-delivery')
const { campusOptions } = require('../../utils/campus')
const { money } = require('../../utils/format')

Page({
  data: { store: null, campusLabel: '', name: '', ownerName: '', phone: '', notice: '', businessHours: '19:00 - 00:00', minimumOrderYuan: '0', deliveryFeeYuan: '0', deliveryMinutes: '15', saving: false,
    deliveryManaged: false, directory: [], baseOptions: [], baseBuildingId: '', baseBuildingIndex: 0, baseBuildingName: '',
    additionalBuildingIds: [], buildingChoices: [], pickupEnabled: false, pickupPoint: '',
    deliveryLoading: false, savingDelivery: false, deliveryError: '', savedBuildings: '', deliveryDirty: false },
  async onLoad() {
    let store
    try { store = await api.request('getMyStore') }
    catch (error) { wx.showToast({ title: error.message || '店铺加载失败', icon: 'none' }); return }
    this.setData({ deliveryManaged: backend.provider() === 'cloudrun' })
    if (!store || store.approvalStatus !== 'APPROVED') return wx.redirectTo({ url: '/pages/merchant-apply/index' })
    if (store) this.setData({ store, name: store.name, ownerName: store.ownerName, phone: store.phone, notice: store.notice, businessHours: store.businessHours, minimumOrderYuan: money(store.minimumOrder), deliveryFeeYuan: money(store.deliveryFee), deliveryMinutes: String(store.deliveryMinutes) })
    if (store.campusId) {
      const directory = await api.request('listCampuses', { scope: 'directory' }).catch(() => [])
      const campus = campusOptions(directory).find(item => item._id === store.campusId)
      if (campus) this.setData({ campusLabel: campus.label })
    }
    if (this.data.deliveryManaged && store.campusId) await this.loadDelivery()
    wx.setNavigationBarTitle({ title: store ? '店铺设置' : '开设小店' })
  },
  async loadDelivery() {
    const store = this.data.store
    if (!store || !store.campusId || this.data.deliveryLoading || this.data.savingDelivery) return
    this.setData({ deliveryLoading: true, deliveryError: '' })
    try {
      const result = await api.request('listCampusBuildings', { campusId: store.campusId })
      const directory = result.buildings
      this.setData({ directory, baseOptions: [{ _id: '', name: '请选择本栋' }, ...directory], campusLabel: result.campusLabel,
        pickupEnabled: !!store.pickupPoint, pickupPoint: store.pickupPoint || '',
        savedBuildings: directory.filter(item => (store.deliveryBuildingIds || []).includes(item._id)).map(item => item.name).join('、') })
      this.setDeliverySelection(store.baseBuildingId || '', store.deliveryBuildingIds || [])
    } catch (error) { this.setData({ deliveryError: error.message || '楼栋目录加载失败' }) }
    finally { this.setData({ deliveryLoading: false }) }
  },
  setDeliverySelection(baseId, extraIds) {
    const index = this.data.baseOptions.findIndex(item => item._id === baseId)
    const chosen = index > 0 ? this.data.baseOptions[index] : null
    const baseBuildingId = chosen ? chosen._id : ''
    const additionalBuildingIds = baseBuildingId ? this.data.directory
      .filter(item => item._id !== baseBuildingId && extraIds.includes(item._id)).map(item => item._id) : []
    this.setData({ baseBuildingId, baseBuildingName: chosen ? chosen.name : '', baseBuildingIndex: Math.max(0, index), additionalBuildingIds,
      buildingChoices: this.data.directory.filter(item => item._id !== baseBuildingId).map(item => ({ ...item, selected: additionalBuildingIds.includes(item._id) })) })
  },
  onBaseBuilding(event) {
    if (this.data.savingDelivery) return
    const building = this.data.baseOptions[Number(event.detail.value)]
    if (building) {
      this.setDeliverySelection(building._id, this.data.additionalBuildingIds)
      this.setData({ deliveryDirty: true })
    }
  },
  onAdditionalBuildings(event) {
    if (this.data.savingDelivery || !this.data.baseBuildingId) return
    const choices = event.detail.value
    if (choices.length > 9) {
      this.setDeliverySelection(this.data.baseBuildingId, this.data.additionalBuildingIds)
      return wx.showToast({ title: '最多配送 10 栋（含本栋）', icon: 'none' })
    }
    this.setDeliverySelection(this.data.baseBuildingId, choices)
    this.setData({ deliveryDirty: true })
  },
  onPickupEnabled(event) { if (!this.data.savingDelivery) this.setData({ pickupEnabled: event.detail.value === true, deliveryDirty: true }) },
  async saveDelivery() {
    const { store, baseBuildingId, additionalBuildingIds, pickupEnabled, pickupPoint } = this.data
    if (!store || this.data.saving || this.data.savingDelivery || this.data.deliveryLoading || this.data.deliveryError) return
    if (!baseBuildingId) return wx.showToast({ title: '请先选择店铺所在楼栋', icon: 'none' })
    if (pickupEnabled && !pickupPoint.trim()) return wx.showToast({ title: '请填写公开自取交接点', icon: 'none' })
    this.setData({ savingDelivery: true })
    try {
      const scope = await api.request('saveStoreDelivery', { storeId: store._id, delivery: {
        campusId: store.campusId, baseBuildingId, additionalBuildingIds, pickupPoint: pickupEnabled ? pickupPoint.trim() : ''
      } })
      this.setData({ savedBuildings: buildingNames(scope), deliveryDirty: false, store: { ...store, baseBuildingId: scope.baseBuildingId,
        deliveryBuildingIds: scope.buildings.map(item => item._id), pickupPoint: scope.pickupPoint } })
      wx.showToast({ title: '配送范围已保存' })
    } catch (error) { wx.showToast({ title: error.message || '配送范围保存失败', icon: 'none' }) }
    finally { this.setData({ savingDelivery: false }) }
  },
  onField(event) {
    const field = event.currentTarget.dataset.field
    if (field === 'pickupPoint') {
      if (!this.data.savingDelivery) this.setData({ pickupPoint: event.detail.value, deliveryDirty: true })
    } else this.setData({ [field]: event.detail.value })
  },
  async save() {
    if (this.data.saving || this.data.savingDelivery) return
    if (this.data.deliveryDirty) return wx.showToast({ title: '请先保存上方的配送范围', icon: 'none' })
    if (this.data.name.trim().length < 2) return wx.showToast({ title: '店铺名至少2个字', icon: 'none' })
    if (!this.data.ownerName.trim()) return wx.showToast({ title: '请填写经营者姓名', icon: 'none' })
    if (!/^1\d{10}$/.test(this.data.phone)) return wx.showToast({ title: '请输入正确手机号', icon: 'none' })
    this.setData({ saving: true })
    try {
      const store = await api.request('saveStore', { store: { _id: this.data.store && this.data.store._id, name: this.data.name.trim(), ownerName: this.data.ownerName.trim(), phone: this.data.phone, notice: this.data.notice.trim() || '欢迎光临我的宿舍小店', businessHours: this.data.businessHours.trim(), minimumOrder: Math.max(0, Math.round(Number(this.data.minimumOrderYuan || 0) * 100)), deliveryFee: Math.max(0, Math.round(Number(this.data.deliveryFeeYuan || 0) * 100)), deliveryMinutes: Math.max(1, Number(this.data.deliveryMinutes || 15)) } })
      wx.showToast({ title: this.data.store ? '保存成功' : '开店成功' })
      setTimeout(() => wx.redirectTo({ url: '/pages/merchant/index' }), 500)
      this.setData({ store })
    } catch (error) { wx.showToast({ title: error.message || '保存失败', icon: 'none' }) }
    finally { this.setData({ saving: false }) }
  }
})
