const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const { createRequire } = require('node:module')

function mount({ mode = 0, cancel, confirm = true, buyer = false, photo = true, pickup = false, failUpdate = false } = {}) {
  const calls = [], local = [], toasts = [], image = '/9j/4ABr'
  let page
  let order = { _id: 'order_1', status: buyer ? 'DELIVERED' : 'DELIVERING', hasDeliveryPhoto: buyer && photo,
    canAttachDeliveryPhoto: !buyer && !pickup, deliveryMethod: pickup ? '到店自取' : '送到寝室门口', items: [] }
  const wx = {
    showActionSheet: value => { local.push(['sheet', value.itemList]); value.success({ tapIndex: mode }) },
    showModal: value => value.success({ confirm }), showLoading() {}, hideLoading() {},
    showToast: ({ title }) => toasts.push(title),
    chooseMedia: ({ sourceType, mediaType, count, success, fail }) => {
      local.push(['camera', { sourceType, mediaType, count }])
      if (cancel) fail({ errMsg: cancel })
      else success({ tempFiles: [{ tempFilePath: '/camera.jpg' }] })
    },
    getImageInfo: ({ success }) => success({ width: 2560, height: 1920 }),
    compressImage: ({ compressedWidth, compressedHeight, success }) => {
      local.push(['compress', [compressedWidth, compressedHeight]])
      success({ tempFilePath: '/compressed.jpg' })
    },
    env: { USER_DATA_PATH: '/private' },
    getFileSystemManager: () => ({
      readFile: ({ success }) => success({ data: image }),
      writeFile: ({ filePath, data, success }) => { local.push(['write', filePath, data]); success({}) },
      unlink: ({ filePath }) => local.push(['unlink', filePath])
    }),
    previewImage: ({ urls, showmenu }) => local.push(['preview', urls[0], showmenu])
  }
  const api = { request: async (action, payload) => {
    calls.push([action, JSON.parse(JSON.stringify(payload))])
    if (action === 'getOrder') return order
    if (action === 'updateOrderStatus') {
      if (failUpdate) throw new Error('上传失败')
      order = { ...order, status: payload.status, hasDeliveryPhoto: !!payload.deliveryPhotoBase64 }
      return order
    }
    if (action === 'getOrderDeliveryPhoto') return { imageBase64: image }
    throw new Error(action)
  } }
  function runFile(file, env, mocks = {}) {
    const real = createRequire(file)
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { wx, require: id => mocks[id] || real(id), ...env })
  }
  const module = { exports: {} }
  runFile(require.resolve('../miniprogram/utils/delivery-photo'), { module })
  runFile(require.resolve('../miniprogram/pages/order/index'), {
    Page: value => { page = value }, setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {}
  }, { '../../utils/api': api, '../../utils/backend': { provider: () => 'cloudrun', recordLinkError: () => '' }, '../../utils/delivery-photo': module.exports })
  page.setData = patch => Object.assign(page.data, patch)
  page.onLoad({ id: 'order_1', mode: buyer ? 'buyer' : 'merchant' })
  return { page, calls, local, toasts, image }
}

const deliver = { currentTarget: { dataset: { status: 'DELIVERED' } } }

test('商家可拍一张后明确确认，尺寸限制后随送达状态一次提交', async () => {
  const h = mount()
  await h.page.onShow(); await h.page.updateStatus(deliver)
  assert.equal(h.page.data.order.status, 'DELIVERED')
  assert.deepEqual(h.calls.at(-1), ['updateOrderStatus', { orderId: 'order_1', status: 'DELIVERED', deliveryPhotoBase64: h.image }])
  assert.equal(h.page.data.order.hasDeliveryPhoto, true)
  assert.match(JSON.stringify(h.local), /"sourceType":\["camera"\]/)
  assert.deepEqual(h.local.find(row => row[0] === 'compress'), ['compress', [960, 720]])
})

test('取消拍照、拒绝相机、取消最终确认均不更新送达；可跳过照片，到店自取不拍照', async () => {
  for (const opts of [{ cancel: 'chooseMedia:fail cancel' }, { cancel: 'chooseMedia:fail auth deny' }, { confirm: false }]) {
    const h = mount(opts)
    await h.page.onShow(); await h.page.updateStatus(deliver)
    assert.equal(h.page.data.order.status, 'DELIVERING')
    assert.equal(h.calls.length, 1)
    if (opts.cancel?.endsWith('cancel')) assert.deepEqual(h.toasts, [])
  }
  for (const opts of [{ mode: 1 }, { pickup: true }]) {
    const h = mount(opts)
    await h.page.onShow(); await h.page.updateStatus(deliver)
    assert.deepEqual(h.calls.at(-1), ['updateOrderStatus', { orderId: 'order_1', status: 'DELIVERED' }])
    assert.equal(h.local.some(row => row[0] === 'camera'), false)
  }
})

test('照片写入请求失败后刷新真实状态，不自动发无照片的送达', async () => {
  const h = mount({ failUpdate: true })
  await h.page.onShow(); await h.page.updateStatus(deliver)
  assert.equal(h.page.data.order.status, 'DELIVERING')
  assert.equal(h.calls.filter(([action]) => action === 'updateOrderStatus').length, 1)
  assert.match(h.toasts[0], /上传失败/)
})

test('买家点查看才发私有图片请求，预览没有外链并在退出后清理临时文件', async () => {
  const h = mount({ buyer: true })
  await h.page.onShow()
  assert.deepEqual(h.calls.map(([action]) => action), ['getOrder'])
  await h.page.viewDeliveryPhoto()
  const preview = h.local.find(row => row[0] === 'preview')
  assert.match(preview[1], /^\/private\/snacks_private_delivery_/)
  assert.equal(preview[2], false)
  h.page.onUnload()
  assert.deepEqual(h.local.at(-1), ['unlink', preview[1]])
})
