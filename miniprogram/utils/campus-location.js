// 由 tools/set-campus-location.js 打包；主动定位和用户自愿开启的前台检查共用此模块。
function available() { return typeof wx.getFuzzyLocation === 'function' }

function getPoint() {
  return new Promise((resolve, reject) => {
    wx.getFuzzyLocation({ type: 'gcj02', success: resolve, fail: reject })
  })
}

// 只查询授权状态，不主动要求授权。无法确认任一状态时跳过自动定位。
function canCheckSilently() {
  if (typeof wx.getSetting !== 'function' || typeof wx.getPrivacySetting !== 'function') return Promise.resolve(false)
  return Promise.all([
    new Promise((resolve, reject) => wx.getSetting({ success: resolve, fail: reject })),
    new Promise((resolve, reject) => wx.getPrivacySetting({ success: resolve, fail: reject }))
  ]).then(([settings, privacy]) => Boolean(privacy && privacy.needAuthorization === false &&
    settings && settings.authSetting && settings.authSetting['scope.userFuzzyLocation'] === true), () => false)
}

module.exports = { included: true, available, getPoint, canCheckSilently }
