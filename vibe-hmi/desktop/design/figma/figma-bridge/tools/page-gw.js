'use strict';
// 页面规格 07:国网配置(从 pages-b.js 里拿出来单独放,改布局方便)。
const L = require('./lib');
const { C, T, Icon, Row, Col, Tag, Button, Select, Input, Field, Card, MetricGrid, Page } = L;

const spec = (key, section, frames) => ({ page: '页面', section, key, cols: 1, frames });
const fields = (items) => Row(items.map((it) => Col([it], { w: 'fill' })), { name: '一行字段', w: 'fill', gap: 24 });
const text = (label, value, o = {}) => Field(label, L.Input(value || o.ph || '', Object.assign({ w: 'fill', placeholder: !value }, o)), { labelW: o.labelW || 84 });
const choice = (label, value, o = {}) => Field(label, Select(value, Object.assign({ w: 'fill' }, o)), { labelW: o.labelW || 84 });
const full = (item) => Row([Col([item], { w: 'fill' })], { name: '一行字段', w: 'fill' });

/* ---- 波特率(2026-12-22 上午用户提的:"波特率新增 4(波特率 115200)作为用户扩展") ----
 * 标准的是 0～3(2400 / 4800 / 9600 / 19200,和界面、后台里一样);设备手册里还有别的代码时,用户在下拉里自己加一项(示例:4 → 115200),
 * 记在本机。每一项写"编码（波特率X）"——写进设备的是编码,光写 9600 看不出是哪个;自定义的带"自定义"标签、能删;
 * 最下面一行"添加自定义波特率…"。下拉框比原来宽(144 → 164):同一行的"通信地址"让出一点。
 * 下拉列表和整个字段一样宽(标签 + 下拉框,248),挂在下拉框下面 4 */
const BAUD_STD = [[0, '2400'], [1, '4800'], [2, '9600'], [3, '19200']];
const BAUD_CUSTOM = [[4, '115200']];
const baudLabel = (code, rate) => code + '（波特率' + rate + '）';
// 表计通信标识的第一行:通信地址(窄一点)+ 波特率(下拉框里要放得下"4（波特率115200）")。o.open:下拉框是打开的样子
const commRow = (o = {}) => Row([
  Col([text('通信地址', '1', { labelW: 72 })], { w: 208 }),
  Col([choice('波特率', baudLabel(2, '9600'), Object.assign({ labelW: 72 }, o))], { w: 'fill' }),
], { name: '一行字段', w: 'fill', gap: 24 });
// 下拉列表(组件库的下拉列表:每项 36 高,选中的铺主色浅底、字加粗)。靠右的"删除"用两端对齐(撑开的空格子预演量成 0 宽)
const baudDrop = (x, y) => Col([
  ...BAUD_STD.map(([code, rate]) => Row([T(baudLabel(code, rate), { bold: code === 2 })], {
    name: '项/' + code, w: 'fill', h: 36, padding: [0, 12], crossAlign: 'center', radius: 'radius/sm', fill: code === 2 ? C.soft : null,
  })),
  // 自定义的:标签说明它不是标准的;"删除"只删这一项(设备正在用的不能删)
  ...BAUD_CUSTOM.map(([code, rate]) => Row([
    Row([T(baudLabel(code, rate)), Tag('自定义')], { name: '名字', gap: 8, crossAlign: 'center' }),
    T('删除', { style: 'caption', color: C.danger }),
  ], { name: '项/' + code, w: 'fill', h: 36, padding: [0, 12], align: 'spaceBetween', crossAlign: 'center', radius: 'radius/sm' })),
  Row([], { name: '分隔线', w: 'fill', h: 1, fill: C.border }),
  Row([Icon('plus', 14, C.primary), T('添加自定义波特率…', { color: C.primary })], { name: '添加自定义', w: 'fill', h: 36, padding: [0, 12], gap: 8, crossAlign: 'center', radius: 'radius/sm' }),
], { name: '波特率下拉', x, y, w: 248, h: 'hug', padding: 4, fill: C.surface, stroke: C.border, radius: 'radius/md' });
const baudDialog = () => L.Dialog({
  title: '添加自定义波特率', w: 520, name: '对话框/添加自定义波特率',
  body: [
    // 两段说明各拆成两行、断点自己定(让它自己折的话第二行以逗号开头)
    T('设备的波特率代码和标准的 0～3 不一样时，在这里加一项。'),
    T('记在这台电脑上，下拉里带着"自定义"的标签。'),
    Field('编码', Input('4', { w: 'fill', mono: true, name: '编码', focus: true }), { labelW: 72 }),
    Field('波特率', Input('115200', { w: 'fill', mono: true, name: '波特率', suffix: T('bps', { style: 'caption', color: C.sub }) }), { labelW: 72 }),
    T('写进设备的是编码；写入成功后，上位机的串口跟着切到这个波特率。', { style: 'caption', color: C.sub }),
    T('编码 0～255，不能和已有的重复。', { style: 'caption', color: C.sub }),
  ],
  buttons: [Button('取消', { kind: 'secondary' }), Button('添加', { kind: 'primary', icon: 'plus' })],
});

function gwConfig() {
  // 能写的两张卡(表计通信标识、阈值设置):卡头右边是更新时间、"读取"(次要)、"写入"(主操作)
  const gwExtra = (updated) => [
    T('更新：' + updated, { style: 'caption', color: C.sub }),
    Button('读取', { kind: 'secondary', size: 'sm', icon: 'download' }),
    Button('写入', { kind: 'primary', size: 'sm', icon: 'arrowUp' }),
  ];
  // 设备基本信息标识是只读卡(2026-12-21 中午用户弄清楚了:设备侧这块不可写,删掉"写入"):卡头右边只有更新时间和读取
  const readExtra = (updated) => [
    T('更新：' + updated, { style: 'caption', color: C.sub }),
    Button('读取', { kind: 'secondary', size: 'sm', icon: 'download' }),
  ];
  const liveTag = Tag('采集中 · 14:32:05', 'primary');
  // 两张实时卡片卡头下面的一行(2026-12-20 加的采集频率;2026-12-21 上午按用户的意思把"读取"从卡头挪下来,和采集频率同一行):
  // 左边"采集频率 [1] [s]"——数字 + 单位下拉(ms / s / min / h),默认 1 s;右边"读取""停止采集"。卡头只剩标签
  const liveBar = () => [
    T('采集频率', { style: 'caption', color: C.sub, name: '标签/采集频率' }),
    Input('1', { w: 72, h: 32, name: '采集频率' }),
    Select('s', { w: 88, h: 32, name: '频率单位' }),
    Row([], { name: '撑开', grow: 1, h: 1 }),
    Button('读取', { kind: 'secondary', size: 'sm', icon: 'download' }),
    Button('停止采集', { kind: 'dangerGhost', size: 'sm', icon: 'pause' }),
  ];
  const sensor = (name, ok) => Row([L.Icon(ok ? 'circleCheck' : 'circleX', 16, ok ? C.success : C.danger), T(name, { grow: 1 }), Tag(ok ? '正常' : '异常', ok ? 'success' : 'danger')], { name: '传感器/' + name, w: 'fill', h: 40, padding: [0, 12], gap: 8, crossAlign: 'center', fill: C.alt, radius: 'radius/sm' });
  const NAMES = ['泄漏', '液化', '闭锁2接线', '闭锁1接线', '报警接线', '闭锁2动作', '闭锁1动作', '报警动作', '超压报警'];
  const BAD = ['报警接线', '报警动作'];
  const cells = NAMES.map((n) => sensor(n, !BAD.includes(n)));
  // 2026-12-21 上午用户说不要"9 个节点里 2 个异常"那一行:九个节点一行两个,没有了汇总
  const sensorGrid = () => Col([0, 2, 4, 6, 8].map((i) => Row(cells.slice(i, i + 2), { name: '传感器一行', w: 'fill', gap: 8 })), { name: '传感器状态', w: 'fill', gap: 8 });
  const base = {
    active: 'gwConfig', connected: true, tags: L.TAGS, title: '国网配置', subtitle: '变送器1 · 国网协议的参数、信息和实时数据',
    actions: [T('设备', { color: C.sub }), Select('变送器1 (slave 1)', { w: 200, name: '国网配置的设备' })],
  };
  // o.baudOpen:波特率的下拉框是打开的样子(那一帧的 overlay 上画着列表)
  const body = (o = {}) => Row([
    Col([
      Card({
        title: '表计通信标识', w: 520, tag: Tag('读取成功', 'success'), extra: gwExtra('14:30:12'),
        children: [
          commRow(o.baudOpen ? { open: true } : {}),
          fields([choice('奇偶校验位', '无校验', { labelW: 72 }), text('日期时间', '2026-12-02 14:30', { labelW: 72 })]),
        ],
      }),
      // 整卡只读(2026-12-21 中午用户弄清楚了:设备侧基本信息不可写,真设备上写"设备型号"被拒绝——Modbus 异常 04):七个字段都是只读的浅底框
      Card({
        title: '设备基本信息标识', w: 520, tag: Tag('读取成功', 'success'), extra: readExtra('14:30:15'),
        children: [
          fields([text('设备型号', 'R1.5G 1.1.52601', { readonly: true }), text('厂商代码', 'C1C4', { readonly: true })]),
          fields([text('版本标签', 'a', { readonly: true }), text('版本号', '01', { readonly: true })]),
          fields([text('产品序列号', '600001', { readonly: true }), text('传感器类型', '', { ph: '读取后显示', readonly: true })]),
          full(text('表计 ID（H）', 'C1C4 0A01 0600001', { readonly: true, mono: true, labelW: 96 })),
          full(text('表计 ID（D）', '00000-a-01-0600001', { readonly: true, mono: true, labelW: 96 })),
        ],
      }),
      Card({
        title: '阈值设置', w: 520, tag: Tag('读取成功', 'success'), extra: gwExtra('14:30:18'),
        children: [
          fields([text('报警节点阈值', '0.3500', { labelW: 96 }), text('闭锁1阈值', '0.3000', { labelW: 96 })]),
          fields([text('闭锁2阈值', 'NaN', { labelW: 96 }), text('超压节点阈值', '0.5000', { labelW: 96 })]),
        ],
      }),
    ], { name: '左栏', w: 520, gap: 16 }),
    Col([
      Card({ title: '传感器状态', tag: liveTag, toolbar: liveBar(), children: [sensorGrid()] }),
      Card({
        title: '实时数据', tag: liveTag, toolbar: liveBar(),
        children: [MetricGrid([
          L.Metric({ label: '密度值', value: '0.4000', unit: 'MPa', state: 'ok', at: '14:32:05' }),
          L.Metric({ label: '温度值', value: '23.60', unit: '℃', state: 'ok', at: '14:32:05' }),
          L.Metric({ label: '相对压力', value: '0.4070', unit: 'MPa', state: 'ok', at: '14:32:05' }),
          L.Metric({ label: '微水', value: '486.20', unit: 'ppm', state: 'ok', at: '14:32:05' }),
        ], 2)],
      }),
    ], { name: '右栏', w: 'fill', gap: 16 }),
  ], { name: '两栏', w: 'fill', gap: 16, crossAlign: 'start' });
  const normal = Page(Object.assign({}, base, { name: '07_国网配置', note: '左边三张是设备的表(通信标识、基本信息、阈值):表计通信标识、阈值设置两张的卡头右边是更新时间、"读取"(次要)、"写入"(主操作);设备基本信息标识是只读的(2026-12-21 中午用户弄清楚了:设备侧这块不可写——真设备上写"设备型号"被拒绝,设备回 Modbus 异常 04),卡头只有"读取",七个字段都是只读的浅底框。右边两张是设备报上来的实时数据(九个传感器节点一行两个、四个读数):卡头下面一行——左边"采集频率 [1] [s]",右边"读取""停止采集"(2026-12-21 上午用户提的:采集频率挪到"读取"前同一行,卡头不再放"读取";传感器卡没有汇总行了)。读、写成功都不弹框,写入不确认(2026-12-21 上午用户定的,原来的"读取成功"结果框和写入确认框连同那一帧一起删了);失败才提示,读取失败和写入失败的说法分开。卡头的标签是最后一次读 / 写的结果(未读取 / 已修改 / 读取成功 / 读取失败 / 写入成功 / 写入失败,只画了"读取成功"——另外五种每个画一帧太占地方)。阈值读到全 FF(未启用)的显示 NaN。波特率(2026-12-22 上午用户提的"新增 4(波特率 115200)作为用户扩展"):下拉里每一项写"编码（波特率X）"——标准的 0～3,加上用户自己加的(示例 4 → 115200,带"自定义"标签、能删),最下面一行"添加自定义波特率…"(见后两帧)。下拉框比原来宽,同一行的"通信地址"让出一点。', body: [body()] }));
  // 下拉列表挂在波特率下拉框的下面:字段从 516 起(卡片里宽的左缘 284 + 通信地址 208 + 间隔 24),列表和字段一样宽;下拉框底边 225,离它 4
  const dropOpen = Page(Object.assign({}, base, {
    name: '07_国网配置.波特率',
    note: '点了表计通信标识里的波特率(2026-12-22 上午用户提的"新增 4(波特率 115200)作为用户扩展"):标准的四项(0～3,当前是 2,铺主色浅底)+ 用户自己加的"4（波特率115200）"(带"自定义"标签;右边的"删除"只删这一项,设备正在用的不能删)+ 最下面一行"添加自定义波特率…"(见下一帧)。每一项都写编码:写进设备的是编码,光写 9600 看不出是哪个。',
    body: [body({ baudOpen: true })], overlay: [baudDrop(516, 229)],
  }));
  const addDialog = Page(Object.assign({}, base, {
    name: '07_国网配置.波特率.添加',
    note: '"添加自定义波特率"的框:编码(0～255,不能和已有的重复)、波特率(串口支持的整数)。写进设备的是编码;写入成功后,上位机的串口跟着切到这个波特率(和标准的一样)。加完记在这台电脑上,下拉里立刻有。编码重复、或者两个不是整数时不让添加,在框里写明。',
    body: [body()], overlay: baudDialog(),
  }));
  return spec('P07_gw', '07 国网配置', [normal, dropOpen, addDialog]);
}

module.exports = { gwConfig };
