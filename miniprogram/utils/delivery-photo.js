const MAX_BYTES = 160 * 1024
const MAX_BASE64 = Math.ceil(MAX_BYTES / 3) * 4
const PREFIX = 'snacks_private_delivery_'

function call(target, method, input) {
  return new Promise((resolve, reject) => target[method]({ ...input, success: resolve, fail: reject }))
}

function canceled(error) { return /cancel/i.test(String(error?.errMsg || '')) }

async function captureDeliveryPhoto() {
  if (typeof wx.chooseMedia !== 'function' || typeof wx.compressImage !== 'function') throw new Error('当前微信不支持拍照，可选择不拍照送达')
  const selected = await call(wx, 'chooseMedia', { count: 1, mediaType: ['image'], sourceType: ['camera'], camera: 'back', sizeType: ['compressed'] })
  const source = selected.tempFiles?.[0]?.tempFilePath
  if (!source) throw new Error('没有拍到照片，请重试')
  const { width, height } = await call(wx, 'getImageInfo', { src: source })
  if (!width || !height) throw new Error('照片无法读取，请重拍')
  const fs = wx.getFileSystemManager()
  for (const [edge, quality] of [[960, 75], [760, 65], [560, 55]]) {
    const ratio = Math.min(1, edge / Math.max(width, height))
    const compressed = await call(wx, 'compressImage', {
      src: source, quality, compressedWidth: Math.max(1, Math.round(width * ratio)), compressedHeight: Math.max(1, Math.round(height * ratio))
    })
    const { data } = await call(fs, 'readFile', { filePath: compressed.tempFilePath, encoding: 'base64' })
    if (typeof data === 'string' && data.startsWith('/9j/') && data.length <= MAX_BASE64) {
      // 受控格式；服务端再次验证字节和分辨率并移除元数据。
      return data
    }
  }
  throw new Error('照片无法压缩成可上传的格式，请重拍或选择不拍照')
}

async function writeDeliveryPreview(imageBase64) {
  if (typeof imageBase64 !== 'string' || !imageBase64.startsWith('/9j/') || imageBase64.length > MAX_BASE64) throw new Error('送达照片格式不正确')
  const filePath = `${wx.env.USER_DATA_PATH}/${PREFIX}${Date.now()}_${Math.random().toString(36).slice(2)}.jpg`
  await call(wx.getFileSystemManager(), 'writeFile', { filePath, data: imageBase64, encoding: 'base64' })
  return filePath
}

function removeDeliveryPreview(filePath) {
  if (!filePath || typeof wx.getFileSystemManager !== 'function') return
  wx.getFileSystemManager().unlink({ filePath, fail() {} })
}

function clearDeliveryPreviews() {
  const root = wx.env?.USER_DATA_PATH
  if (!root || typeof wx.getFileSystemManager !== 'function') return
  wx.getFileSystemManager().readdir({ dirPath: root, success: ({ files }) => {
    for (const file of files) if (/^snacks_private_delivery_\d+_[a-z0-9]+\.jpg$/.test(file)) removeDeliveryPreview(`${root}/${file}`)
  }, fail() {} })
}

module.exports = { captureDeliveryPhoto, canceled, writeDeliveryPreview, removeDeliveryPreview, clearDeliveryPreviews }
