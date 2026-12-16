// 通过 tools/set-campus-location.js 生成到小程序目录。用户点击时才读取一次位置。
function available() { return typeof wx.getFuzzyLocation === 'function' }

function getPoint() {
  return new Promise((resolve, reject) => {
    wx.getFuzzyLocation({ type: 'gcj02', success: resolve, fail: reject })
  })
}

module.exports = { included: true, available, getPoint }
