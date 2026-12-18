// 业务只走 Java 云托管；本机演示仅由启动配置显式开启。
function settings() {
  try { return getApp().globalData || {} } catch (error) { return {} }
}
function provider(config = settings()) {
  if (!config.useCloud) return 'local'
  if (config.backendProvider && config.backendProvider !== 'cloudrun') throw new Error('业务后端仅支持云托管 Java')
  return 'cloudrun'
}
/** 页面读取结算、通知等后端命名空间前，必须先等待冷启动完成。 */
async function ready(config = settings()) {
  if (config.useCloud && config.cloudReady) await config.cloudReady
  provider(config)
}
function label(config = settings()) {
  return { cloudrun: '云托管 · Java', local: '本机演示数据' }[provider(config)]
}
function namespace(config = settings()) {
  const type = provider(config)
  const run = config.cloudRun || {}
  return JSON.stringify([type, type === 'cloudrun' ? run.env || '' : '', type === 'cloudrun' ? run.service || '' : ''])
}
function cacheKey(name, config = settings()) { return `${name}:${encodeURIComponent(namespace(config))}` }
function withBackend(path) {
  return `${path}${path.includes('?') ? '&' : '?'}backend=${provider()}&backendScope=${encodeURIComponent(namespace())}`
}
/** 只校验目标页携带的显式标记；未标记的记录交给当前服务及其权限校验。 */
function recordLinkError(query = {}, config = settings()) {
  if (!query.backend && !query.backendScope) return ''
  const source = provider(config)
  const scope = namespace(config)
  if ((!query.backend || query.backend === source) &&
      (!query.backendScope || query.backendScope === scope || query.backendScope === encodeURIComponent(scope))) return ''
  return '此链接不适用于当前版本，请从小程序内重新打开。'
}
function savePendingCheckout(value) {
  const saved = { ...value, source: namespace(), requestId: `checkout_${Date.now()}_${Math.random().toString(36).slice(2, 12)}` }
  wx.setStorageSync(cacheKey('snacks_pending_checkout'), saved)
  return saved
}
function getPendingCheckout() {
  const saved = wx.getStorageSync(cacheKey('snacks_pending_checkout'))
  return saved && saved.source === namespace() ? saved : null
}
function saveCheckoutAttempt(order, rememberAddress = false) {
  const pending = getPendingCheckout()
  if (!pending || pending.requestId !== order.requestId) throw new Error('待结算数据已变化，请重新进入结算页')
  wx.setStorageSync(cacheKey('snacks_pending_checkout'), { ...pending, attempt: order, rememberAddress: rememberAddress === true })
}
/** Only clear an attempt after the server definitively rejected it before creation. */
function clearCheckoutAttempt(requestId) {
  const pending = getPendingCheckout()
  if (!pending || pending.requestId !== requestId) return
  const { attempt, rememberAddress, ...draft } = pending
  wx.setStorageSync(cacheKey('snacks_pending_checkout'), draft)
}
function clearPendingCheckout() { wx.removeStorageSync(cacheKey('snacks_pending_checkout')) }
function errorDetail(error) {
  const detail = String(error && (error.message || error.errMsg) || (typeof error === 'string' ? error : '') || '未知错误')
  const code = error && (error.errCode === undefined ? error.code : error.errCode)
  return `${detail}${code === undefined || code === null ? '' : `（${code}）`}`
}
module.exports = { settings, ready, provider, label, namespace, cacheKey, withBackend, recordLinkError, savePendingCheckout, getPendingCheckout, saveCheckoutAttempt, clearCheckoutAttempt, clearPendingCheckout, errorDetail }
