// 仅迁移旧版本的两种本机地址格式。新版不再写入本机昵称或地址簿。
const backend = require('./backend')
const NICKNAME_KEY = 'snacks_buyer_nickname'
const BOOK_KEY = 'snacks_dorm_address_book'
const SINGLE_KEY = 'snacks_checkout_dorm_address'

function read(key) { try { return wx.getStorageSync(key) } catch (error) { return null } }
function remove(key) { try { wx.removeStorageSync(key) } catch (error) { /* 下次仍可重试；服务端不重复导入 */ } }

function legacyNickname() {
  const old = read(NICKNAME_KEY)
  if (typeof old?.nickname !== 'string' || !old.nickname.trim()) return null
  return { nickname: old.nickname, welcomeSeen: old.completed === true || old.welcomeShown === true }
}
function clearLegacyNickname() { remove(NICKNAME_KEY) }

function legacyAddresses() {
  const book = read(backend.cacheKey(BOOK_KEY))
  if (Array.isArray(book?.addresses)) return book.addresses.filter(address => address && typeof address.id === 'string' && address.id)
  const old = read(backend.cacheKey(SINGLE_KEY))
  if (!old?.deliveryCampusId || !old.deliveryBuildingId || !old.location) return []
  // 单条历史缓存的联系人可能来自另一个订单或到店自取，不能自动拼给这条地址。
  return [{ ...old, contactName: '', phone: '', id: 'legacy' }]
}
function clearLegacyAddresses() {
  remove(backend.cacheKey(SINGLE_KEY))
  remove(backend.cacheKey(BOOK_KEY))
}
function finishLegacyAddress(id) {
  const remaining = legacyAddresses().filter(address => address.id !== id)
  if (!remaining.length) return clearLegacyAddresses()
  // 只缩减旧待导入清单，不将任何服务器数据写回本机。
  try { wx.setStorageSync(backend.cacheKey(BOOK_KEY), { addresses: remaining }) } catch (error) { /* 再导入时服务器将去重 */ }
  remove(backend.cacheKey(SINGLE_KEY))
}

module.exports = { legacyNickname, clearLegacyNickname, legacyAddresses, clearLegacyAddresses, finishLegacyAddress }
