const { initLocalData, initializeBackend } = require('./utils/api')
const backend = require('./utils/backend')
const { startNearbyVisit } = require('./utils/nearby-visit')
const { clearDeliveryPreviews } = require('./utils/delivery-photo')
const { primeNotificationConfig } = require('./utils/notifications')

App({
  onLaunch() {
    this.globalData = {
      env: 'smooth-kiwi-d3gjwm74v84784b65',
      useCloud: true, // 仅本机演示时改为 false。
      startupState: 'idle',
      cloudRun: { env: 'prod-d7gxd4wxib91dfd2d', service: 'springboot-odu4', path: '/api/snacks' },
      appName: '宿舍补给站'
    }
    initLocalData()
    clearDeliveryPreviews()
    this.startBackend()
    this.refreshNearbyVisit()
  },

  onShow() {
    // 冷启动已预先安排；热启动由 onHide 清除上一个检查。
    if (!this.nearbyVisit) this.refreshNearbyVisit()
  },

  refreshNearbyVisit(options) {
    this.nearbyVisit?.stop()
    this.nearbyVisit = startNearbyVisit(this.globalData, options)
    return this.nearbyVisit
  },

  onHide() {
    this.nearbyVisit?.stop()
    this.nearbyVisit = null
  },

  /** 初始化代码指定的会话后端；失败不自动换库，主动重试不重发业务请求。 */
  startBackend(retry = false) {
    const config = this.globalData
    if (config.startupState === 'loading' || config.startupState === 'ready') return config.cloudReady
    config.startupState = 'loading'
    let stage = '初始化微信云能力'
    config.cloudReady = Promise.resolve().then(async () => {
      if (config.useCloud) {
        if (!wx.cloud) throw new Error('当前微信版本不支持云服务')
        await wx.cloud.init({ env: config.env, traceUser: true })
      }
      stage = '初始化本次运行后端'
      await initializeBackend(config)
      config.startupState = 'ready'
    })
    // 通知是可选能力；它等待业务就绪，但不会让初始化 Promise 等待自身。
    config.cloudReady.then(() => {
      primeNotificationConfig(true).catch(error => console.warn('通知配置加载失败', error))
      if (retry) {
        this.refreshNearbyVisit()
        wx.reLaunch({ url: '/pages/home/index', fail: error => wx.showToast({ title: backend.errorDetail(error), icon: 'none' }) })
      }
    }, error => {
      config.startupState = 'failed'
      console.error('小程序启动失败', { stage, error })
      wx.showModal({
        title: '后端启动失败', content: `${stage}失败：${backend.errorDetail(error)}。未自动回退或重试业务请求。`,
        confirmText: '重试启动', cancelText: '稍后再试',
        success: result => { if (result.confirm) this.startBackend(true) }
      })
    }).catch(error => console.warn('启动提示或导航失败', error))
    return config.cloudReady
  },

  globalData: {}
})
