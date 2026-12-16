// 定位待微信审核；此构建不打包定位 API。通过 tools/set-campus-location.js 启用。
module.exports = { included: false, available: () => false }
