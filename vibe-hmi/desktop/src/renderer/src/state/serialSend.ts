/**
 * 串口页发送栏里填着的内容：内容、发送格式、行结束符、自动发送的间隔（毫秒）。
 * 放在模块里而不是页面里：切到别的页面再回来还在（旧界面的几个页面叠在一块，发送栏的内容也不会丢）。
 * 自动发送开着时发送栏显示的是后台正在发的那一帧（见 state/serialAuto.ts），这里的不变，关掉之后接着用。
 */
import { createStore } from '../lib/store'
import type { SendFormat } from '../../../shared/protocol'

export interface SendDraft {
  text: string
  format: SendFormat
  /** 行结束符：state/serialLog.ts 里 LINE_ENDINGS 的一个名字 */
  ending: string
  /** 没开着自动发送时，间隔输入框里的数。最小 100（和后台一致） */
  interval: number
}

export const sendDraft = createStore<SendDraft>({ text: '', format: 'HEX', ending: '无', interval: 1000 })
