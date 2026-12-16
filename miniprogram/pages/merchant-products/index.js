const api = require('../../utils/api')
const { decorateProduct, decorateOrder } = require('../../utils/format')

Page({
  data: { activeTab: 'products', store: null, products: [], orders: [], loading: true, loadError: '', productsError: '', ordersError: '' },
  onLoad(options) { if (options.tab === 'orders') this.setData({ activeTab: 'orders' }) },
  onShow() { return this.loadData() },
  onPullDownRefresh() { this.loadData().finally(() => wx.stopPullDownRefresh()) },
  async loadData() {
    this.setData({ loading: true, loadError: '', productsError: '', ordersError: '' })
    try {
      const store = await api.request('getMyStore')
      if (!store || store.approvalStatus !== 'APPROVED') return wx.redirectTo({ url: '/pages/merchant-apply/index' })
      this.setData({ store })
      // 商品和订单分别处理。订单表未升级或请求失败时，不应把商品库存也显示为空。
      await Promise.all([
        api.request('listProducts', { storeId: store._id })
          .then(products => this.setData({ products: products.map(decorateProduct) }))
          .catch(error => this.setData({ productsError: error.message || '商品加载失败' })),
        api.request('listOrders', { role: 'merchant' })
          .then(orders => this.setData({ orders: orders.map(decorateOrder) }))
          .catch(error => this.setData({ ordersError: error.message || '订单加载失败' }))
      ])
    } catch (error) {
      this.setData({ loadError: error.message || '店铺资料加载失败' })
    } finally {
      this.setData({ loading: false })
    }
  },
  switchTab(event) { this.setData({ activeTab: event.currentTarget.dataset.tab }); wx.setNavigationBarTitle({ title: event.currentTarget.dataset.tab === 'products' ? '商品库存' : '订单管理' }) },
  editProduct(event) { const id = event.currentTarget.dataset.id; wx.navigateTo({ url: `/pages/merchant-product/index${id ? '?id=' + id : ''}` }) },
  toggleProduct(event) {
    const item = this.data.products.find(product => product._id === event.currentTarget.dataset.id)
    if (!item) return
    const nextStatus = item.status === 'ON' ? 'OFF' : 'ON'
    wx.showModal({
      title: nextStatus === 'ON' ? '上架商品' : '下架商品',
      content: nextStatus === 'ON'
        ? `确认上架“${item.name}”吗？上架后学生可以在店铺中看到并下单。`
        : `确认下架“${item.name}”吗？下架后学生将看不到该商品。`,
      success: async result => {
        if (!result.confirm) return
        try {
          await api.request('toggleProduct', { productId: item._id, status: nextStatus, version: item.version })
          await this.loadData()
          wx.showToast({ title: nextStatus === 'ON' ? '已上架' : '已下架' })
        } catch (error) {
          wx.showToast({ title: error.message || '操作失败', icon: 'none' })
        }
      }
    })
  },
  openOrder(event) { wx.navigateTo({ url: `/pages/order/index?id=${event.currentTarget.dataset.id}&mode=merchant` }) }
})
