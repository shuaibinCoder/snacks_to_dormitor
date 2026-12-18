const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { campusOptions } = require('../../utils/campus')
const { listBuyerAddresses, saveBuyerAddress } = require('../../utils/buyer-account')
const { legacyAddresses, finishLegacyAddress } = require('../../utils/legacy-buyer')

const campusPlaceholder = { _id: '', label: '请选择收货校区' }
const buildingPlaceholder = { _id: '', name: '请选择收货楼栋' }

Page({
  data: { campusOptions: [campusPlaceholder], buildingOptions: [buildingPlaceholder], campusIndex: 0, buildingIndex: 0,
    campusLoading: true, buildingLoading: false, campusError: '', buildingError: '', fatalError: '', linkError: '', error: '',
    addressLabel: '', importing: false, saving: false, contactName: '', phone: '', location: '' },

  onLoad(options = {}) {
    const linkError = backend.recordLinkError(options)
    if (linkError) { this.setData({ linkError, campusLoading: false }); return }
    this._id = options.addressId || ''
    this._legacyId = options.legacyAddressId || ''
    return this.openAddress()
  },
  async openAddress() {
    if (this.data.linkError) return
    this.setData({ fatalError: '', campusLoading: true, importing: Boolean(this._legacyId) })
    try {
      if (backend.provider() !== 'cloudrun') throw new Error('当前后端不支持宿舍地址管理')
      const saved = this._legacyId ? legacyAddresses().find(item => item.id === this._legacyId)
        : this._id ? (await listBuyerAddresses()).addresses.find(item => item.id === this._id) : null
      if ((this._id || this._legacyId) && !saved) throw new Error('该地址已删除，请返回后新增')
      if (saved) {
        this._saved = saved
        wx.setNavigationBarTitle({ title: this._legacyId ? '确认旧版地址' : '编辑收货地址' })
        this.setData({ addressLabel: saved.label || '', location: saved.location || '', contactName: saved.contactName || '', phone: saved.phone || '' })
      }
      await this.loadCampuses()
    } catch (error) { this.setData({ fatalError: error.message || '暂时无法打开地址', campusLoading: false }) }
  },

  async loadCampuses() {
    this.setData({ campusLoading: true, campusError: '' })
    try {
      const campuses = [campusPlaceholder, ...campusOptions(await api.request('listCampuses', { scope: 'directory' }))]
      const campusIndex = this._saved ? Math.max(0, campuses.findIndex(item => item._id === this._saved.deliveryCampusId)) : 0
      this.setData({ campusOptions: campuses, campusIndex })
      if (campusIndex) return this.loadBuildings(this._saved.deliveryBuildingId)
    } catch (error) { this.setData({ campusError: '校区加载失败，点击重试' }) }
    finally { this.setData({ campusLoading: false }) }
  },

  async loadBuildings(restoreId = '') {
    const campus = this.data.campusOptions[this.data.campusIndex]
    const seq = this._buildingSeq = (this._buildingSeq || 0) + 1
    this.setData({ buildingOptions: [buildingPlaceholder], buildingIndex: 0, buildingLoading: Boolean(campus?._id), buildingError: '' })
    if (!campus?._id) return
    try {
      const directory = await api.request('listCampusBuildings', { campusId: campus._id })
      if (seq !== this._buildingSeq) return
      const buildings = [buildingPlaceholder, ...(directory.buildings || [])]
      this.setData({ buildingOptions: buildings, buildingIndex: Math.max(0, buildings.findIndex(item => item._id === restoreId)) })
    } catch (error) {
      if (seq === this._buildingSeq) this.setData({ buildingError: '楼栋加载失败，点击重试' })
    } finally {
      if (seq === this._buildingSeq) this.setData({ buildingLoading: false })
    }
  },

  retryBuildings() {
    const campus = this.data.campusOptions[this.data.campusIndex]
    return this.loadBuildings(this._saved && this._saved.deliveryCampusId === campus?._id ? this._saved.deliveryBuildingId : '')
  },
  changeCampus(event) {
    const campusIndex = Number(event.detail.value)
    if (!this.data.campusOptions[campusIndex] || campusIndex === this.data.campusIndex) return
    const hadCampus = this.data.campusIndex || this._saved
    this._saved = null
    this.setData({ campusIndex, location: hadCampus ? '' : this.data.location, addressLabel: '', error: '' })
    return this.loadBuildings()
  },
  changeBuilding(event) {
    const buildingIndex = Number(event.detail.value)
    if (!this.data.buildingOptions[buildingIndex] || buildingIndex === this.data.buildingIndex) return
    this.setData({ buildingIndex, location: this.data.buildingIndex || this._saved ? '' : this.data.location, addressLabel: '', error: '' })
    this._saved = null
  },
  onField(event) { this.setData({ [event.currentTarget.dataset.field]: event.detail.value, error: '' }) },
  async submit() {
    if (this.data.saving || this.data.fatalError) return
    const { campusOptions, campusIndex, buildingOptions, buildingIndex, contactName, phone, location } = this.data
    const campus = campusOptions[campusIndex], building = buildingOptions[buildingIndex]
    try {
      if (this.data.campusLoading || this.data.buildingLoading) throw new Error('正在核对校区和楼栋，请稍候')
      if (!campus?._id || !building?._id) throw new Error('请选择目录里的校区和收货楼栋')
      this.setData({ saving: true, error: '' })
      await saveBuyerAddress({ deliveryCampusId: campus._id, deliveryBuildingId: building._id, contactName, phone, location }, this._id)
      if (this._legacyId) finishLegacyAddress(this._legacyId)
      wx.navigateBack()
    } catch (error) { this.setData({ error: error.message || '未能保存地址，请重试' }) }
    finally { this.setData({ saving: false }) }
  },
  onUnload() { this._buildingSeq = (this._buildingSeq || 0) + 1 }
})
