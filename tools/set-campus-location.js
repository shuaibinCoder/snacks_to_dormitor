const fs = require('node:fs')
const path = require('node:path')
const command = process.argv[2]
if (!['enable', 'disable'].includes(command)) throw new Error('用法：node tools/set-campus-location.js enable|disable')

const mini = path.resolve(__dirname, '../miniprogram')
const appJson = path.join(mini, 'app.json')
const driver = path.join(mini, 'utils/campus-location.js')
const app = JSON.parse(fs.readFileSync(appJson, 'utf8'))
const api = 'getFuzzyLocation'
const scope = 'scope.userLocation'
const desc = '仅用于推荐附近有店铺的校区，不保存你的位置'
const declarations = (app.requiredPrivateInfos || []).filter(name => name !== api)
if (command === 'enable') {
  declarations.push(api)
  app.permission = app.permission || {}
  if (!app.permission[scope]) app.permission[scope] = { desc }
  fs.copyFileSync(path.join(__dirname, 'campus-location.enabled.js'), driver)
} else {
  if (app.permission && app.permission[scope] && app.permission[scope].desc === desc) {
    delete app.permission[scope]
    if (!Object.keys(app.permission).length) delete app.permission
  }
  fs.writeFileSync(driver, '// 定位待微信审核；此构建不打包定位 API。通过 tools/set-campus-location.js 启用。\nmodule.exports = { included: false, available: () => false }\n')
}
if (declarations.length) app.requiredPrivateInfos = declarations
else delete app.requiredPrivateInfos
fs.writeFileSync(appJson, JSON.stringify(app, null, 2) + '\n')
console.log(command === 'enable' ? '已打包模糊定位。请确认微信接口权限及隐私指引后再提审。' : '已关闭模糊定位；手动校区和搜索不受影响。')
