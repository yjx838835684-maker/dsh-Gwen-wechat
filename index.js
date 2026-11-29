/**
 * dsh-wechat 入口：完整 IM 宿主（./lib/index.js，派生自 @xmanrui/dsh-im 5.10.0）
 * + 本包增强（./extras.js：渠道登记 / wechat_send / wechat_usage / 微信用量页脚）。
 *
 * 之所以做成一层包装，是因为宿主必须在同一个插件实例里装配两部分能力：
 * 一个 patch 行 → 一次 apply → 宿主和增强都到位，避免子路径行解析失败。
 */
import * as hostModule from './lib/index.js'
import * as extrasModule from './extras.js'

const hostApply = hostModule.apply
const extrasApply = extrasModule.apply

const hostInject = Array.isArray(hostModule.inject) ? hostModule.inject : []
const extrasInject = Array.isArray(extrasModule.inject) ? extrasModule.inject : []

export const name = hostModule.name ?? 'dsh-wechat'
export const inject = Array.from(new Set([...hostInject, ...extrasInject]))

/** 宿主包的工厂导出原样透传（部分宿主版本走工厂而不是 apply）。 */
export const createImHostPlugin = hostModule.createImHostPlugin

export function apply(ctx) {
  const result = typeof hostApply === 'function' ? hostApply(ctx) : undefined
  if (typeof extrasApply === 'function') extrasApply(ctx)
  return result
}

export default { name, inject, apply, createImHostPlugin }
