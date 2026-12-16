/** 仅用历史订单确定商品与数量；价格、库存、上下架全以当前店铺为准。 */
function rebuildFromOrder(order, products) {
  const available = new Map(products.map(product => [product._id, product]))
  const cartMap = {}
  const issues = []
  for (const item of order.items || []) {
    const wanted = Number(item.quantity)
    if (!Number.isInteger(wanted) || wanted < 1) continue
    const product = available.get(item.productId)
    const stock = Math.max(0, Math.floor(Number(product && product.stock) || 0))
    const count = Number(cartMap[item.productId]) || 0
    const quantity = product && product.status !== 'OFF' ? Math.max(0, Math.min(wanted, stock - count)) : 0
    if (quantity) cartMap[item.productId] = count + quantity
    const name = product && product.name || item.name || '商品'
    if (!product || product.status === 'OFF') issues.push(`${name}已下架，未加入`)
    else if (!quantity) issues.push(`${name}库存不足，未再加入`)
    else if (quantity < wanted) issues.push(`${name}库存不足，已加入 ${quantity} 件`)
    if (quantity && Number(product.price) !== Number(item.price)) issues.push(`${name}价格已变，按当前价格结算`)
  }
  return { cartMap, issues: Array.from(new Set(issues)) }
}

module.exports = { rebuildFromOrder }
