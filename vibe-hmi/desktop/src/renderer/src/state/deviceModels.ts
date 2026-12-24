import { useEffect } from 'react'
import { api } from '../api'
import { createStore, useStore } from '../lib/store'
import { errorText } from '../lib/hmi'

/**
 * 设备的型号（2026-12-22 加的）：寄存器管理系统里的产品，设备寄存器页按它带出寄存器清单。
 * 设备管理的新增 / 编辑表单、设备寄存器页补选型号时列的是同一份清单：
 * 先问寄存器管理系统（要联网，没配置、连不上时拿不到），拿不到就退回本机存过寄存器清单的那几个型号。
 */

export interface DeviceModel {
  /** 产品在那边的 id，按文字记（设备上存的 model_id 就是它） */
  id: string
  name: string
  /** 型号（那边产品的"型号"一栏） */
  model: string
  /** 启用的寄存器条数 */
  total: number
  /** 那边已经停用的（只有问那边时才知道；本机存的那份都是 true） */
  active: boolean
}

export interface DeviceModelsState {
  items: DeviceModel[]
  /** 清单是问谁拿的：remote 寄存器管理系统；local 连不上那边，只有本机存过的型号；none 还没读到、两边都没有 */
  source: 'remote' | 'local' | 'none'
  /** 连不上那边的原因（source 是 local / none 时给人看的一句） */
  note: string
  loading: boolean
  /** 读过一遍了（页面挂上来时只自动读一次；之后要最新的，再调 loadDeviceModels） */
  loaded: boolean
}

export const deviceModels = createStore<DeviceModelsState>({
  items: [],
  source: 'none',
  note: '',
  loading: false,
  loaded: false,
})

let pending: Promise<DeviceModelsState> | null = null

/**
 * 读一遍型号清单。同时在读的共用一次；读完了要再读得再调一次。
 * 不抛错：拿不到时 source 写明是哪一种、note 里是原因。
 */
export function loadDeviceModels(): Promise<DeviceModelsState> {
  if (pending) return pending
  deviceModels.set({ ...deviceModels.get(), loading: true })
  pending = (async (): Promise<DeviceModelsState> => {
    let next: DeviceModelsState
    try {
      const products = await api.regmgr.products()
      next = {
        items: products.map((product) => ({
          id: String(product.id),
          name: product.name,
          model: product.model,
          total: product.total,
          active: product.active,
        })),
        source: 'remote',
        note: '',
        loading: false,
        loaded: true,
      }
    } catch (error) {
      const local = await api.devregs.products().catch(() => [])
      next = {
        items: local.map((product) => ({
          id: String(product.id),
          name: product.name,
          model: product.model,
          total: product.total,
          active: true,
        })),
        source: local.length ? 'local' : 'none',
        note: errorText(error),
        loading: false,
        loaded: true,
      }
    }
    deviceModels.set(next)
    pending = null
    return next
  })()
  return pending
}

/** 下拉框里的选项文字：名字（型号）· 几条。型号一栏是空的、或者和名字一样就不重复写 */
export function modelLabel(item: DeviceModel): string {
  const model = item.model && item.model !== item.name ? `（${item.model}）` : ''
  return `${item.name}${model} · ${item.total} 条`
}

/** 这一页要用型号清单：还没读过就自动读一次（只读一次；要最新的自己调 loadDeviceModels） */
export function useDeviceModels(): DeviceModelsState {
  const state = useStore(deviceModels)
  const { loaded, loading } = state
  useEffect(() => {
    if (!loaded && !loading) void loadDeviceModels()
  }, [loaded, loading])
  return state
}
