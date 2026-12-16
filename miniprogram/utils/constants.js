const ORDER_STATUS = {
  CREATED: { text: '待商家接单', className: 'status-warn' },
  ACCEPTED: { text: '备货中', className: 'status-info' },
  DELIVERING: { text: '配送中', className: 'status-info' },
  DELIVERED: { text: '待确认收货', className: 'status-warn' },
  COMPLETED: { text: '已完成', className: 'status-success' },
  CANCELED: { text: '已取消', className: 'status-muted' },
  REJECTED: { text: '商家已拒单', className: 'status-muted' },
  TIMEOUT_CLOSED: { text: '超时未接单', className: 'status-muted' }
}

const ORDER_REJECT_REASONS = [
  { code: 'OUT_OF_STOCK', label: '缺货' },
  { code: 'OUT_OF_RANGE', label: '超出配送范围' },
  { code: 'UNAVAILABLE', label: '临时无法配送' },
  { code: 'OTHER', label: '其他原因' }
]

const DELIVERY_METHODS = ['送到寝室门口', '楼层公共区域交付', '送到一楼', '到店自取']
const PRODUCT_EMOJIS = ['🥤', '🍜', '🍪', '🍫', '🥛', '🍬', '🧻', '🔌', '🥔', '🍞']

module.exports = { ORDER_STATUS, ORDER_REJECT_REASONS, DELIVERY_METHODS, PRODUCT_EMOJIS }
