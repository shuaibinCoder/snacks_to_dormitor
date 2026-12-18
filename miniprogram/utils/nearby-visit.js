const api = require('./api')
const backend = require('./backend')
const location = require('./campus-location')
const { validPoint, distanceKm, nearbyCampuses, CAMPUS_DEPARTURE_KM } = require('./campus')

function matchCampusIds(point, campuses) {
  return { ids: nearbyCampuses(point, campuses).map(item => item._id),
    outsideIds: campuses.filter(item => validPoint(item) && distanceKm(point, item) > CAMPUS_DEPARTURE_KM).map(item => item._id) }
}

async function queryAvailableStores(ids, session) {
  if (!ids.length) return { state: 'empty', stores: [] }
  try {
    // 仅发送由公开目录得出的校区 ID，坐标从不离开本机。
    const stores = await api.request('listNearbyAvailableStores', { campusIds: ids.slice(0, 100) }, session)
    if (!Array.isArray(stores)) throw new Error('附近店铺响应无效')
    return { state: stores.length ? 'ready' : 'empty', stores }
  } catch (error) { return { state: 'error', stores: [] } }
}

// App 每次进入前台只创建一次。即使从订单或分享直达，也不弹授权、不跳页。
function startNearbyVisit(session) {
  if (!location.included || !location.available() || backend.provider(session) !== 'cloudrun') return null
  let stopped = false
  const discovery = api.request('getCampusDiscovery', {}, session).catch(() => null)
  const result = discovery.then(async config => {
    if (stopped) return null
    if (!config) return { state: 'error' }
    if (config.nearbyEnabled !== true) return { state: 'off' }
    const campuses = Array.isArray(config.campuses) ? config.campuses : []
    if (!campuses.some(validPoint)) return { state: 'no-directory' }
    try {
      const authorized = await location.canCheckSilently()
      if (stopped) return null
      if (!authorized) return { state: 'permission' }
      const point = await location.getPoint()
      if (stopped) return null
      if (!validPoint(point)) return { state: 'error' }
      const match = matchCampusIds(point, campuses)
      const available = await queryAvailableStores(match.ids, session)
      return stopped ? null : { ...match, ...available }
    } catch (error) { return stopped ? null : { state: 'error' } }
  })
  return { discovery, result, stop() { stopped = true } }
}

module.exports = { matchCampusIds, queryAvailableStores, startNearbyVisit }
