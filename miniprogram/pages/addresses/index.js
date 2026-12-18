const backend = require('../../utils/backend')
const { listBuyerAddresses, deleteBuyerAddress, setDefaultBuyerAddress } = require('../../utils/buyer-account')
const { legacyAddresses, clearLegacyAddresses } = require('../../utils/legacy-buyer')

Page({
  data: { addresses: [], legacy: [], defaultId: '', loading: true, changing: false, unsupported: false, error: '' },
  onShow() { return this.loadAddresses() },
  async loadAddresses() {
    this.setData({ loading: true, error: '' })
    try {
      const unsupported = backend.provider() !== 'cloudrun'
      if (unsupported) this.setData({ unsupported, addresses: [], legacy: [], defaultId: '' })
      else this.setData({ unsupported, ...await listBuyerAddresses(), legacy: legacyAddresses() })
    } catch (error) { this.setData({ error: '暂时无法读取常用地址。' }) }
    finally { this.setData({ loading: false }) }
  },
  addAddress() { wx.navigateTo({ url: '/pages/address-edit/index' }) },
  editAddress(event) {
    wx.navigateTo({ url: `/pages/address-edit/index?addressId=${encodeURIComponent(event.currentTarget.dataset.id)}` })
  },
  importAddress(event) {
    wx.navigateTo({ url: `/pages/address-edit/index?legacyAddressId=${encodeURIComponent(event.currentTarget.dataset.id)}` })
  },
  discardLegacy() {
    wx.showModal({ title: '不导入旧地址？', content: '将清除本机待导入的旧地址，不影响云端地址和历史订单。',
      confirmText: '清除', confirmColor: '#a23820', success: result => {
        if (!result.confirm) return
        clearLegacyAddresses()
        this.setData({ legacy: legacyAddresses() })
      } })
  },
  makeDefault(event) {
    return this.changeAddress(setDefaultBuyerAddress, event.currentTarget.dataset.id, '未能设置默认地址')
  },
  deleteAddress(event) {
    const { id } = event.currentTarget.dataset
    return wx.showModal({ title: '删除常用地址？', content: '同一微信账号的其他设备也会同步移除，不影响已提交的订单。',
      confirmText: '删除', confirmColor: '#a23820', success: result => {
        if (result.confirm) return this.changeAddress(deleteBuyerAddress, id, '未能删除地址')
      } })
  },
  async changeAddress(action, id, message) {
    if (this.data.changing) return
    this.setData({ changing: true })
    try { this.setData(await action(id)) }
    catch (error) { wx.showToast({ title: error.message || message, icon: 'none' }) }
    finally { this.setData({ changing: false }) }
  }
})
