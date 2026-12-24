import { Form, Input } from 'antd'
import type { FormInstance } from 'antd'
import type { RegmgrConfig } from '../api'

/**
 * 寄存器管理系统的连接设置：服务器地址、用户名、密码三个字段（2026-12-22 从"从寄存器管理系统导入参数"的对话框里拿出来，
 * 设备寄存器页补选型号、分类管理页导入分类时也要填同一份设置）。
 * 标签 88 宽、控件 36 高，一行一个（和"按时间段清理"那个框一样的排法）；表单只在连接设置这一种样子里挂着，
 * 每次进来重新按保存过的设置填一遍，密码框是空的（密码不出后台，界面拿不到完整的）。
 */

export interface RegmgrSettingsForm {
  server_url: string
  username: string
  password: string
}

/** 第一次填连接设置时，服务器地址先替他填好 */
export const DEFAULT_SERVER_URL = 'http://192.168.0.188:8080'

export function RegmgrSettingsFields({
  form,
  config,
  onFinish,
}: {
  form: FormInstance<RegmgrSettingsForm>
  /** 保存过的设置；密码留空就是不改 */
  config: RegmgrConfig | null
  onFinish: (values: RegmgrSettingsForm) => void
}) {
  return (
    <>
      <p>先填寄存器管理系统的连接设置。密码只存在这台电脑上，保存后不显示明文。</p>
      <Form
        form={form}
        requiredMark={false}
        initialValues={{ server_url: config?.server_url || DEFAULT_SERVER_URL, username: config?.username ?? '', password: '' }}
        onFinish={onFinish}
      >
        <div className="flex flex-col gap-2">
          <div className="flex items-start gap-2">
            <span className="w-[88px] shrink-0 leading-9">服务器地址</span>
            <Form.Item
              name="server_url"
              className="min-w-0 flex-1 mb-0!"
              rules={[
                { required: true, whitespace: true, message: '请填写服务器地址' },
                { pattern: /^https?:\/\//i, message: '必须以 http:// 或 https:// 开头' },
              ]}
            >
              <Input aria-label="服务器地址" placeholder={DEFAULT_SERVER_URL} />
            </Form.Item>
          </div>
          <div className="flex items-start gap-2">
            <span className="w-[88px] shrink-0 leading-9">用户名</span>
            <Form.Item
              name="username"
              className="min-w-0 flex-1 mb-0!"
              rules={[{ required: true, whitespace: true, message: '请填写用户名' }]}
            >
              <Input aria-label="用户名" autoComplete="off" />
            </Form.Item>
          </div>
          <div className="flex items-start gap-2">
            <span className="w-[88px] shrink-0 leading-9">密码</span>
            <Form.Item
              name="password"
              className="min-w-0 flex-1 mb-0!"
              // 保存过密码的可以留空（就是不改）；从来没存过的必须填
              rules={[
                {
                  validator: (_, value: string) =>
                    value || config?.has_password ? Promise.resolve() : Promise.reject(new Error('请填写密码')),
                },
              ]}
            >
              <Input.Password
                aria-label="密码"
                autoComplete="new-password"
                placeholder={config?.has_password ? `已保存（${config.password_masked}），留空就是不改` : ''}
              />
            </Form.Item>
          </div>
        </div>
      </Form>
    </>
  )
}
