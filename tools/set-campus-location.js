const fs = require('node:fs')
const path = require('node:path')

const capabilities = {
  fuzzy: {
    api: 'getFuzzyLocation', driver: 'campus-location',
    offComment: '此构建不打包模糊定位 API。通过 tools/set-campus-location.js enable 启用。'
  },
  map: {
    api: 'chooseLocation', driver: 'campus-map-picker',
    offComment: '地图选点需独立授权。启用后才在小程序构建中打包；不影响首页模糊定位。'
  }
}
const command = process.argv[2]
if (!['enable', 'disable', 'enable-map', 'disable-map'].includes(command)) {
  throw new Error('用法：node tools/set-campus-location.js enable|disable|enable-map|disable-map')
}
const enabled = command.startsWith('enable')
const isMap = command.endsWith('-map')
const capability = capabilities[isMap ? 'map' : 'fuzzy']
const mini = path.resolve(__dirname, '../miniprogram')
const appJson = path.join(mini, 'app.json')
const driver = path.join(mini, 'utils', `${capability.driver}.js`)
const app = JSON.parse(fs.readFileSync(appJson, 'utf8'))
const declarations = new Set(app.requiredPrivateInfos || [])

if (enabled) {
  declarations.add(capability.api)
  fs.copyFileSync(path.join(__dirname, `${capability.driver}.enabled.js`), driver)
} else {
  declarations.delete(capability.api)
  fs.writeFileSync(driver, `// ${capability.offComment}\nmodule.exports = { included: false, available: () => false }\n`)
}

// 两项功能共用 app.json 的位置用途字段；关闭一项不能删掉另一项的声明。
const scope = 'scope.userLocation'
const descriptions = {
  fuzzy: '仅用于推荐附近有店铺的校区，不保存你的位置',
  map: '仅用于管理员在地图上设置校区中心点',
  both: '用于推荐附近校区和管理员设置校区中心点'
}
const hasFuzzy = declarations.has(capabilities.fuzzy.api)
const hasMap = declarations.has(capabilities.map.api)
const previous = app.permission && app.permission[scope]
const managesDescription = previous && Object.values(descriptions).includes(previous.desc)
if (hasFuzzy || hasMap) {
  if (!previous || managesDescription) {
    app.permission = app.permission || {}
    app.permission[scope] = { desc: descriptions[hasFuzzy && hasMap ? 'both' : hasFuzzy ? 'fuzzy' : 'map'] }
  }
} else if (managesDescription && declarations.size === 0) {
  delete app.permission[scope]
  if (!Object.keys(app.permission).length) delete app.permission
}
if (declarations.size) app.requiredPrivateInfos = [...declarations]
else delete app.requiredPrivateInfos
fs.writeFileSync(appJson, JSON.stringify(app, null, 2) + '\n')
console.log(`${enabled ? '已打包' : '已移除'}${isMap ? '地图选点' : '模糊定位'}；另一项位置能力未改动。`)
