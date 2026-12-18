const { getBuyerProfile } = require('../../utils/buyer-account')

Component({
  data: { visible: false, nickname: '' },
  lifetimes: { attached() { this.refresh() }, detached() { this._detached = true } },
  pageLifetimes: { show() { this.refresh() } },
  methods: {
    async refresh() {
      if (this._requested || this._loading) return
      this._loading = true
      try {
        const profile = await getBuyerProfile(true)
        this._requested = true
        if (!this._detached) this.setData({ visible: profile.showWelcome === true, nickname: profile.nickname })
      } catch (error) { /* 资料接口不可用不阻塞逛店；下次进入时重试 */ }
      finally { this._loading = false }
    },
    editNickname() {
      wx.navigateTo({ url: '/pages/nickname/index?welcome=1',
        events: { nicknameSaved: () => this.setData({ visible: false }) } })
    },
    useDefault() { this.setData({ visible: false }) }
  }
})
