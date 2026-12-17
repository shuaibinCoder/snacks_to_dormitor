function buildingNames(scope) {
  return (scope && scope.buildings || []).map(building => building.name).join('、')
}

function allowedBuilding(scope, campusId, buildingId) {
  if (!scope || scope.ready !== true || !campusId || !buildingId || scope.campusId !== campusId) return null
  return (scope.buildings || []).find(building => building._id === buildingId) || null
}

module.exports = { buildingNames, allowedBuilding }
