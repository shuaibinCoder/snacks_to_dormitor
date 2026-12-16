// 由构建脚本启用。只有管理员主动点「地图选点」时才打开微信地图。
function available() { return typeof wx.chooseLocation === 'function' }

function pick(center) {
  return new Promise((resolve, reject) => {
    wx.chooseLocation({ ...center, success: resolve, fail: reject })
  })
}

module.exports = { included: true, available, pick }
