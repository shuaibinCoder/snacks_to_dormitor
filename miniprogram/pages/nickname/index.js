const { getBuyerProfile, saveBuyerNickname, suggestBuyerNickname } = require('../../utils/buyer-account')

Page({
  data: { draft: '', welcome: false, wechatInput: false, wechatMode: false, focusing: false,
    loading: true, saving: false, suggesting: false, loadError: '', error: '' },
  onLoad(options = {}) {
    this.setData({ welcome: options.welcome === '1',
      wechatInput: typeof wx.canIUse === 'function' && wx.canIUse('input.type.nickname') })
    return this.loadNickname()
  },
  async loadNickname() {
    this.setData({ loading: true, loadError: '' })
    try {
      const profile = await getBuyerProfile()
      this._manualDraft = profile.nickname
      this.setData({ draft: profile.nickname })
    } catch (error) { this.setData({ loadError: '暂时无法读取昵称' }) }
    finally { this.setData({ loading: false }) }
  },
  useWechatNickname() {
    if (!this.data.wechatInput || this.data.saving) return
    this._failedReview = false
    this.setData({ wechatMode: true, draft: '', error: '', focusing: true })
  },
  useManualNickname() {
    this._failedReview = false
    this.setData({ wechatMode: false, draft: this._manualDraft, error: '', focusing: false })
  },
  onBlur() { this.setData({ focusing: false }) },
  onInput(event) {
    if (!this.data.wechatMode) this._manualDraft = event.detail.value
    this._failedReview = false
    if (this.data.error) this.setData({ error: '' })
  },
  onNicknameReview(event) {
    if (!this.data.wechatMode) return
    this._failedReview = event.detail.passed === false
    if (this._failedReview) this.setData({ error: '昵称未通过微信校验，请换一个再保存。' })
  },
  async changeDefault() {
    if (this.data.saving || this.data.suggesting) return
    const original = this._manualDraft
    const wechatMode = this.data.wechatMode
    this.setData({ suggesting: true })
    try {
      const result = await suggestBuyerNickname(original)
      // 请求过程中如果用户继续手填或切换了方式，不覆盖刚输入的内容。
      if (original !== this._manualDraft || wechatMode !== this.data.wechatMode || this.data.saving) return
      this._failedReview = false
      this._manualDraft = result.nickname
      this.setData({ draft: result.nickname, error: '', wechatMode: false, focusing: false })
    } catch (error) { this.setData({ error: error.message || '暂时没能换昵称，请重试' }) }
    finally { this.setData({ suggesting: false }) }
  },
  submitManual() {
    if (!this.data.wechatMode) return this.save(this._manualDraft)
  },
  submitWechat(event) {
    if (!this.data.wechatMode || this._failedReview) return
    // 微信审核后的表单值是权威值，不读取原生输入过程中未审核的草稿。
    return this.save(event.detail.value.nickname || '')
  },
  skip() { this.finish() },
  finish() {
    this.getOpenerEventChannel?.()?.emit?.('nicknameSaved')
    wx.navigateBack()
  },
  async save(value) {
    if (this.data.saving || this.data.loading || this.data.loadError) return
    this.setData({ saving: true, error: '' })
    try { await saveBuyerNickname(value); this.finish() }
    catch (error) { this.setData({ error: error.message || '未能保存昵称，请稍后重试。' }) }
    finally { this.setData({ saving: false }) }
  }
})
