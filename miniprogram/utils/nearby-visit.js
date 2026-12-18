const api = require('./api')
const backend = require('./backend')
const location = require('./campus-location')
const { validPoint, nearbyCampuses } = require('./campus')

async function queryAvailableStores(ids, session) {
  try {
    // 仅发送公开校区 ID，不上传或持久化用户坐标。
    const stores = await api.request('listNearbyAvailableStores', { campusIds: ids.slice(0, 100) }, session)
    if (!Array.isArray(stores)) throw new Error('附近店铺响应无效')
    const valid = new Set(ids)
    const nearby = stores.filter(store => store && valid.has(store.campusId))
    return { state: nearby.length ? 'ready' : 'empty', stores: nearby }
  } catch (error) { return { state: 'error', stores: [] } }
}

/** 校区资格先返回，接单推荐独立查询；即使推荐接口失败，也不撤销合法校区。 */
function startNearbyVisit(session, { interactive = false } = {}) {
  let stopped = false
  const visit = { stop() { stopped = true }, checkedAt: null }
  visit.campuses = (async () => {
    if (backend.provider(session) !== 'cloudrun') return { state: 'off' }
    let discovery
    try { discovery = await api.request('getCampusDiscovery', {}, session) }
    catch (error) { return stopped ? null : { state: 'directory-error' } }
    if (stopped) return null
    if (typeof discovery?.nearbyEnabled !== 'boolean') return { state: 'directory-error' }
    if (!discovery.nearbyEnabled) return { state: 'off' }
    if (!location.included || !location.available()) return { state: 'unavailable' }
    if (!Array.isArray(discovery.campuses)) return { state: 'directory-error' }
    const directory = discovery.campuses.filter(campus => campus && campus._id && validPoint(campus))
    if (!directory.length) return { state: 'no-directory' }

    try {
      if (!interactive) {
        const allowed = await location.canCheckSilently()
        if (stopped) return null
        if (!allowed) return { state: 'permission' }
      }
      const point = await location.getPoint()
      if (stopped) return null
      if (!validPoint(point)) return { state: 'location-error' }
      const choices = nearbyCampuses(point, directory)
      visit.checkedAt = Date.now()
      return { state: choices.length ? 'ready' : 'empty', choices, checkedAt: visit.checkedAt }
    } catch (error) { return stopped ? null : { state: 'location-error' } }
  })()
  visit.recommendations = visit.campuses.then(async match => {
    if (stopped || match?.state !== 'ready') return null
    const result = await queryAvailableStores(match.choices.map(campus => campus._id), session)
    return stopped ? null : result
  })
  return visit
}

module.exports = { startNearbyVisit }
