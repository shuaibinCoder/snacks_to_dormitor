const { ORDER_STATUS } = require('./constants')
const { money, formatTime } = require('./format')

const ACTIVE_STATUS = new Set(['CREATED', 'ACCEPTED', 'DELIVERING', 'DELIVERED'])
const byCreatedTime = (a, b) => a.createdAt - b.createdAt || a._id.localeCompare(b._id)
const deadlineOrLast = order => order.deadlineAt || Infinity

function merchantQueueRows(orders, storeId) {
  return orders.filter(order => order && order.storeId === storeId && typeof order._id === 'string'
    && order._id && ACTIVE_STATUS.has(order.status))
}

function queueCard(order) {
  const items = Array.isArray(order.items) ? order.items.filter(Boolean) : []
  const itemCount = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)
  const summary = items.slice(0, 2).map(item => `${item.name || '商品'} ×${Number(item.quantity) || 0}`).join('、')
  const status = ORDER_STATUS[order.status]
  return {
    _id: order._id, orderNo: order.orderNo || '', status: order.status, statusText: order.status === 'CREATED' ? '待接单' : status.text,
    statusClass: status.className, createdAt: Number(order.createdAt) || 0, createdAtText: formatTime(order.createdAt),
    deadlineAt: Math.max(0, Number(order.acceptDeadlineAt) || 0), totalText: money(order.totalAmount),
    itemSummary: itemCount ? `${summary}${items.length > 2 ? ' 等' : ''} · 共 ${itemCount} 件` : (summary || '查看商品明细'),
    locationText: order.location || (order.deliveryMethod === '到店自取' ? '到店自取' : '交付位置未填写')
  }
}

function buildMerchantQueue(orders) {
  const pending = [], fulfillment = []
  for (const order of orders) {
    if (!ACTIVE_STATUS.has(order.status)) continue
    const card = queueCard(order)
    if (order.status === 'CREATED') pending.push(card)
    else fulfillment.push(card)
  }
  pending.sort((a, b) => deadlineOrLast(a) - deadlineOrLast(b) || byCreatedTime(a, b))
  fulfillment.sort(byCreatedTime)
  return { pendingQueue: pending, fulfillmentQueue: fulfillment }
}

function queueClock(deadline, now) {
  if (!deadline) return { text: '未设置接单时限', expired: false }
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))
  if (!seconds) return { text: '已到接单时限', expired: true }
  const remaining = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
  return { text: `剩余 ${remaining}`, expired: false }
}

module.exports = { merchantQueueRows, buildMerchantQueue, queueClock }
