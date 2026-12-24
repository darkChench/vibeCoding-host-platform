'use strict';
// 页面规格 13、14:设备寄存器、分类管理(2026-12-21 用户新提的)。他的原话:"单独新增一个菜单页面,其中可以选择某个设备,然后自动关联该设备
// 所有寄存器,读写分离,每个功能读写区域按照寄存器管理系统中的一级、二级类型划分;还需要在上位机中新增分类菜单页面,可直接新建分类(逻辑和
// 页面布局参照寄存器管理系统相同),也可以从寄存器管理系统导入"。出设计稿那一步界面没动;2026-12-22 中午他说"可以",界面做完了。
// 两页在侧栏的「设备」组的最后(2026-12-22 中午他点头之后挪进了 lib.js 的 MENU,别的画板也都有这三项了;页码 13、14 是暂定的,避开已有的 08、09,
// 定稿时统一顺延)。侧栏 15 项 800 高放不下,收紧一档(菜单项 34、分组名上面留白 6)做成了 Sidebar 的默认。
// 2026-12-21 傍晚 Figma 里的桥接插件没连着,还没推进;没有 Figma 时用 .debug/figma/render-mock.js 在本机看近似的图(不入库)。
const L = require('./lib');
const { C, T, Icon, Row, Col, Tag, Button, Select, Input, Segmented, Checkbox, Card, Table, Empty, Page, Dialog } = L;

const spec = (key, section, frames) => ({ page: '页面', section, key, cols: 1, frames });

// 侧栏用的是 lib.js 的 MENU(15 项,这三页原来单独的那一套 2026-12-22 挪进去了)
const sub = (text, o) => T(text, Object.assign({ style: 'caption', color: C.sub }, o || {}));
const spacer = () => Row([], { name: '撑开', grow: 1, h: 1 });

/* ======== 13 设备寄存器 ======== */
// 示例数据是用户寄存器管理系统里的真值(《有线表计通用寄存器整理20261012.xlsx》和它的分类页):一级分类 3 个、二级 15 个、启用的寄存器 114 条。
// 这里只画「生产通讯接口」这一个一级分类(23 条、5 个二级分类);读到的值是编的,量级照参数配置页的示例。
// 一级分类的分段选择,数字是条数
const CAT1 = [['全部', 114], ['生产通讯接口', 23], ['调试通讯接口', 48], ['自定义功能寄存器', 43]];
// 一条寄存器:变量名、中文名、地址、类型、读写(ro 只读 / rw 读写)、单位、读到的值、写入框的占位
const R = (v, n, a, t, acc, u, val, ph) => ({ v, n, a, t, acc, u, val, ph });
const GROUPS = [
  { name: '远传数据 / 遥测通道', rows: [
    R('getP', '远传压力', '1000', 'float', 'ro', 'MPa', '0.4070'),
    R('getT', '远传温度', '1002', 'float', 'ro', '℃', '23.60'),
    R('getP20', '远传P20', '1004', 'float', 'ro', 'MPa', '0.4000'),
    R('miDu', '远传密度', '1006', 'float', 'ro', 'kg/m3', '31.9180'),
    R('getPPM20', '远传微水PPM20', '1008', 'float', 'ro', 'PPM', '486.20'),
    R('getH2S', '远传分解物H2S', '1010', 'float', 'ro', 'PPM', '0.0000'),
    R('getSO2', '远传分解物SO2', '1012', 'float', 'ro', 'PPM', '0.0000'),
    R('getCO', '远传分解物CO', '1014', 'float', 'ro', 'PPM', '0.0000'),
  ] },
  { name: '表计信息', rows: [
    R('sensorID', '传感器ID', '2000', 'uint8[6]', 'rw', '', 'C1 C4 08 20 00 01', 'HEX，6 字节'),
    R('deviceModel', '设备型号', '2003', 'char[16]', 'rw', '', 'RDM', '最多16字'),
    R('hardVer', '硬件版本', '2011', 'char[24]', 'ro', '', 'V1.0'),
    R('softVer', '软件版本', '2023', 'char[24]', 'ro', '', 'V1.2.3'),
    R('uid', 'MCU芯片UID', '2035', 'char[28]', 'ro', '', '0A1B2C3D4E5F6789'),
    R('serialNumber', 'SF6表盘号', '2049', 'char[10]', 'rw', '', '2601Y0001', '最多10字'),
  ] },
  { name: '表计参数设置', rows: [R('comAddress', '通讯地址', '3000', 'uint16', 'rw', '', '1', '整数')] },
  { name: '表计参数设置 / SF6终端专用', rows: [
    R('pressureType', '压力类型', '3001', 'uint16', 'rw', '', '3', '整数'),
    R('meterGasType', '表计其它气体百分比', '3002', 'uint16', 'rw', '', '0', '整数'),
    R('sensorType', '传感器类型', '3003', 'uint16', 'rw', '', '0', '整数'),
    R('productionMode', '生产模式', '3004', 'uint16', 'rw', '', '1', '整数'),
    R('reserve', '预留', '3005', 'uint16', 'rw', '', '0', '整数'),
    R('meterValue', '额定值', '3006', 'float', 'rw', 'MPa', '0.4000', '小数'),
  ] },
  { name: 'SF6终端远传/传感参数设置', rows: [
    R('TCompansationValue', '全温度补偿值', '4000', 'float', 'rw', '', '0.0000', '小数'),
    R('PCompansationValue', '全压力补偿值', '4002', 'float', 'rw', '', '0.0000', '小数'),
  ] },
];
// 清单的列宽(卡片里宽 952):地址 64、变量名 176、类型 84、当前值 176、写入 280,中文名占剩下的(172)
const COL = { addr: 64, var: 176, type: 84, value: 176, write: 280 };
const LIST_W = 952;
const ROW_H = 40;
const cell = (child, w, o) => Row([child], Object.assign({ name: '单元格', w, h: ROW_H, padding: [0, 12], crossAlign: 'center' }, o || {}));
const fillCell = (child, o) => Row([child], Object.assign({ name: '单元格', w: 'fill', h: ROW_H, padding: [0, 12], crossAlign: 'center' }, o || {}));
const headText = (text) => T(text, { style: 'caption', bold: true, color: C.sub });
const regHead = () => Row([
  cell(headText('地址'), COL.addr, { name: '表头/地址', h: 36 }),
  cell(headText('变量名'), COL.var, { name: '表头/变量名', h: 36 }),
  fillCell(headText('中文名'), { name: '表头/中文名', h: 36 }),
  cell(headText('类型'), COL.type, { name: '表头/类型', h: 36 }),
  cell(headText('当前值（读）'), COL.value, { name: '表头/当前值', h: 36 }),
  { type: 'rect', name: '读写分界', w: 1, h: 36, fill: C.border },
  cell(headText('写入值（写）'), COL.write, { name: '表头/写入值', h: 36 }),
], { name: '清单表头', w: 'fill', h: 36, fill: C.alt, radius: 'radius/sm' });

const writeBtn = (disabled) => Row([T('写入', { style: 'caption', bold: true })], {
  name: '按钮/写入', h: 28, padding: [0, 10], align: 'center', crossAlign: 'center', radius: 'radius/sm', fill: C.alt, ...(disabled ? { opacity: 0.45 } : {}),
});
// 一行寄存器:o.idle 还没读取(当前值是 --)/ o.disabled 串口没连上 / o.result 'ok' | 'fail' 这一条上一次写入的结果 / o.typed 写入框里填了的值 /
// o.focus 写入框聚焦 / o.reason 写入失败的原因(这一行多出一行红字)
const regRow = (r, o) => {
  const value = o.idle
    ? T('--', { mono: true, color: C.sub, name: '当前值' })
    : Row([T(o.val || r.val, { mono: true, bold: true, name: '当前值' }), r.u ? T(r.u, { style: 'caption', color: C.sub, name: '单位' }) : null], Object.assign(
      { name: '当前值', gap: 6, crossAlign: 'center' },
      // 可写的寄存器,读到的值画成一块浅底的小块:点一下就填进右边的写入框,不用照着抄
      r.acc === 'rw' ? { h: 28, padding: [0, 8], radius: 'radius/sm', fill: C.alt } : {},
    ));
  const write = r.acc !== 'rw'
    ? sub('只读', { name: '权限' })
    : Row([
      // 结果位:没写过是空的,写了之后放"写入成功 / 写入失败"的标签;位置一直留着,写入框不跳
      o.result ? Tag(o.result === 'ok' ? '写入成功' : '写入失败', o.result === 'ok' ? 'success' : 'danger') : Row([], { name: '结果位', w: 64, h: 22 }),
      Input(o.typed || r.ph, { w: 124, h: 28, placeholder: !o.typed, name: '写入值', mono: true, focus: o.focus, readonly: o.disabled }),
      writeBtn(o.disabled),
    ], { name: '写入', gap: 8, crossAlign: 'center' });
  const cells = [
    cell(T(r.a, { style: 'caption', mono: true, name: '地址' }), COL.addr),
    cell(T(r.v, { style: 'caption', mono: true, name: '变量名' }), COL.var),
    fillCell(T(r.n, { style: 'caption', name: '中文名' })),
    cell(T(r.t, { style: 'caption', mono: true, name: '类型' }), COL.type),
    cell(value, COL.value),
    { type: 'rect', name: '读写分界', w: 1, h: ROW_H, fill: C.border },
    cell(write, COL.write),
  ];
  const line = Row(cells, { name: '寄存器/' + r.v, w: 'fill', h: ROW_H });
  if (!o.reason) return Object.assign(line, { stroke: C.border, strokeSides: 'bottom' });
  // 写入失败的,这一行多出一行红字写明原因(从"当前值"那一格的文字处写起)
  const reason = Row([
    Row([], { name: '让位', w: 496, h: 22 }), Icon('alert', 14, C.danger),
    T(o.reason, { style: 'caption', color: C.danger, name: '原因' }),
  ], { name: '写入失败的原因', w: 'fill', h: 22, padding: [0, 12], gap: 6, crossAlign: 'center' });
  return Col([line, reason], { name: '寄存器/' + r.v, w: 'fill', stroke: C.border, strokeSides: 'bottom' });
};
// 一个二级分类:灰底的组头(名字、几条、这一组自己的"读取")+ 它下面的寄存器。o.rowOf(r) 给某一条自己的状态
const group = (g, o) => {
  const rw = g.rows.filter((r) => r.acc === 'rw').length;
  const count = g.rows.length + ' 条' + (rw === 0 ? ' · 全部只读' : rw === g.rows.length ? ' · 全部可写' : ' · ' + rw + ' 条可写');
  return Col([
    Row([
      Icon('chevronDown', 14, C.sub), T(g.name, { bold: true, name: '二级分类' }), sub(count), spacer(),
      Tag(o.tag || '未读取', o.tagTone || 'default'), o.at ? sub(o.at, { name: '时间' }) : null,
      Button('读取', { kind: 'secondary', size: 'sm', icon: 'download', disabled: o.disabled }),
    ], { name: '组头/' + g.name, w: 'fill', h: 36, padding: [0, 12], gap: 8, crossAlign: 'center', fill: C.bg }),
    ...g.rows.map((r) => regRow(r, Object.assign({ idle: o.idle, disabled: o.disabled }, o.rowOf && o.rowOf(r)))),
  ], { name: '分组/' + g.name, w: 'fill', gap: 0 });
};
// 清单:表头固定,下面在卡里滚动(视口不做自动布局、会裁切;里面那一列写死宽度——卡片里宽 952、高度 hug,y 是负的滚动距离)。
// groups 是数据({ name, rows }),在这里才用 group() 变成节点——数据对象直接放进 children,构建器会画成默认 100 高的空画框,预演也不报
const list = (groups, scrollTop, o) => Col([
  regHead(),
  { name: '清单视口', layout: 'none', w: 'fill', h: 'fill', children: [Col(groups.map((g) => group(g, o)), { name: '滚动的内容', x: 0, y: -scrollTop, w: LIST_W, h: 'hug', gap: 0 })] },
], { name: '清单', w: 'fill', h: 'fill', gap: 0 });
const searchBox = () => Row([Icon('search', 14, C.sub), T('搜变量名、中文名、地址', { style: 'caption', color: C.sub, grow: 1 })], {
  name: '搜索框', w: 200, h: 32, padding: [0, 10], gap: 8, crossAlign: 'center', radius: 'radius/sm', fill: C.surface, stroke: C.border,
});
const OFFLINE_HINT = Row([Icon('info', 14, C.warning), T('串口未连接，读取和写入都不可用。连上串口后点「读取全部」。', { style: 'caption', color: C.warning })], {
  name: '提示', w: 'fill', h: 32, padding: [0, 12], gap: 6, crossAlign: 'center', fill: C.warningSoft, radius: 'radius/sm',
});
const regCard = (o) => Card({
  // 型号是设备自己的属性(设备管理里选);这里只写它是哪个型号,要改去设备管理(2026-12-21 傍晚用户定的,原来卡头有个"更换产品",他问
  // "上面不是已经有下拉选择设备了吗"——设备下拉选的是哪台机器,型号决定带出哪一份寄存器清单,两件事并到设备上就清楚了)
  title: '寄存器', tag: Tag('114 条', 'primary'), subtitle: '型号：有线表计', h: 'fill', gap: 12, padding: [14, 20, 0, 20],
  extra: [
    o.at ? sub('更新 ' + o.at) : sub(o.disabled ? '串口未连接' : '未读取'),
    Button('读取全部', { kind: 'primary', size: 'sm', icon: 'download', disabled: o.disabled }),
  ],
  toolbar: [
    Segmented(CAT1.map((c) => c[0] + ' ' + c[1]), o.cat1, { name: '一级分类' }), searchBox(), Checkbox(!!o.writableOnly, '只看可写'), spacer(),
    Button('刷新清单', { kind: 'ghost', size: 'sm', icon: 'refresh' }),
  ],
  children: [o.hint || null, list(o.groups, o.scrollTop || 0, o)],
});
// 主帧画的是从上面滚下来的样子:第一组(远传数据,8 条只读)只露最后一行,紧接着是"表计信息"
const SCROLL = 36 + 8 * ROW_H - ROW_H;

function devRegs() {
  const page = (o) => Page(Object.assign({
    active: 'devRegs', connected: true, tags: L.TAGS_SAMPLING, 
    title: '设备寄存器', subtitle: '变送器1 · 型号「有线表计」· 它在寄存器管理系统里名下有 114 条启用的寄存器',
    actions: [T('设备', { color: C.sub }), Select('变送器1 (slave 1)', { w: 200, name: '设备' })],
  }, o));
  const read = { tag: '读取成功', tagTone: 'success', at: '14:30:12', scrollTop: SCROLL };
  const card = (o) => regCard(Object.assign({ cat1: '生产通讯接口 23', groups: GROUPS }, o));
  const onlyWritable = GROUPS.map((g) => ({ name: g.name, rows: g.rows.filter((r) => r.acc === 'rw') })).filter((g) => g.rows.length);
  return spec('P13_devRegs', '13 设备寄存器', [
    page({
      name: '13_设备寄存器',
      note: '选了设备就自动带出它的全部寄存器(2026-12-21 用户新提的,界面还没做)。卡头写着这台设备的型号(寄存器清单的来源——型号是设备的属性,在设备管理里选;没选过的设备进这页让它补选)和"读取全部"(这一页唯一的主操作)。工具行:一级分类的分段选择(带条数)、搜索、"只看可写"、"刷新清单"(重新从寄存器管理系统取一次)。清单按二级分类分组——灰底的一行是组头(名字、几条、这一组自己的"读取"),表头固定、清单在卡里滚动,这一帧是从上面滚下来的样子。读写分离:一行里"当前值（读）"只显示从设备读到的值(可写的寄存器画成浅底的小块,点一下就填进右边的写入框),"写入值（写）"才是要写进去的值——读取不会动它、写入也不会改左边显示的值(要再看就读一次);只读的寄存器右边写"只读"。字节串(uint8[6])按 HEX 显示、按 HEX 写入;字符串(char[N])按文字显示、写入。',
      body: [card(read)],
    }),
    page({
      name: '13_设备寄存器.未读取',
      note: '刚选好设备:寄存器自动列出来了,但还没有读——当前值都是 --,每个组头的标签是灰色的"未读取",卡头右边也是"未读取"。点"读取全部"读整页,或者点组头的"读取"只读这一组(地址相连的并成一帧)。',
      body: [card({ scrollTop: SCROLL, idle: true })],
    }),
    page({
      name: '13_设备寄存器.写入结果',
      note: '写入一条的三种样子,都在原来那一行上、不弹框(2026-12-21 上午国网页定的规矩,这里一样):通讯地址写成功了——写入框左边是绿色的"写入成功",再读一次当前值已经是 2;设备型号被设备拒绝——红色的"写入失败",这一行多出一行红字写明原因(设备回的是 Modbus 异常 04"从机设备故障",不再误报成校验不过);额定值只是把值填进了写入框、还没写。只读的寄存器(硬件版本那几条)没有写入框。',
      body: [card(Object.assign({}, read, {
        rowOf: (r) => r.v === 'comAddress' ? { result: 'ok', typed: '2', val: '2' }
          : r.v === 'deviceModel' ? { result: 'fail', typed: 'RDM-100', reason: '设备拒绝了这次写入（Modbus 异常 04：从机设备故障）' }
            : r.v === 'meterValue' ? { typed: '0.5000', focus: true } : {},
      }))],
    }),
    page({
      name: '13_设备寄存器.只看可写',
      note: '勾了"只看可写":只留读写属性是"读写"的寄存器(整组都只读的组整个不显示),要配置设备的时候不用在一堆只读的里找。搜索框写变量名、中文名或地址,在全部一级分类里找。',
      body: [card(Object.assign({}, read, { scrollTop: 0, writableOnly: true, groups: onlyWritable }))],
    }),
    page({
      name: '13_设备寄存器.未连接',
      subtitle: '变送器1 · 型号「有线表计」· 它在寄存器管理系统里名下有 114 条启用的寄存器',
      note: '串口没连上:清单照样看得见(寄存器的定义是关联来的,不用连设备),但"读取全部"和每组、每条的"读取""写入"都是灰的,工具行下面一条提示。',
      body: [regCard({ cat1: '生产通讯接口 23', groups: GROUPS, scrollTop: SCROLL, idle: true, disabled: true, hint: OFFLINE_HINT })],
      connected: false,
    }),
    page({
      name: '13_设备寄存器.未选型号',
      subtitle: '变送器2 · 还没有选型号',
      // 侧栏"实时监控"是当前设备的采样参数个数:变送器2 一条参数都没有,是 0 点
      tags: Object.assign({}, L.TAGS_SAMPLING, { monitor: { text: '0 点' } }),
      actions: [T('设备', { color: C.sub }), Select('变送器2 (slave 1)', { w: 200, name: '设备' })],
      note: '这台设备还没有选型号(2026-12-21 傍晚用户定的:型号是设备自己的一个属性,在设备管理的新增 / 编辑表单里选,下拉里是寄存器管理系统的产品;没选过的设备第一次进这页让它补选,选了就记进设备)。选了型号,它名下全部启用的寄存器都列进来,一级、二级分类照寄存器管理系统的;以后那边改了,点"刷新清单"更新。下面一行是寄存器管理系统的连接情况(和参数配置页"从寄存器管理系统导入"用的是同一份连接设置),没配置过时这里给"连接设置"的入口。',
      body: [Card({
        title: '寄存器', h: 'fill',
        children: [Empty('「变送器2」还没有选型号', { icon: 'cpu', textW: 420, button: Col([
          // 说明分两行、断点自己定:让排版引擎自己折的话,第二行可能以逗号开头(2026-12-21 本机预览里看到的)
          Col([
            sub('选一个型号（寄存器管理系统里的产品）。', { w: 460, align: 'center' }),
            sub('保存后它名下全部启用的寄存器都列在这里，一级、二级分类照寄存器管理系统的。', { w: 460, align: 'center' }),
          ], { name: '说明', w: 460, gap: 0, crossAlign: 'center' }),
          Row([T('型号'), Select('有线表计（RDM-100）· 114 条', { w: 300, name: '型号' }), Button('保存型号', { kind: 'primary', icon: 'check' })], { name: '选型号', gap: 8, crossAlign: 'center' }),
          Row([sub('寄存器管理系统：'), Row([Icon('circleCheck', 14, C.success), sub('已连接 http://192.168.0.188:8080 · admin')], { name: '连接情况', gap: 6, crossAlign: 'center' }), Button('修改', { kind: 'ghost', size: 'sm' })], { name: '连接', gap: 6, crossAlign: 'center' }),
        ], { name: '选型号', gap: 12, crossAlign: 'center' }) })],
      })],
    }),
  ]);
}

/* ======== 14 分类管理 ======== */
// 分类的清单是寄存器管理系统分类页上的真值(一级 3 个、二级 15 个);"用它的寄存器"是那一个分类下的条数。
// 做法照它的分类页:一级分类一行,后面写它有几个二级分类;双击展开 / 收起;一级那行多一个"添加二级分类";重命名、删除都是文字按钮
const CATS = [
  { name: '生产通讯接口', children: [['远传数据 / 遥测通道', 8], ['表计信息', 6], ['表计参数设置', 1], ['表计参数设置 / SF6终端专用', 6], ['SF6终端远传/传感参数设置', 2]] },
  { name: '自定义功能寄存器', children: [['SF6终端运行时调试查看数据', 12], ['SF6终端运行时传感器数据', 7], ['SF6终端运行时调试查看参数', 3], ['SF6终端运行时参数控制', 5], ['SF6终端外设/协议/型参数设置', 5], ['SF6终端算法/类型参数设置', 4], ['SF6终端远传整型参数设置', 3], ['SF6终端远传浮点型参数设置', 4]] },
  { name: '调试通讯接口', children: [['SF6终端温度补偿参数设置', 12], ['SF6终端密度一致性修正', 36]] },
];
const OPS_W = 268;
const catHead = () => Row([
  Row([Row([], { name: '对齐箭头', w: 24, h: 36 }), headText('分类')], { name: '表头/分类', w: 'fill', h: 36, crossAlign: 'center' }),
  cell(headText('用它的寄存器'), 140, { name: '表头/用它的寄存器', h: 36 }),
  cell(headText('操作'), OPS_W, { name: '表头/操作', h: 36 }),
], { name: '清单表头', w: 'fill', h: 36, padding: [0, 0, 0, 12], fill: C.alt, radius: 'radius/sm' });
// 一行分类:level 0 是一级(名字 14 号加粗,后面写有几个二级分类,箭头点了展开 / 收起),1 是二级(往里缩 40)
const catRow = (name, level, o) => {
  const first = level === 0;
  const ops = first
    ? [Button('添加二级分类', { kind: 'ghost', size: 'sm', icon: 'plus' }), Button('重命名', { kind: 'ghost', size: 'sm' }), Button('删除', { kind: 'dangerGhost', size: 'sm' })]
    : [Button('重命名', { kind: 'ghost', size: 'sm' }), Button('删除', { kind: 'dangerGhost', size: 'sm' })];
  return Row([
    Row([first ? Icon(o.folded ? 'chevronRight' : 'chevronDown', 14, C.sub) : null], { name: '展开箭头', w: first ? 24 : 64, h: ROW_H, crossAlign: 'center' }),
    Row([T(name, { style: first ? 'body' : 'caption', bold: first, name: '分类名' }), first ? sub(o.children + ' 个二级分类') : null], { name: '分类', w: 'fill', h: ROW_H, gap: 8, crossAlign: 'center' }),
    cell(T(String(o.used), { style: 'caption', name: '用它的寄存器' }), 140),
    Row(ops, { name: '操作', w: OPS_W, h: ROW_H, padding: [0, 12], gap: 4, crossAlign: 'center' }),
  ], { name: (first ? '一级/' : '二级/') + name, w: 'fill', h: ROW_H, padding: [0, 0, 0, 12], stroke: C.border, strokeSides: 'bottom' });
};
// 整棵树:folded 里的一级分类收起(不画它的二级)
const treeRows = (folded) => CATS.flatMap((c) => {
  const used = c.children.reduce((sum, s) => sum + s[1], 0);
  const head = catRow(c.name, 0, { children: c.children.length, used, folded: folded.includes(c.name) });
  return folded.includes(c.name) ? [head] : [head].concat(c.children.map((s) => catRow(s[0], 1, { used: s[1] })));
});
const tree = (folded) => Col([
  catHead(),
  { name: '清单视口', layout: 'none', w: 'fill', h: 'fill', children: [Col(treeRows(folded), { name: '滚动的内容', x: 0, y: 0, w: LIST_W, h: 'hug', gap: 0 })] },
], { name: '分类清单', w: 'fill', h: 'fill', gap: 0 });
// 工具行:左边两句说明,右边"从寄存器管理系统导入"(次要)和"新建一级分类"(主操作)。空态里按钮在空态自己那一块,工具行不放(withButtons)
const catTools = (withButtons) => [
  sub('共 3 个一级分类 · 15 个二级分类'), sub('双击一级分类那一行可以展开 / 收起'), spacer(),
  ...(withButtons === false ? [] : [
    Button('从寄存器管理系统导入', { kind: 'secondary', size: 'sm', icon: 'download', name: '按钮/导入分类' }),
    Button('新建一级分类', { kind: 'primary', size: 'sm', icon: 'plus' }),
  ]),
];
const nameField = (label, value, ph) => Col([
  sub(label), Input(value || ph, { w: 'fill', placeholder: !value, name: label }),
], { name: '字段/' + label, w: 'fill', gap: 6 });
// 新建 / 重命名都是一个框:一个名字的输入框(最多 32 个字)+ 一句说明
const catDialog = (title, o) => Dialog({
  title, w: 520, name: '对话框/' + title,
  body: [nameField(o.label, o.value, o.ph), sub(o.hint, { w: 470 })],
  buttons: [Button('取消', { kind: 'secondary' }), Button(o.ok, { kind: 'primary' })],
});
// 从寄存器管理系统导入的清单:一级、二级都能勾;本机已经有同名的是灰的、勾不了,标"已有";新的默认勾上,标"新增"
const SERVER = 'http://192.168.0.188:8080';
const connectedLine = () => Row([
  Icon('circleCheck', 14, C.success), T('已连接：' + SERVER + ' · admin'), spacer(), Button('修改', { kind: 'ghost', size: 'sm' }),
], { name: '连接情况行', w: 'fill', gap: 8, crossAlign: 'center' });
// [层级, 名字, 二级分类个数(null 是二级自己), 'have' 本机已有 | 'new' 新的]
const IMPORT_ROWS = [
  [0, '生产通讯接口', 5, 'have'], [1, '远传数据 / 遥测通道', null, 'have'], [1, '表计信息', null, 'have'], [1, '表计参数设置', null, 'have'],
  [1, '表计参数设置 / SF6终端专用', null, 'have'], [1, 'SF6终端远传/传感参数设置', null, 'have'], [1, '远传报警参数', null, 'new'],
  [0, '出厂校准参数', 2, 'new'], [1, '压力校准', null, 'new'], [1, '温度校准', null, 'new'],
];
const impRow = (level, name, subs, kind) => {
  const have = kind === 'have';
  return [
    Row([Row([], { name: level ? '缩进' : '箭头', w: level ? 40 : 24, h: 36 }), T(name, { style: level ? 'caption' : 'body', bold: !level, color: have ? C.sub : C.text })], { name: '分类', grow: 1, h: 36, crossAlign: 'center' }),
    T(subs == null ? '—' : subs + ' 个', { style: 'caption', color: have ? C.sub : C.text }),
    have ? Tag('已有') : Tag('新增', 'primary'),
  ];
};
const importDialog = () => Dialog({
  title: '从寄存器管理系统导入分类', w: 860, name: '对话框/从寄存器管理系统导入分类', footNote: '已勾选 4 个新的；已有的 6 个不重复导入',
  body: [
    connectedLine(),
    T('勾选要导入的分类（一级、二级都行）。本机已经有同名的，不重复导入。'),
    Table({
      checkbox: true, checked: [6, 7, 8, 9], disabled: [0, 1, 2, 3, 4, 5], rowH: 36, name: '分类清单',
      columns: [{ title: '分类' }, { title: '二级分类', w: 110 }, { title: '情况', w: 110 }],
      rows: IMPORT_ROWS.map((r) => impRow(r[0], r[1], r[2], r[3])),
    }),
  ],
  buttons: [Button('取消', { kind: 'secondary' }), Button('导入 4 个分类', { kind: 'primary', icon: 'download' })],
});

function regCats() {
  // 主帧:生产通讯接口和调试通讯接口展开着,自定义功能寄存器收起(一级分类第一次出现时自动展开,手动收起的不受影响——照寄存器管理系统的规矩)
  const page = (o) => Page(Object.assign({
    active: 'regCats', connected: true, tags: L.TAGS_SAMPLING, 
    title: '分类管理', subtitle: '寄存器的功能分组，一级、二级两层；可以直接新建，也可以从寄存器管理系统导入',
    body: [Card({ title: '分类', h: 'fill', gap: 12, padding: [14, 20, 0, 20], toolbar: catTools(), children: [tree(['自定义功能寄存器'])] })],
  }, o));
  return spec('P14_regCats', '14 分类管理', [
    page({
      name: '14_分类管理',
      note: '上位机自己的寄存器分类(2026-12-21 用户新提的,界面还没做),逻辑和页面布局照寄存器管理系统的分类页:一级分类一行,后面写它有几个二级分类;双击展开 / 收起;一级那行多一个"添加二级分类";重命名、删除是文字按钮。"用它的寄存器"是本机用着这个分类的条数。新建一级分类是这一页的主操作;从寄存器管理系统导入把那边的分类树搬过来(同名的不重复)。分类是按名字记在寄存器上的:改名,用着它的寄存器一起改;在用着的不能删。设备和参数自己的「设备寄存器」页按这套分类分组。',
    }),
    page({
      name: '14_分类管理.新建一级分类',
      note: '点了"新建一级分类":一个名字的输入框,最多 32 个字。在设备寄存器页给一条寄存器填了新的分类名、保存后也会自动加到这里(照寄存器管理系统的规矩)。',
      overlay: catDialog('新建一级分类', { label: '一级分类名称', value: '', ph: '例如 生产通讯接口', ok: '新建', hint: '最多 32 个字。在寄存器上直接填新的分类名，保存后也会自动加到这里。' }),
    }),
    page({
      name: '14_分类管理.添加二级分类',
      note: '点了某个一级分类那行的"添加二级分类":框头写明是加在哪个一级分类下面。',
      overlay: catDialog('在「生产通讯接口」下添加二级分类', { label: '二级分类名称', value: '远传报警参数', ph: '例如 表计信息', ok: '新建', hint: '最多 32 个字。' }),
    }),
    page({
      name: '14_分类管理.重命名',
      note: '重命名(一级、二级都一样):框里是现在的名字。改名后,用着它的寄存器上的分类一起改。',
      overlay: catDialog('重命名分类：表计信息', { label: '新的名称', value: '表计参数', ph: '', ok: '保存', hint: '改名后，用着它的寄存器上的分类会一起改。' }),
    }),
    page({
      name: '14_分类管理.删除确认',
      note: '删除先确认,照寄存器管理系统的规矩说清楚能不能删:还有寄存器用着它的不能删(确认按钮是灰的),先把这些寄存器改成别的分类;下面还有二级分类的,先删掉它们(另一种说法,没单独画)。',
      overlay: Dialog({
        title: '删除分类“SF6终端远传/传感参数设置”？', icon: 'alert', tone: 'danger', name: '对话框/删除分类.用着',
        body: [T('还有 2 条寄存器用着它，不能删。先把这些寄存器改成别的分类。', { w: 470 })],
        buttons: [Button('取消', { kind: 'secondary' }), Button('删除', { kind: 'danger', disabled: true })],
      }),
    }),
    page({
      name: '14_分类管理.删除确认.可删',
      note: '没有寄存器用着的分类可以删:红色的"删除"是主操作(删除类只给不可恢复的用红色)。',
      overlay: Dialog({
        title: '删除分类“远传报警参数”？', icon: 'alert', tone: 'danger', name: '对话框/删除分类.可删',
        body: [T('删除后，寄存器和筛选的下拉里不再有它。', { w: 470 })],
        buttons: [Button('取消', { kind: 'secondary' }), Button('删除', { kind: 'danger' })],
      }),
    }),
    page({
      name: '14_分类管理.从寄存器管理系统导入',
      note: '点了"从寄存器管理系统导入":连的是参数配置页那一份连接设置(没配置过时先弹"连接设置")。清单是那边的分类树,一级、二级都能勾;本机已有同名的是灰的、勾不了,标"已有";新的默认勾上,标"新增"。勾一个一级分类,它下面的二级一起勾上。左下角写勾了几个新的,主操作"导入 n 个分类"。',
      overlay: importDialog(),
    }),
    page({
      name: '14_分类管理.空',
      subtitle: '还没有分类',
      note: '一条分类都没有:空态里给两个入口——"从寄存器管理系统导入"(次要)和"新建一级分类"(主操作);工具行不放按钮。',
      body: [Card({
        title: '分类', h: 'fill', toolbar: catTools(false).map((n) => (n.style ? sub(n.text.replace('共 3 个一级分类 · 15 个二级分类', '共 0 个一级分类')) : n)),
        children: [Empty('还没有分类', { icon: 'listTree', textW: 420, button: Row([
          Button('从寄存器管理系统导入', { icon: 'download' }), Button('新建一级分类', { kind: 'primary', icon: 'plus' }),
        ], { name: '空态操作', gap: 8 }) })],
      })],
    }),
  ]);
}

module.exports = { devRegs, regCats };
