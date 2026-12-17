const ALL_CAMPUSES = { _id: '', label: '全部校区' }
const CHOOSE_CAMPUS = { _id: '', label: '请选择服务校区' }
const NEARBY_CAMPUS_RADIUS_KM = 3
// 模糊定位越过候选边界一点，不足以提示用户换校区。
const CAMPUS_DEPARTURE_KM = NEARBY_CAMPUS_RADIUS_KM + 0.5

function campusOptions(rows) {
  return rows.map(item => ({ ...item, label: `${item.schoolName} · ${item.campusName}` }))
}

function pickerCampus(options, event) {
  const value = event.detail.value
  if (value === '' || value === null || value === undefined) return null
  return options[Number(value)] || null
}

function validPoint(point) {
  return !!point && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
}

function distanceKm(point, target) {
  if (!validPoint(point) || !validPoint(target)) return Infinity
  const radians = Math.PI / 180
  const a = Math.sin((target.latitude - point.latitude) * radians / 2) ** 2 +
    Math.cos(point.latitude * radians) * Math.cos(target.latitude * radians) *
    Math.sin((target.longitude - point.longitude) * radians / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)))
}

// 只在手机内存中排序，不上传或保存学生坐标。不向学生承诺配送距离。
function nearbyCampuses(point, campuses) {
  if (!validPoint(point)) return []
  return campuses.map(campus => ({ campus, km: distanceKm(point, campus) }))
    .filter(item => item.km <= NEARBY_CAMPUS_RADIUS_KM).sort((a, b) => a.km - b.km)
    .map(item => item.campus)
}

module.exports = { ALL_CAMPUSES, CHOOSE_CAMPUS, campusOptions, pickerCampus, validPoint, distanceKm,
  nearbyCampuses, NEARBY_CAMPUS_RADIUS_KM, CAMPUS_DEPARTURE_KM }
