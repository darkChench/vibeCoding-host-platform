import { useEffect, useRef, useState } from 'react'
import { Button, Form } from 'antd'
import { api } from '../api'
import type { RegmgrConfig } from '../api'
import { Dialog, showDialog } from '../components/Dialog'
import { Plug, Save } from '../components/icons'
import { useFeedback } from '../lib/feedback'
import { errorText } from '../lib/hmi'
import { RegmgrSettingsFields, type RegmgrSettingsForm } from './RegmgrSettingsFields'

/**
 * 寄存器管理系统的连接设置单独成一个框（2026-12-22 加的）：设备寄存器页补选型号、分类管理页导入分类都要连那边，
 * 没配置过时从这里填，配置过的能"修改"。和参数配置页"从寄存器管理系统导入"用的是同一份设置。
 * 只在打开的时候才挂上，关掉就卸载。
 */
export function RegmgrConfigDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void
  /** 保存成功了；带着后台给的设置（密码是打码的） */
  onSaved: (config: RegmgrConfig) => Promise<void> | void
}) {
  const { message } = useFeedback()
  const toast = useRef(message)
  toast.current = message
  const [form] = Form.useForm<RegmgrSettingsForm>()
  const [config, setConfig] = useState<RegmgrConfig | null>(null)
  const [busy, setBusy] = useState<'test' | 'save' | ''>('')
  // 经 ref 取最新的 onClose：副作用的依赖里不放它
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    let current = true
    api.regmgr.configGet().then(
      (loaded) => {
        if (current) setConfig(loaded)
      },
      (failure) => {
        toast.current.error(`读取连接设置失败：${errorText(failure)}`)
        onCloseRef.current()
      },
    )
    return () => {
      current = false
    }
  }, [])

  /** 用表单里填的（密码留空就是保存过的）登录一次看通不通；结果另弹一个框说（和模型配置的"测试连接"一样） */
  async function testSettings(): Promise<void> {
    let values: RegmgrSettingsForm
    try {
      values = await form.validateFields()
    } catch {
      return // 表单里已经把原因标在字段下面了
    }
    setBusy('test')
    try {
      const result = await api.regmgr.test({
        server_url: values.server_url.trim(),
        username: values.username.trim(),
        password: values.password,
      })
      showDialog((hide) => (
        <Dialog
          open
          onClose={hide}
          width={520}
          tone={result.ok ? 'success' : 'danger'}
          title={result.ok ? '连接成功' : '连接失败'}
          testId="regmgr-config-test-dialog"
          footer={
            <Button type="primary" onClick={hide}>
              知道了
            </Button>
          }
        >
          {result.ok ? (
            <div>
              登录成功：{result.user?.realName || result.user?.username || values.username.trim()}
              {`（${values.server_url.trim()}）`}
            </div>
          ) : (
            <>
              <div>请检查服务器地址、用户名和密码。</div>
              <pre className="gw-log">{result.error}</pre>
            </>
          )}
        </Dialog>
      ))
    } catch (failure) {
      toast.current.error(`测试失败：${errorText(failure)}`)
    } finally {
      setBusy('')
    }
  }

  async function save(values: RegmgrSettingsForm): Promise<void> {
    setBusy('save')
    try {
      const saved = await api.regmgr.configSave({
        server_url: values.server_url.trim(),
        username: values.username.trim(),
        password: values.password,
      })
      setConfig(saved)
      toast.current.success('连接设置已保存')
      onCloseRef.current()
      await onSaved(saved)
    } catch (failure) {
      toast.current.error(`保存失败：${errorText(failure)}`)
    } finally {
      setBusy('')
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      width={560}
      title="寄存器管理系统的连接设置"
      testId="regmgr-config-dialog"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button icon={<Plug />} loading={busy === 'test'} onClick={() => void testSettings()}>
            测试连接
          </Button>
          <Button type="primary" icon={<Save />} loading={busy === 'save'} onClick={() => form.submit()}>
            保存
          </Button>
        </>
      }
    >
      <RegmgrSettingsFields form={form} config={config} onFinish={(values) => void save(values)} />
    </Dialog>
  )
}
