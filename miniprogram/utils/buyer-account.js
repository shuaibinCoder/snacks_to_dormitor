const api = require('./api')
const backend = require('./backend')
const { legacyNickname, clearLegacyNickname } = require('./legacy-buyer')

async function request(action, payload) {
  if (backend.provider() !== 'cloudrun') throw new Error('此功能仅在云托管版本可用')
  return api.request(action, payload)
}

async function getBuyerProfile(claimWelcome = false) {
  const legacyProfile = legacyNickname()
  const result = await request('getBuyerProfile', legacyProfile ? { claimWelcome, legacyProfile } : { claimWelcome })
  if (legacyProfile && result?.nickname) clearLegacyNickname()
  return result
}

function suggestBuyerNickname(exclude) { return request('suggestBuyerNickname', { exclude }) }
function saveBuyerNickname(nickname) { return request('saveBuyerNickname', { nickname }) }
function listBuyerAddresses() { return request('listBuyerAddresses') }
function saveBuyerAddress(address, addressId = '') { return request('saveBuyerAddress', { addressId, address }) }
function setDefaultBuyerAddress(addressId) { return request('setDefaultBuyerAddress', { addressId }) }
function deleteBuyerAddress(addressId) { return request('deleteBuyerAddress', { addressId }) }

module.exports = { getBuyerProfile, suggestBuyerNickname, saveBuyerNickname, listBuyerAddresses, saveBuyerAddress,
  setDefaultBuyerAddress, deleteBuyerAddress }
