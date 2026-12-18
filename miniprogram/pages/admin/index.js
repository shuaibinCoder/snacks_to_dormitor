const api = require('../../utils/api')
const backend = require('../../utils/backend')
const { PLATFORM_ROLE_NAMES } = require('../../utils/roles')
const { formatTime } = require('../../utils/format')

Page({
  data: {
    loading: true, dashboard: null, roleName: '', canApprove: false, canManageTeam: false,
    showBackendInfo: false, backendProvider: '', backendLabel: '',
    cloudRunEnv: '', cloudRunService: '', dashboardError: ''
  },
  onShow() { this.loadData() },
  onPullDownRefresh() { this.loadData().finally(() => wx.stopPullDownRefresh()) },
  async loadData() {
    if (this._loading) return
    this._loading = true
    this.setData({ loading: true, showBackendInfo: false, dashboardError: '' })
    const config = backend.settings()
    this.setData({
      backendProvider: backend.provider(config), backendLabel: backend.label(config),
      cloudRunEnv: (config.cloudRun || {}).env || '', cloudRunService: (config.cloudRun || {}).service || ''
    })
    try {
      await backend.ready(config)
      const dashboard = await api.request('getAdminDashboard')
      dashboard.recentLogs = (dashboard.recentLogs || []).map(item => ({ ...item, createdAtText: formatTime(item.createdAt) }))
      this.setData({
        dashboard, roleName: PLATFORM_ROLE_NAMES[dashboard.role] || dashboard.role,
        canApprove: ['PLATFORM_ADMIN', 'SUPER_ADMIN'].includes(dashboard.role),
        canManageTeam: ['PLATFORM_ADMIN', 'SUPER_ADMIN'].includes(dashboard.role),
        showBackendInfo: config.useCloud && dashboard.role === 'SUPER_ADMIN'
      })
    } catch (error) {
      this.setData({ dashboard: null, roleName: '', canApprove: false, canManageTeam: false,
        dashboardError: backend.errorDetail(error) })
    } finally {
      this._loading = false
      this.setData({ loading: false })
    }
  },
  go(event) { wx.navigateTo({ url: event.currentTarget.dataset.url }) }
})
