'use strict';
// 页面规格 01–04:设备总览、设备管理、串口连接、实时监控。每个函数返回 { page, section, cols, frames }。
const L = require('./lib');
const { C, T, Icon, Row, Col, Tag, Button, IconButton, Select, Input, Checkbox, Segmented, Field, InfoRow, Card, Table, Pagination, ResizeLines, Kpi, Metric, MetricGrid, Chart, LegendItem, Page, Dialog } = L;
const { DEVICES, READINGS, ALARMS } = require('./data');

const spec = (key, section, frames) => ({ page: '页面', section, key, cols: 1, frames });
const OFFLINE = { text: '未连接', tone: 'warning' };
const statusTag = (on) => Tag(on ? '在线' : '离线', on ? 'success' : 'default');

/* ======== 01 设备总览 ======== */

const DEVICE_COLUMNS = [
  { title: '设备名称', w: 240 }, { title: '从站地址', w: 110, align: 'right' }, { title: '参数数量', w: 110, align: 'right' },
  { title: '设备位置', w: 150 }, { title: '描述' }, { title: '状态', w: 100 },
];
const deviceRows = (connected) => DEVICES.map((d) => [d.name, String(d.slave), String(d.params), d.location, d.desc, statusTag(connected && d.online)]);
const alarmCell = (level, acked) => [Tag(level, level === '严重' ? 'danger' : level === '警告' ? 'warning' : 'default'), acked ? Tag('已确认', 'default') : Tag('未确认', 'warning')];

function overview() {
  const kpis = (connected, count, alarms) => Row([
    Kpi({ label: '当前串口', value: connected ? 'COM47' : '—', sub: Tag(connected ? '已连接' : '未连接', connected ? 'success' : 'warning') }),
    Kpi({ label: '在线设备', value: connected ? String(count) : '0', unit: '台', sub: '超过 10 秒无通讯即离线' }),
    Kpi({ label: '当前告警', value: String(alarms), unit: '条', tone: alarms ? 'warning' : null, sub: Tag(alarms ? alarms + ' 条未确认' : '全部已确认', alarms ? 'warning' : 'success') }),
    Kpi({ label: '离线阈值', value: '10', unit: '秒', sub: '作用范围：全部设备' }),
  ], { name: '指标行', w: 'fill', gap: 16 });
  // 空态的卡片撑满整页(空态提示居中),有列表时列表撑满、表单贴在页面底部
  // o.rows / o.total:设备多了一页放不下("分页"那一帧,2026-12-20 用户提的:每页 10 条,分页条同参数配置,一共 10 条以内不画)
  const listCard = (connected, empty, o = {}) => Card({
    title: '设备列表', tag: empty ? null : Tag((o.total || DEVICES.length) + ' 台'), h: 'fill',
    extra: [Button('刷新', { kind: 'secondary', size: 'sm', icon: 'refresh' })],
    children: empty
      ? L.Empty('还没有设备：先添加一台设备，才能配置参数和采集数据', { h: 'fill', button: Button('去添加设备', { kind: 'primary', icon: 'plus', onClick: '02_设备管理' }) })
      : [
        Table({ columns: DEVICE_COLUMNS, rowH: 36, h: 'fill', rows: o.rows || deviceRows(connected) }),
        o.total ? Pagination({ total: o.total, page: 1, pages: [1, 2] }) : null,
      ],
  });
  const bottom = Row([
    Card({
      title: '最近报警', extra: [Button('全部记录', { kind: 'ghost', size: 'sm', icon: 'chevronRight', onClick: '08_报警记录' })],
      children: [Table({ rowH: 40, columns: [{ title: '时间', w: 180, mono: true }, { title: '内容' }, { title: '设备', w: 160 }, { title: '级别', w: 90 }, { title: '状态', w: 100 }],
        rows: ALARMS.slice(0, 3).map((a) => [a[0], a[1], a[2], Tag(a[3], a[3] === '严重' ? 'danger' : a[3] === '警告' ? 'warning' : 'default'), a[4] ? Tag('已确认', 'default') : Tag('未确认', 'warning')]) })],
    }),
    Card({
      title: '快捷操作', w: 280, gap: 8,
      children: [
        Button('设备连接', { icon: 'plug', w: 'fill', onClick: '03_串口连接' }),
        Button('实时监控', { icon: 'chart', w: 'fill', onClick: '04_实时监控' }),
        Button('报警记录', { icon: 'bell', w: 'fill', onClick: '08_报警记录' }),
        Button('历史数据', { icon: 'history', w: 'fill', onClick: '09_历史数据' }),
      ],
    }),
  ], { name: '下半区', w: 'fill', gap: 16 });
  const normal = { active: 'overview', title: '设备总览', subtitle: '3 台设备 · 2 条报警未确认' };
  return spec('P01_overview', '01 设备总览', [
    Page(Object.assign({}, normal, { name: '01_设备总览', note: '默认打开的一页：只看不用改。四个运行数字、设备列表、最近报警和四个常用入口。', connected: true, tags: L.TAGS, body: [kpis(true, 3, 2), listCard(true), bottom] })),
    Page(Object.assign({}, normal, {
      name: '01_设备总览.分页', subtitle: '13 台设备 · 2 条报警未确认', tags: Object.assign({}, L.TAGS, { deviceManage: { text: '13 台' } }),
      note: '设备多了(2026-12-20 用户提的,做法同参数配置):设备列表每页 10 条,表格下面一条分页条——左边"共 N 条",右边上一页、页码、下一页和"每页几条"(10 / 20 / 30 / 100,默认 10,记在本机)。一共 10 条以内不画,和分页之前一样。卡里放当前这一页的行,高度不够时表在卡里滚动、分页条一直在卡的下边。',
      body: [kpis(true, 13, 2), listCard(true, false, { rows: MANY_OVERVIEW.slice(0, 10), total: 13 }), bottom],
    })),
    Page(Object.assign({}, normal, { name: '01_设备总览.未连接', note: '串口没连：串口一栏是 —，设备都算离线，侧栏的串口标签变成"未连接"。', connected: false, tags: Object.assign({}, L.TAGS, { serial: OFFLINE }), body: [kpis(false, 0, 2), listCard(false), bottom] })),
    Page(Object.assign({}, normal, { name: '01_设备总览.空态', note: '一台设备都没有：列表换成空态，唯一的操作是"去添加设备"。', connected: false, subtitle: '还没有设备', tags: Object.assign({}, L.TAGS, { serial: OFFLINE, deviceManage: null, monitor: null }), body: [kpis(false, 0, 0), listCard(false, true)] })),
  ]);
}

/* ======== 02 设备管理 ======== */

function deviceField(label, value, placeholder) {
  return Field(label, Input(value || placeholder, { w: 'fill', placeholder: !value }), { labelW: 88 });
}
const twoColumns = (a, b) => Row([Col([a], { w: 'fill' }), Col([b], { w: 'fill' })], { name: '一行字段', w: 'fill', gap: 24 });
// 2026-12-21 傍晚用户定的(「设备寄存器」提案):设备多一个"型号"——寄存器管理系统里的产品,选了它那一页自动带出这个型号的寄存器。
// 表单第一行三个字段(设备名称、从站地址、型号),第二行设备位置占一格、描述占两格,表单不变高;型号可以不选(那一页会让补选)
const threeColumns = (a, b, c) => Row([Col([a], { w: 'fill' }), Col([b], { w: 'fill' }), Col([c], { w: 'fill' })], { name: '一行字段', w: 'fill', gap: 24 });
const oneAndTwo = (a, b) => Row([Col([a], { w: 'fill' }), Col([b], { w: 'fill', grow: 2 })], { name: '一行字段', w: 'fill', gap: 24 });
const deviceModel = (value) => Field('型号', Select(value || '从寄存器管理系统选', { w: 'fill', placeholder: !value, name: '型号' }), { labelW: 88 });
function deviceForm(title, values, editing) {
  return Card({
    title, tag: Tag('表单'), name: '卡片/' + title,
    children: [
      threeColumns(deviceField('设备名称', values[0], '如：1 号主变'), deviceField('从站地址', values[1], '1-247'), deviceModel(values[4])),
      oneAndTwo(deviceField('设备位置', values[2], '如：1 号车间'), deviceField('描述', values[3], '可选')),
      Row([Button('保存设备', { kind: 'primary', icon: 'save' }), editing ? Button('取消修改', { kind: 'ghost' }) : null], { name: '按钮', gap: 8 }),
    ],
  });
}
// 列表卡撑满、表单卡贴底:设备多了列表自己滚动,表单一直在下面。卡头 2026-12-16 加了"上移""下移"(和参数配置页一样:勾一行调顺序,顺序是各页设备下拉框、总览列表共用的那一份)
// 2026-12-16 起这一张表分页(每页 10 / 20 / 30 / 100 条,默认 10,记在本机;用户提的,做法照寄存器管理系统):卡里放当前这一页的行
// (一页放不下时还在卡里滚动),表格下面是分页条(lib.js 的 Pagination);一共 10 条以内不画,和分页之前一样。o.columns 换列宽("拖列宽"那一帧)
const DEVICE_ROWS = DEVICES.map((d) => [d.name, String(d.slave), String(d.params), d.location, d.desc]);
// 设备多了一页放不下("分页""拖列宽"两帧):一共 13 台,每页 10 条。后十台是编的
const MORE_DEVICES = [
  ['1 号主变', '2', '12', '1 号车间', '主变'], ['2 号主变', '3', '12', '2 号车间', ''], ['开关柜 A', '4', '8', '1 号车间', '高压柜'],
  ['开关柜 B', '5', '8', '1 号车间', ''], ['开关柜 C', '6', '8', '2 号车间', ''], ['备用变压器', '7', '12', '2 号车间', ''],
  ['环网柜 1', '8', '6', '3 号车间', ''], ['环网柜 2', '9', '6', '3 号车间', ''], ['环网柜 3', '10', '6', '3 号车间', ''],
  ['站用变', '11', '12', '站用房', ''],
];
const MANY_DEVICES = DEVICE_ROWS.concat(MORE_DEVICES);
// 设备总览的"分页"那一帧用:每行后面多一个在线 / 离线的标签(那一页的表有"状态"一列)
const MANY_OVERVIEW = MANY_DEVICES.map((d) => d.concat([statusTag(true)]));
// 拖过列宽之后的宽度:照界面自己的 fitColumnWidths 算的(表格 952 宽、勾选列 44;"设备名称"拖到 330,没拖过的不用让,"描述"占剩下的)
const DEVICE_COLUMNS_DRAG = [{ title: '设备名称', w: 330 }, { title: '从站地址', w: 110, align: 'right' }, { title: '参数数量', w: 110, align: 'right' }, { title: '设备位置', w: 150 }, { title: '描述' }];
// 拖列宽时两道线的坐标(帧的 overlay 用绝对坐标;2026-12-16 晚上推上去之后在 Figma 里量的,和预演差 1 ～ 4):表格左缘 285、勾选列 44、
// "设备名称"330 → 右缘 659;表头从 189 起,表格底边 497(下面是间隔 12 和 36 高的分页条)
const DEVICE_GUIDE_X = 659;
const DEVICE_TABLE = { top: 189, bottom: 497 };
const deviceListCard = (checked, o = {}) => Card({
  title: '设备列表', tag: Tag((o.total || DEVICES.length) + ' 台'), h: 'fill',
  extra: [Button('编辑勾选', { kind: 'secondary', size: 'sm', icon: 'pencil' }), Button('删除勾选', { kind: 'dangerGhost', size: 'sm', icon: 'trash' }), Button('上移', { kind: 'ghost', size: 'sm', icon: 'arrowUp' }), Button('下移', { kind: 'ghost', size: 'sm', icon: 'arrowDown' })],
  children: [
    Table({ checkbox: true, checked: checked || [], rowH: 40, h: 'fill', columns: o.columns || DEVICE_COLUMNS.slice(0, 5), rows: o.rows || DEVICE_ROWS }),
    o.total ? Pagination({ total: o.total, page: 1, pages: [1, 2] }) : null,
  ],
});

function deviceManage() {
  const base = { active: 'deviceManage', connected: true, tags: L.TAGS, title: '设备管理', subtitle: '3 台设备 · 参数在「参数配置」里定义' };
  const normal = Page(Object.assign({}, base, { name: '02_设备管理', note: '上面是列表(勾一行点"编辑勾选"，勾几行点"删除勾选"；勾一行点"上移""下移"调顺序，到头了点只提示不动)，下面是新增表单。"保存设备"是这一页唯一的主操作。2026-12-21 傍晚起表单第一行多了"型号"(下拉里是寄存器管理系统的产品;选了它「设备寄存器」页自动带出这个型号的寄存器;可以不选,那一页会让补选——「设备寄存器」是提案,界面还没做)。列表里暂时没加"型号"一列,做界面时再定。', body: [deviceListCard(), deviceForm('新增设备', ['', '1', '', ''], false)] }));
  return spec('P02_device', '02 设备管理', [
    normal,
    Page(Object.assign({}, base, { name: '02_设备管理.编辑', note: '勾一行点"编辑勾选"：表单变成编辑态，多一个"取消修改"。', body: [deviceListCard([0]), deviceForm('编辑设备：变送器1', ['变送器1', '1', '桌上', '主变送器', '有线表计（RDM-100）'], true)] })),
    Page(Object.assign({}, base, {
      name: '02_设备管理.分页', subtitle: '13 台设备 · 参数在「参数配置」里定义', tags: Object.assign({}, L.TAGS, { deviceManage: { text: '13 台' } }),
      note: '设备多了(2026-12-16 用户提的,做法照寄存器管理系统):表格下面一条分页条——左边"共 N 条",右边上一页、页码、下一页和"每页几条"(10 / 20 / 30 / 100,默认 10,记在本机)。一共 10 条以内不画,和分页之前一样。卡里放当前这一页的行,一页放不下时还在卡里滚动。表头每一列的文字右边有一条 9 宽的把手,平时看不见,鼠标停上去或拖动时是一道主色的竖线(见下一帧)。格子里的文字不折行、超出截断;双击任何一格复制全文。',
      body: [deviceListCard([], { rows: MANY_DEVICES.slice(0, 10), total: 13 }), deviceForm('新增设备', ['', '1', '', ''], false)],
    })),
    Page(Object.assign({}, base, {
      name: '02_设备管理.拖列宽', subtitle: '13 台设备 · 参数在「参数配置」里定义', tags: Object.assign({}, L.TAGS, { deviceManage: { text: '13 台' } }),
      note: '正在拖"设备名称"这一列的列宽:按住表头右边的把手左右拖,把手上是一道主色的竖线,表格右缘有一条参考线跟着鼠标。拖过的列就是拖到的宽度、不再让;没拖过的照默认宽度排,多出来的给"描述"(占剩下的那一列)。这里"设备名称"从 240 拖到了 330。松手后记在本机,双击把手恢复默认宽度。',
      body: [deviceListCard([], { rows: MANY_DEVICES.slice(0, 10), total: 13, columns: DEVICE_COLUMNS_DRAG }), deviceForm('新增设备', ['', '1', '', ''], false)],
      // 浮层要当 Page 的选项传:挂在节点上的 overlay 构建器不认(第一遍推上去两道线没画出来)
      overlay: ResizeLines(DEVICE_GUIDE_X, DEVICE_TABLE.top, DEVICE_TABLE.bottom),
    })),
    (() => {
      const withChecks = Page(Object.assign({}, base, { name: '02_设备管理.删除确认', note: '删除前先确认：写明删哪几台、什么会一起没、什么会留下。', body: [deviceListCard([0, 1]), deviceForm('新增设备', ['', '1', '', ''], false)] }));
      return Object.assign(withChecks, { children: [withChecks.children[0]].concat(Dialog({
        title: '删除 2 个设备？', icon: 'alert', tone: 'danger',
        body: [
          // 两句话的宽度和对话框内容区一样（520 − 24×2 − 边框 2），换行的位置才和界面一致
          T('将删除「变送器1」、「变送器2」，它们的全部参数会一并删除。', { w: 470 }),
          // 补充的一句 2026-12-03 改了：删了设备的报警不再计入总览和侧栏的数字（用户的决定），报警记录里还能查到
          T('历史采样与报警数据会保留在库里（报警记录里还能查到），但不再计入总览和侧栏的数字。', { w: 470, color: C.sub }),
        ],
        buttons: [Button('取消', { kind: 'secondary' }), Button('删除', { kind: 'danger' })],
      })) });
    })(),
  ]);
}

/* ======== 03 串口连接 ======== */

const TABS = ['串口原始日志', '诊断日志', '通信统计'];
// 日志区跟主题走:浅色主题是浅灰底深色字(用户不要黑底);时间灰、发送蓝、接收绿、警告红
const termLine = (time, dir, text) => Row([
  T(time, { style: 'caption', mono: true, color: C.sub }),
  // WARN 是红色;INFO(2026-12-17 的"已自动保存"提示行)是次要色
  T(dir, { style: 'caption', mono: true, bold: true, color: dir === 'TX' ? C.primary : dir === 'RX' ? C.success : dir === 'WARN' ? C.danger : C.sub, w: 40 }),
  T(text, { style: 'caption', mono: true, color: C.text }),
], { name: '行/' + dir, w: 'fill', gap: 12 });
const READ8 = '01 03 00 00 00 08 44 0C'; // 读 8 个采样参数(CRC 是算过的)
const READ8_REPLY = '01 03 10 3F D0 41 C0 00 00 41 BE 00 00 00 00 00 00 EA BB';
// 设备每秒报一行读数,上位机每秒读一次 8 个参数;中间夹一次读状态字和它引出的异常响应
const second = (s, p, t, d, ppm) => [
  ['14:32:0' + s + '.001', 'RX', '2026-12-02 14:32:0' + s + '  P=' + p + ' MPa  T=' + t + ' ℃  D=' + d + ' kg/m3  PPM=' + ppm + '\\r\\n'],
  ['14:32:0' + s + '.104', 'TX', READ8],
  ['14:32:0' + s + '.171', 'RX', READ8_REPLY],
];
const RAW_LINES = [
  ['14:32:02.001', 'RX', '2026-12-02 14:32:02  P=0.4069 MPa  T=23.60 ℃  D=31.9178 kg/m3  PPM=486.1\\r\\n'],
  ['14:32:02.104', 'TX', READ8],
  ['14:32:02.173', 'RX', READ8_REPLY],
  ['14:32:03.002', 'RX', '2026-12-02 14:32:03  P=0.4070 MPa  T=23.60 ℃  D=31.9180 kg/m3  PPM=486.2\\r\\n'],
  ['14:32:03.103', 'TX', READ8],
  ['14:32:03.170', 'RX', READ8_REPLY],
  ['14:32:03.708', 'TX', '01 03 03 E8 00 02 44 7B'],
  ['14:32:03.741', 'RX', '01 83 02 C0 F1'],
  ['14:32:03.742', 'WARN', '异常响应：功能码 03，异常码 02(数据地址非法)'],
  ['14:32:04.001', 'RX', '2026-12-02 14:32:04  P=0.4071 MPa  T=23.61 ℃  D=31.9183 kg/m3  PPM=486.2\\r\\n'],
  ['14:32:04.104', 'TX', READ8],
  ['14:32:04.171', 'RX', READ8_REPLY],
  ['14:32:05.001', 'RX', '2026-12-02 14:32:05  P=0.4070 MPa  T=23.60 ℃  D=31.9180 kg/m3  PPM=486.2\\r\\n'],
  ['14:32:05.104', 'TX', READ8],
  ['14:32:05.170', 'RX', READ8_REPLY],
].concat(
  second(6, '0.4070', '23.60', '31.9181', '486.3'), second(7, '0.4072', '23.61', '31.9185', '486.3'),
  second(8, '0.4071', '23.61', '31.9184', '486.2'), second(9, '0.4069', '23.60', '31.9179', '486.1'),
  second(10, '0.4068', '23.60', '31.9176', '486.0'), second(11, '0.4070', '23.60', '31.9180', '486.2'),
);
// 设备发来的一行字(文字帧,以日期开头的)后面空一行,一眼分得清哪几行是同一帧(用户 2026-11-27 审第二版时定的;2026-12-03 对照时补进设计稿)
const isTextFrame = (text) => /^20\d\d-/.test(text);
// "已自动保存"的提示行(2026-12-17):自动保存写完一个文件,终端不清空、只多这一行(用户定的;旧界面是清空终端)。插在第 15 行后面
const SAVED_LINE = ['14:32:05.402', 'INFO', '已自动保存：serial_log_2026-12-02_143205.txt（10.0 MB）'];
const SAVED_LINES = RAW_LINES.slice(0, 15).concat([SAVED_LINE], RAW_LINES.slice(15));
const terminal = (lines) => Col((lines || RAW_LINES).flatMap((l) => [termLine(l[0], l[1], l[2])].concat(isTextFrame(l[2]) ? [Row([], { name: '空行', h: 18 })] : [])), { name: '终端', w: 'fill', h: 'fill', padding: 16, gap: 2, fill: C.alt, radius: 'radius/sm', scroll: true });
// 自动发送(2026-12-18 用户提的,旧界面有、迁到新界面时漏了;他在选择题里定的:开关放发送栏,定时放在后台——切到别的页面照发,
// 断开连接才停)。打开开关后台立刻发一次发送栏里的内容,之后每隔间隔再发一次;间隔填毫秒数,默认 1000、最小 100(同旧界面)。
// 下面是开着时终端里的行:先有一行提示,之后每一轮一行 TX 和它的回包
const AUTO_CMD = '01 03 03 E8 00 02 44 7B';
const AUTO_REPLY = '01 83 02 C0 F1';
const autoRound = (s) => [['14:32:' + s + '.002', 'TX', AUTO_CMD], ['14:32:' + s + '.034', 'RX', AUTO_REPLY]];
const AUTO_LINES = [['14:32:10.001', 'INFO', '自动发送已启动，间隔 1000 ms']]
  .concat(autoRound('10'), autoRound('11'), autoRound('12'), autoRound('13'), autoRound('14'),
    autoRound('15'), autoRound('16'), autoRound('17'), autoRound('18'), autoRound('19'));
// 发送栏(2026-12-18 起从左到右):"历史"(点开是面板 historyPanel,从按钮往上弹)、发送内容、发送格式、行结束符、
// "自动发送"(开关 + 间隔)、"发送"。o.auto 是自动发送开着:发送内容、格式、行结束符变淡、不能改(想换内容先关掉自动发送——
// 敲到一半的指令不会被发出去;审查时请他看);间隔照常能改。没连上时"发送"和自动发送是灰的,"历史"照常能点
const sendBar = (enabled, o = {}) => Row([
  Button('历史', { kind: 'secondary', icon: 'history' }),
  Input(o.text || '如 01 03 00 00 00 01，回车发送', Object.assign(
    { grow: 1, mono: true, name: '发送内容' }, o.text ? {} : { placeholder: true }, o.auto ? { readonly: true, opacity: 0.7 } : {})),
  Select(o.format || 'HEX', Object.assign({ w: 96, name: '发送格式' }, o.auto ? { opacity: 0.7 } : {})),
  Select(o.ending || '无', Object.assign({ w: 96, name: '行结束符' }, o.auto ? { opacity: 0.7 } : {})),
  Row([
    L.Switch(!!o.auto), T('自动发送', { name: '标签/自动发送' }),
    Input('1000', { w: 88, mono: true, name: '间隔', suffix: T('ms', { style: 'caption', color: C.sub }) }),
  ], { name: '自动发送', gap: 6, crossAlign: 'center', opacity: enabled ? undefined : 0.45 }),
  Button('发送', { kind: 'primary', icon: 'arrowUp', disabled: !enabled }),
], { name: '发送栏', w: 'fill', gap: 8, crossAlign: 'center' });
const serialToolbar = (tab, extOpen, saveOpen) => Row([
  Segmented(TABS, tab),
  Row([Checkbox(true, '时间戳'), Segmented(['ASCII', 'HEX'], 'ASCII'), Button('扩展指令', { kind: 'secondary', size: 'sm', icon: 'bookmark', active: extOpen }),
    // 日志保存(2026-12-17 用户提的):点开是面板(savePanel);放在"扩展指令"后面、"清空"前面
    Button('日志保存', { kind: 'secondary', size: 'sm', icon: 'save', active: saveOpen }), Button('清空', { kind: 'ghost', size: 'sm', icon: 'eraser' })], { name: '右侧', gap: 12, crossAlign: 'center' }),
], { name: '工具行', w: 'fill', align: 'spaceBetween', crossAlign: 'center' });

// 扩展指令:存常用指令的面板。每行最左边是拖动把手(按住上下拖调整顺序),复选框决定这一条按 HEX 还是 ASCII 发,
// 备注用小字排在指令的右边;双击一行可以修改(2026-12-18 用户提的:加错了要能改、要能排序、要能加备注——之前只能加和删)。
// 最多 100 条,多了滚动。[指令, 是否按 HEX 发, 备注(没有就留空)]
const EXT_COMMANDS = [
  ['01 03 00 00 00 08 44 0C', true, ''],
  ['01 03 00 00 00 01 84 0A', true, ''],
  ['01 03 03 E8 00 02 44 7B', true, '读设备地址'],
  ['AT+VER?', false, '查固件版本'],
  ['01 06 00 64 00 64 C9 FE', true, ''],
  ['AT+BAUD=9600', false, '波特率改成 9600'],
  ['68 01 01 00 00 00 00 01 68 1E 5B 16', true, ''],
  ['68 01 01 00 00 00 00 02 68 1E 5C 16', true, ''],
];
// 把手:24 见方、14 号的次要色图标,常驻(他在选择题里选的"行首常驻一个把手":一眼看得出能拖)
const extGrip = (o = {}) => Row([Icon('grip', 14, o.color || C.sub)], {
  name: o.name || '把手', w: 24, h: 24, align: 'center', crossAlign: 'center', ...(o.dim ? { opacity: 0.45 } : {}) });
// state:'rest' 平时 | 'hover' 鼠标停在这一行(浅灰底、出现删除) | 'drag' 正被拖着(白底、主色边框,浮在别的行上面)
const extRow = (cmd, hex, note, state = 'rest') => Row([
  extGrip(state === 'drag' ? { color: C.primary, name: '把手(拖动中)' } : {}),
  Checkbox(hex),
  // 指令占剩下的宽度,长了截断;备注按自己的宽度紧跟在右边(界面上最多 110 宽),长了也截断
  T(cmd, { style: 'body', mono: true, grow: 1, name: '指令' }),
  note ? T(note, { style: 'caption', color: C.sub, name: '备注' }) : null,
  Button('发送', { kind: 'ghost', size: 'sm', icon: 'arrowUp' }),
  // 删除只在鼠标停在这一行时出现
  state === 'hover' ? IconButton('trash', { size: 14, w: 28, h: 28, fill: null, stroke: null, name: '删除' }) : null,
], {
  name: '指令/' + cmd, w: 'fill', h: 40, padding: [0, 8], gap: 10, crossAlign: 'center', radius: 'radius/sm',
  fill: state === 'drag' ? C.surface : state === 'hover' ? C.alt : null,
  ...(state === 'drag' ? { stroke: C.primary } : {}),
});
// 双击一行之后:这一行变成浅蓝底,指令、备注各一个输入框(光标在指令里),右边换成"保存""取消"。
// 回车保存、Esc 取消、点面板别处也算保存;指令清空了不算保存。把手变淡、不能拖;复选框照常能点
const extRowEdit = (cmd, hex, note) => Row([
  extGrip({ dim: true, name: '把手(编辑中)' }),
  Checkbox(hex),
  Input(cmd, { style: 'caption', mono: true, focus: true, w: 154, h: 28, name: '指令输入框' }),
  Input(note || '备注，可不填', { style: 'caption', placeholder: !note, w: 100, h: 28, name: '备注输入框' }),
  Button('保存', { size: 'sm' }),
  Button('取消', { kind: 'ghost', size: 'sm' }),
], { name: '编辑/' + cmd, w: 'fill', h: 40, padding: [0, 8], gap: 8, crossAlign: 'center', radius: 'radius/sm', fill: C.soft });
// o.edit:第几条正在编辑;o.drag = { from, to }:第 from 条被拖着、现在拖到了第 to 条的位置(其余的行已经让开了)。
// 平时第 2 条画成鼠标停在上面的样子
const extList = (o = {}) => {
  const items = EXT_COMMANDS.map(([cmd, hex, note], at) => ({ cmd, hex, note, at }));
  if (o.drag) {
    const [moved] = items.splice(o.drag.from, 1);
    items.splice(o.drag.to, 0, moved);
  }
  return items.map((it) => {
    if (o.drag && it.at === o.drag.from) return extRow(it.cmd, it.hex, it.note, 'drag');
    if (o.edit === it.at) return extRowEdit(it.cmd, it.hex, it.note);
    return extRow(it.cmd, it.hex, it.note, o.edit === undefined && !o.drag && it.at === 1 ? 'hover' : 'rest');
  });
};
// 挂在"扩展指令"按钮下面,右缘和卡片内容区对齐。宽 600(2026-12-18 傍晚从 480 加宽,他选的:行里把手、复选框、"发送"和删除的位置常占着,
// 480 的时候带备注的行里指令只分到 178 像素,8 个字节的帧放不下;600 带着备注也放得下)
const extPanel = (o = {}) => Col([
  Row([T('扩展指令', { bold: true, name: '标题', grow: 1 }), T(EXT_COMMANDS.length + ' / 100', { style: 'caption', color: C.sub }), IconButton('x', { size: 16, w: 28, h: 28, fill: null, stroke: null, name: '关闭' })], { name: '头', w: 'fill', gap: 8, crossAlign: 'center' }),
  T('勾选 = 按 HEX 发送；不勾 = 按 ASCII 发送', { style: 'caption', color: C.sub }),
  Row([Input('输入指令，回车添加；要备注就写成 指令 // 备注', { grow: 1, mono: true, placeholder: true, name: '新指令' }), Button('添加', { size: 'sm', icon: 'plus' })], { name: '添加', w: 'fill', gap: 8 }),
  Col(extList(o), { name: '列表', w: 'fill', h: 250, gap: 2, scroll: true }),
  T('双击一条可以修改；按住左边的把手拖动排序', { style: 'caption', color: C.sub }),
  T('最多 100 条，存在数据目录里，下次打开还在', { style: 'caption', color: C.sub }),
], { name: '扩展指令面板', x: 636, y: 188, w: 600, h: 'hug', padding: 16, gap: 10, fill: C.surface, stroke: C.border, radius: 'radius/md' });
// 日志保存(2026-12-17 用户提的:像旧界面那样自动把串口原始数据存到本地,能设要不要自动存、多少存一次)。
// 开关、档位、两个按钮全摆在页签那一行放不下(1280 宽下只剩 324 像素,全摆出来要 430 左右),他在选择题里选了收进这一个弹层。
// on 是"自动保存"开着;关着时档位那一行变淡、下面多一句说明(他定的:关着时后台照样记着、最多留一档,"立即保存"能存下来)。
// 档位的下拉列表不在面板里,画在帧的 overlay 上(mbDrop)。挂在"日志保存"按钮下面,右缘和卡片内容区对齐(按钮右边还有"清空")
const MB_OPTIONS = ['1 MB', '5 MB', '10 MB', '20 MB', '50 MB'];
const savePanel = (o = {}) => {
  const on = o.on !== false;
  return Col([
    Row([T('保存串口日志', { bold: true, name: '标题', grow: 1 }), IconButton('x', { size: 16, w: 28, h: 28, fill: null, stroke: null, name: '关闭' })], { name: '头', w: 'fill', gap: 8, crossAlign: 'center' }),
    Row([T('自动保存', { name: '标签/自动保存', grow: 1 }), L.Switch(on)], { name: '自动保存', w: 'fill', gap: 12, crossAlign: 'center' }),
    Row([T('每'), Select(o.mb || '10 MB', Object.assign({ w: 104, name: '档位' }, o.dropOpen ? { open: true } : {})), T('保存一次')], {
      name: '档位行', w: 'fill', gap: 8, crossAlign: 'center', opacity: on ? undefined : 0.45 }),
    on ? null : T('关着时后台照样记着最近的一档，点"立即保存"能存下来', { style: 'caption', color: C.sub, name: '说明/关着' }),
    Row([{ type: 'rect', name: '线', w: 'fill', h: 1, fill: C.border }], { name: '分隔线', w: 'fill', h: 1 }),
    Col([
      T('已保存 3 个文件，共 28.4 MB', { style: 'caption', color: C.sub, name: '信息/已保存' }),
      T('history\\serial_log_2026-12-02_143205.txt', { style: 'caption', mono: true, color: C.sub, name: '信息/最近一个' }),
    ], { name: '信息', w: 'fill', gap: 2 }),
    // "立即保存"不做主色:这一页的主操作是"发送"(一页只有一个)
    Row([Button('打开本地保存', { kind: 'ghost', icon: 'folder' }), Button('立即保存', { icon: 'save' })], { name: '底部', w: 'fill', gap: 8, align: 'end' }),
  ], { name: '日志保存面板', x: 836, y: 188, w: 400, h: 'hug', padding: 16, gap: 12, fill: C.surface, stroke: C.border, radius: 'radius/md' });
};
// 档位的下拉列表(组件库的下拉列表,不是 Menu:每档 36 高、五档全露出来;选中的那档铺主色浅底、字加粗):挂在档位下拉框下面 4
const mbDrop = (x, y, value) => Col(MB_OPTIONS.map((label) => Row([T(label, { grow: 1, bold: label === value })], {
  name: '项/' + label, w: 'fill', h: 36, padding: [0, 12], crossAlign: 'center', radius: 'radius/sm', fill: label === value ? C.soft : null,
})), { name: '档位下拉', x, y, w: 104, h: 'hug', padding: 4, fill: C.surface, stroke: C.border, radius: 'radius/md' });

// 发送历史(2026-12-18 用户提的,旧界面有、迁到新界面时漏了):发送栏里发出去的每一条都记下来——去重置顶、最多 20 条,
// 存在数据目录的 config/send_history.json(和旧界面一个文件,两边的命令互相认得)。发送栏里手动的、自动发送的那一条、
// 还有"扩展指令"面板里发出去的都记(2026-12-18 他在选择题里定的;我原先推荐的是扩展指令的不记)。
// 点一条 = 填回发送栏(内容、格式、行结束符),不直接发(同旧界面),面板关上;鼠标停在一行上才出现删除;最下面"清空"。
// 面板从"历史"按钮往上弹(发送栏在卡片最下面,下面没地方),左缘和按钮对齐。坐标是预演量的(.debug/figma/measure-serial-1218.js)、
// 推上去之后在 Figma 里核对过(out/check-serial-1218.js)
// [内容, 格式, 行结束符]
const SEND_HISTORY = [
  ['01 03 03 E8 00 02 44 7B', 'HEX', '无'],
  ['AT+VER?', 'ASCII', '无'],
  ['01 06 00 64 00 64 C9 FE', 'HEX', '无'],
  ['01 03 00 00 00 08 44 0C', 'HEX', '无'],
  ['AT+BAUD=9600', 'ASCII', '\\r\\n'],
];
const historyRow = (item, hovered) => Row([
  T(item[0], { style: 'body', mono: true, grow: 1, name: '内容' }),
  T(item[1] + ' / ' + item[2], { style: 'caption', mono: true, color: C.sub, name: '格式/行结束符' }),
  // 删除只在鼠标停在这一行时出现
  hovered ? IconButton('trash', { size: 14, w: 28, h: 28, fill: null, stroke: null, name: '删除' }) : null,
], { name: '历史/' + item[0], w: 'fill', h: 36, padding: [0, 8], gap: 10, crossAlign: 'center', radius: 'radius/sm', fill: hovered ? C.alt : null });
// 示例数据正好 5 条、列表区 5 行高(一行 36、间隔 2),第 2 行画成鼠标停在上面的样子(有删除)。空态也占同样高,面板的高不随有没有历史变(底边才对得齐)
const HISTORY_LIST_H = 5 * 36 + 4 * 2;
const HISTORY_PANEL_X = 284;
const HISTORY_PANEL_Y = 719 - 313; // 面板的底边离发送栏的上缘 8
const historyPanel = (o = {}) => Col([
  Row([T('发送历史', { bold: true, name: '标题', grow: 1 }),
    o.empty ? null : T(SEND_HISTORY.length + ' / 20', { style: 'caption', color: C.sub, name: '条数' }),
    IconButton('x', { size: 16, w: 28, h: 28, fill: null, stroke: null, name: '关闭' })], { name: '头', w: 'fill', gap: 8, crossAlign: 'center' }),
  o.empty
    ? Col([
      T('还没有发送过指令', { style: 'body', color: C.sub, name: '空态/标题' }),
      T('发送栏里发出去的指令都会记在这里', { style: 'caption', color: C.sub, name: '空态/说明' }),
    ], { name: '空态', w: 'fill', h: HISTORY_LIST_H, gap: 6, align: 'center', crossAlign: 'center' })
    : Col(SEND_HISTORY.slice(0, 5).map((item, i) => historyRow(item, i === 1)), { name: '列表', w: 'fill', h: HISTORY_LIST_H, gap: 2, scroll: true }),
  { type: 'rect', name: '分隔线', w: 'fill', h: 1, fill: C.border },
  // 清空不先确认:都是发过的命令,再发一遍就回来了(同旧界面)
  Row([T('点一条填回发送栏，不直接发送', { style: 'caption', color: C.sub, grow: 1, name: '说明' }),
    Button('清空', { kind: 'ghost', size: 'sm', icon: 'eraser' })], { name: '底部', w: 'fill', gap: 8, crossAlign: 'center', opacity: o.empty ? 0.45 : undefined }),
], { name: '发送历史面板', x: HISTORY_PANEL_X, y: HISTORY_PANEL_Y, w: 560, h: 'hug', padding: 16, gap: 10, fill: C.surface, stroke: C.border, radius: 'radius/md' });

function serial() {
  const frame = (name, connected, note, body, overlay) => Page({
    name, note, active: 'serial', connected, tags: Object.assign({}, L.TAGS, { serial: connected ? L.TAGS.serial : OFFLINE }),
    title: '串口连接', subtitle: connected ? 'COM47 · 9600 · 8 数据位 · 无校验 · 1 停止位' : '串口未连接：在右上角选择串口并连接',
    body: [Card({ name: '卡片/串口', h: 'fill', padding: [16, 20, 20, 20], gap: 12, children: body })], overlay,
  });
  const stats = Row([
    Kpi({ label: '发送', value: '1.3 KB', sub: '132 帧' }),
    Kpi({ label: '接收', value: '48.6 KB', sub: '862 帧' }),
    Kpi({ label: '丢包', value: '0 次', sub: '0%', tone: 'success' }),
    Kpi({ label: 'CRC 错误', value: '0 次', sub: '校验失败的帧' }),
  ], { name: '统计', w: 'fill', gap: 16 });
  // 档位下拉列表的位置:面板里档位下拉框(875, 279, 36 高)的下面 4——2026-12-17 推上去之后在 Figma 里量的(out/check-save.js)
  const MB = { x: 875, y: 319 };
  return spec('P03_serial', '03 串口连接', [
    frame('03_串口连接', true, '一整块日志区(浅灰底深色字):页签、时间戳/ASCII-HEX/扩展指令/日志保存/清空在上面一行，发送栏固定在下面。日志区占满剩下的高度。"发送"只在连上以后才是主操作。发送栏(2026-12-18)从左到右："历史"、发送内容、发送格式、行结束符、"自动发送"(开关 + 间隔，默认 1000 ms、最小 100，同旧界面)、"发送"。',
      [serialToolbar('串口原始日志'), terminal(), sendBar(true)]),
    frame('03_串口连接.自动发送', true, '打开"自动发送"(2026-12-18 用户提的，旧界面有、迁到新界面时漏了)：后台立刻发一次发送栏里的内容，之后每隔间隔再发一次，终端里先有一行"自动发送已启动，间隔 N ms"。定时在后台：切到别的页面照发，断开连接时自动停(他在选择题里定的)。开着的时候发送内容、格式、行结束符变淡不能改——想换内容先关掉自动发送；间隔可以随时改，下一轮就按新的算。',
      [serialToolbar('串口原始日志'), terminal(AUTO_LINES), sendBar(true, { auto: true, text: AUTO_CMD })]),
    frame('03_串口连接.发送历史', true, '点发送栏的"历史"(2026-12-18 用户提的，旧界面有、迁到新界面时漏了)：面板从按钮往上弹。发送栏里发出去的每一条都记在这里，最近的在最上、去重、最多 20 条，关掉程序还在。每行是内容 + 发送格式 / 行结束符；点一条 = 填回发送栏(内容、格式、行结束符都跟着变)，不直接发，面板关上；鼠标停在一行上才出现删除；最下面"清空"(不先确认)。发送栏里手动的、自动发送的那一条、还有"扩展指令"面板里发出去的都记(他在选择题里定的)。',
      [serialToolbar('串口原始日志'), terminal(), sendBar(true)], [historyPanel({})]),
    frame('03_串口连接.发送历史.空', true, '还没发送过：列表区一句说明，"清空"变灰。面板的高不变。',
      [serialToolbar('串口原始日志'), terminal(), sendBar(true)], [historyPanel({ empty: true })]),
    frame('03_串口连接.扩展指令', true, '点工具行的"扩展指令"弹出面板(在按钮下面、右缘对齐卡片)：存常用指令。每行最左边是拖动把手，按住上下拖调整顺序；复选框决定这一条按 HEX 还是 ASCII 发；备注用小字排在指令的右边；双击一行可以修改指令和备注；点"发送"发出去、日志里多一条 TX；鼠标停在一行上才出现删除；最多 100 条，多了滚动。输入框里写成"指令 // 备注"回车，备注就一起存下。存在数据目录的 config/ext_commands.json 里，"更改数据目录"时跟着走。(2026-12-18 用户提的：加错了要能改、要能排序、要能加备注；之前只能加和删、存在界面的本机存储里。)',
      [serialToolbar('串口原始日志', true), terminal(), sendBar(true)], [extPanel()]),
    frame('03_串口连接.扩展指令.编辑', true, '双击一行之后(这里双击的是"AT+VER?")：这一行变成浅蓝底，指令、备注各一个输入框(光标在指令里)，右边换成"保存""取消"。回车保存、Esc 取消、点面板别处也算保存；指令清空了不算保存。编辑的时候把手变淡、不能拖；复选框照常能点。',
      [serialToolbar('串口原始日志', true), terminal(), sendBar(true)], [extPanel({ edit: 3 })]),
    frame('03_串口连接.扩展指令.拖动中', true, '按住一行左边的把手上下拖(这里拖着第 4 条"AT+VER?"，往上拖到了第 1 条的位置)：被拖的一行浮在上面——白底、主色边框、跟着鼠标走；其余的行实时让开位置，松手就落在那里并保存(位置没变就不写文件)。拖到列表的顶上或底下时列表自己滚动。',
      [serialToolbar('串口原始日志', true), terminal(), sendBar(true)], [extPanel({ drag: { from: 3, to: 0 } })]),
    frame('03_串口连接.日志保存', true, '点工具行的"日志保存"弹出面板(在按钮下面、右缘对齐卡片,和扩展指令一样)：自动保存的开关、每多少 MB 保存一次、目录里已有几个日志文件、最近一个文件的名字，最下面是"打开本地保存"和"立即保存"。"立即保存"不做主色(这一页的主操作是"发送")。自动保存默认开着、10 MB 一档(同旧界面)。终端里刚写完一个文件时不清空，只多一行"已自动保存：文件名（大小）"(用户定的;旧界面是清空终端)。',
      [serialToolbar('串口原始日志', false, true), terminal(SAVED_LINES), sendBar(true)], [savePanel({})]),
    frame('03_串口连接.日志保存.自动保存关', true, '"自动保存"关着：档位那一行变淡，下面多一句说明。关着只是不自动写文件——后台照样记着、最多留最近的一档，点"立即保存"能存下来(用户定的)。',
      [serialToolbar('串口原始日志', false, true), terminal(), sendBar(true)], [savePanel({ on: false })]),
    frame('03_串口连接.日志保存.档位', true, '档位的下拉列表(组件库的下拉,每档 36 高、五档全露出来)：1 / 5 / 10 / 20 / 50 MB，默认 10 MB(旧界面写死的是 10 MB)。记的是串口线上收发的帧,文件和旧界面一个样子:history\\serial_log_年-月-日_时分秒.txt,一行是"时间  TX/RX  HEX 报文"。',
      [serialToolbar('串口原始日志', false, true), terminal(), sendBar(true)], [savePanel({ dropOpen: true }), mbDrop(MB.x, MB.y, '10 MB')]),
    frame('03_串口连接.通信统计', true, '第三个页签：本次连接的收发统计。发送栏和别的页签一样固定在下面(切到这个页签也能发指令；2026-12-03 对照界面时补上)。',
      [serialToolbar('通信统计'), stats, Col([InfoRow('丢包率', '本次连接里失败的请求 / 总请求，新建连接时清零')], { name: '说明', w: 'fill', padding: 12, fill: C.alt, radius: 'radius/sm' }),
       Col([], { name: '留白', w: 'fill', h: 'fill' }), sendBar(true)]),
    frame('03_串口连接.未连接', false, '没连上：日志区提示先连接，发送和自动发送是灰的("历史"照常能点)；顶栏的连接状态是灰色圆点的「未连接」，按钮变成蓝色的"连接"。',
      [serialToolbar('串口原始日志'), L.Empty('串口未连接：在右上角连接串口后就能收发', { h: 'fill', icon: 'plug' }), sendBar(false)]),
  ]);
}

/* ======== 04 实时监控 ======== */

// 趋势区 2026-12-04 按用户给的需求重做(方案他审过):不同量纲的曲线不再挤在一根纵轴上。
// 默认"分组独立分图":同单位、量程接近的合在一张,两张一行、卡片 200 高(2026-12-15 起这一页整页滚动,图卡全排出来,见下面 monitor 里的说明);
// 另有"叠加"(一张宽图,每个分组一根纵轴,左二右二)和"归一化"(每条曲线按自己的最小～最大折成 0～100%)两种模式。
// 所有图共用同一个时间窗口:悬浮时是同一条准线、一个提示框;滚轮缩放、拖动平移同步到每一张。
// 示例曲线按真实量级编,最后一点就是读数卡上的当前值;颜色 = 参数在采样参数里的序号(和界面一致)
// 2026-12-14 用户又提了两处:工具行最前面加"独立"按钮(每条曲线自己一张图,第四种画法;原来想一条一张只能一条条"移到分组")、
// 最多同时显示的曲线 10 条 → 30 条
const CURVES = {
  pressure: { name: '压力', color: L.CHART[0], amp: 0.004, now: 0.407, text: '0.4070', seed: 11 },
  temperature: { name: '温度', color: L.CHART[1], amp: 1, now: 23.6, text: '23.60', seed: 13 },
  P20: { name: '密度', color: L.CHART[2], amp: 0.004, now: 0.4, text: '0.4000', seed: 15 },
  midu: { name: '密度（kg）', color: L.CHART[3], amp: 0.05, now: 31.918, text: '31.9180', seed: 17 },
  PPM20: { name: '微水PPM20', color: L.CHART[4], amp: 3, now: 486.2, text: '486.2', seed: 19 },
};
// 一条示例曲线:n 个点,最后一点正好是当前值(整条线上下平移过去)
const curve = (key, n) => {
  const c = CURVES[key];
  const v = L.walk(c.seed, n, c.now, c.amp);
  const delta = c.now - v[n - 1];
  return v.map((x) => x + delta);
};
// 默认的四张图:keys 是这张图里的曲线(按采样参数的顺序),range 是纵轴范围,labels 是刻度(上到下)
const GROUPS = [
  { keys: ['pressure', 'P20'], unit: 'MPa', range: [0.395, 0.415], labels: ['0.415', '0.410', '0.405', '0.400', '0.395'] },
  { keys: ['temperature'], unit: '℃', range: [22, 26], labels: ['26', '25', '24', '23', '22'] },
  { keys: ['midu'], unit: 'kg/m3', range: [31.9, 32.1], labels: ['32.10', '32.05', '32.00', '31.95', '31.90'] },
  { keys: ['PPM20'], unit: 'PPM', range: [480, 500], labels: ['500', '495', '490', '485', '480'] },
];
// "缩放"那一帧看的是 20 秒:各图按这 20 秒里的数据重新定的量程
const ZOOM_GROUPS = [
  { keys: ['pressure', 'P20'], unit: 'MPa', range: [0.39, 0.41], labels: ['0.410', '0.405', '0.400', '0.395', '0.390'] },
  { keys: ['temperature'], unit: '℃', range: [21, 24], labels: ['24', '23', '22', '21'] },
  { keys: ['midu'], unit: 'kg/m3', range: [31.85, 32], labels: ['32.00', '31.95', '31.90', '31.85'] },
  { keys: ['PPM20'], unit: 'PPM', range: [480, 495], labels: ['495', '490', '485', '480'] },
];
const X_LABELS = ['14:31:05', '14:31:35', '14:32:05'];
const ZOOM_X = ['14:31:20', '14:31:30', '14:31:40'];
const CARD_W = 469; // (950 - 12) / 2:两列,中间隔 12
const CHART_W = CARD_W - 28; // 图比卡窄两边各 14 的内边距
// 图卡固定 200 高;GRID_H 是一张宽图(叠加 / 归一化)和空图区的高度。
// (2026-12-15 之前这一页不滚动:图区的高度写死,放不下的在图区里滚;现在整页滚动,图区按内容撑开,见 monitor 里的说明)
const GRID_H = 248;
const CARD_H = 200;

// 一张图卡:g 决定曲线和纵轴;n 是点数(60 = 最近 1 分钟,20 = 放大后的 20 秒);o.times 是横轴的三个时刻,o.cursorX 是准线(图里的横坐标)
const trendCard = (g, h, o = {}) => {
  const chartH = h - 48;
  const box = { L: 52, R: CHART_W - 12, Tp: 6, B: chartH - 22 };
  const times = o.times || X_LABELS;
  return L.TrendCard({
    title: g.keys.map((k) => ({ name: CURVES[k].name, color: CURVES[k].color })),
    unit: g.unit,
    values: g.keys.map((k) => CURVES[k].text),
    range: g.range[0] + ' ~ ' + g.range[1],
    w: CARD_W, h,
    chart: {
      series: g.keys.map((k) => ({ color: CURVES[k].color, points: L.toPoints(curve(k, o.n || 60), box, g.range[0], g.range[1]) })),
      yLabels: g.labels,
      xLabels: [{ at: box.L + 40, label: times[0] }, { at: (box.L + box.R) / 2, label: times[1] }, { at: box.R - 40, label: times[2] }],
      ...(o.cursorX == null ? {} : { cursorX: o.cursorX }),
    },
  });
};
// 图卡网格:两张一行,按内容撑开(2026-12-15 起这一页整页滚动,所有图卡都排出来,图区不再自己滚动)
const cardGrid = (cards) => {
  const rows = [];
  for (let i = 0; i < cards.length; i += 2) rows.push(Row(cards.slice(i, i + 2), { name: '图卡行', w: 'fill', gap: 12 }));
  return Col(rows, { name: '图卡网格', w: 'fill', gap: 12 });
};
// 几张图卡(两张一行、每张 cardH 高)排出来这一块有多高:算滚动位置用
const gridH = (cards, cardH) => Math.ceil(cards.length / 2) * cardH + (Math.ceil(cards.length / 2) - 1) * 12;
// 带下拉箭头的次要按钮(字在左、箭头在右);open 是打开时的样子(主色浅底)
const dropButton = (text, open) => Row([T(text, { style: 'caption', bold: true, color: open ? C.primary : C.text }), L.Icon('chevronDown', 14, open ? C.primary : C.sub)], {
  name: '按钮/' + text, h: 32, padding: [0, 12], gap: 6, crossAlign: 'center', radius: 'radius/sm', fill: open ? C.soft : C.alt,
});
// 工具行一行放完(曲线到 30 条也不挤):[独立](每条曲线自己一张图)、模式、曲线(下拉里勾选显隐和分组)、自动量程、
// 时间范围 [下拉]、通讯间隔 [下拉] …… 暂停 / 开始采样、清除
// 两个下拉框前面有名字(2026-12-17 用户提的:"每 1 秒"前面没有文字,别的用户不知道这个下拉框是什么;"1 分钟"同理,
// 他在选择题里选了一起加):灰色小字 + 下拉框,和"自动量程"一种写法。工具行缩放后只剩 50 像素,放不下两个名字,所以下拉框按文字
// 收窄(时间范围 110 → 96,最长的"10 分钟"放得下;通讯间隔还是 110:最长的"每 15 分钟"文字有 64 宽,104 时正好顶到右边的箭头,
// 界面上量过)、"回到最新"挪到了卡头(见 trendArea)。量各种状态下富余的脚本:.debug/electron/diag-toolbar-space.mjs
// "曲线 N"的 N 是显示中的条数(和界面一样);没写 curveCount 就按这一帧画的分组数
// mode 写 'single' 是"独立"开着:按钮是主色浅底,后面三种多曲线的画法变灰、没有选中哪一片
const trendToolbar = (sampling, o = {}) => Row([
  Button('独立', { size: 'sm', active: o.mode === 'single' }),
  Object.assign(Segmented(['分组', '叠加', '归一化'], o.mode || '分组', { h: 28 }), o.mode === 'single' ? { opacity: 0.45 } : {}),
  dropButton('曲线 ' + (o.curveCount || (o.groups || GROUPS).reduce((n, g) => n + g.keys.length, 0)), !!o.curvesOpen),
  Row([L.Switch(o.autoRange !== false), T('自动量程', { style: 'caption', color: C.sub })], { name: '自动量程', gap: 6, crossAlign: 'center' }),
  Row([T('时间范围', { style: 'caption', color: C.sub, name: '标签/时间范围' }), Select('1 分钟', { w: 96, h: 32, name: '时间范围' })], {
    name: '时间范围组', gap: 6, crossAlign: 'center' }),
  // 通讯间隔(2026-12-16 用户提的):和时间范围各管各的——时间范围只管曲线画多长,通讯间隔只管后台多久读一轮
  Row([T('通讯间隔', { style: 'caption', color: C.sub, name: '标签/通讯间隔' }),
    Select('每 1 秒', Object.assign({ w: 110, h: 32, name: '通讯间隔' }, o.intervalOpen ? { open: true } : {}))], {
    name: '通讯间隔组', gap: 6, crossAlign: 'center' }),
  Row([], { name: '撑开', grow: 1, h: 1 }),
  sampling ? Button('暂停', { kind: 'danger', size: 'sm', icon: 'pause' }) : Button('开始采样', { kind: 'primary', size: 'sm', icon: 'play' }),
  Button('清除', { kind: 'secondary', size: 'sm', icon: 'eraser' }),
], { name: '工具行', w: 'fill', h: 32, gap: 8, crossAlign: 'center' });
// 趋势卡:卡头右边跟着最新时写操作提示,缩放、拖动过之后写现在看的窗口和"回到最新"(2026-12-17 从工具行挪到这里:
// 它和窗口说明说的是同一件事;挪走之后工具行才放得下两个下拉框的名字);按内容撑开
const trendArea = (sampling, o) => Card({
  title: '短周期趋势',
  extra: o.zoomed ? [
    T('已缩放：14:31:20 ～ 14:31:40（20 秒）', { style: 'caption', color: C.primary, name: '窗口' }),
    // 主色的字 + 图标、22 高(和标题一样高):卡头在缩放前后不变高,图区不会上下跳。界面里卡头至少 32 高,按钮做的 28
    Row([Icon('skipForward', 14, C.primary), T('回到最新', { style: 'caption', bold: true, color: C.primary })], {
      name: '按钮/回到最新', h: 22, padding: [0, 4], gap: 6, crossAlign: 'center' }),
  ] : [T('滚轮缩放 · 拖动平移 · 双击回到最新', { style: 'caption', color: C.sub, name: '操作提示' })],
  gap: 12,
  children: [trendToolbar(sampling, o), o.body],
});
// 实时点位卡:卡头右边有"收起"(折成只剩卡头,下面的跟着上移) / "展开"
const tiles = (sampling, collapsed, o = {}) => Card({
  title: '实时点位', tag: sampling ? Tag('采集中', 'success') : Tag('未采样'),
  extra: [IconButton(collapsed ? 'chevronDown' : 'chevronUp', { size: 16, w: 28, h: 28, fill: null, stroke: null, name: collapsed ? '展开点位' : '收起点位' })],
  padding: collapsed ? [14, 20, 14, 20] : undefined,
  children: collapsed ? [] : [MetricGrid((o.readings || READINGS).map((r) => (sampling ? Metric(Object.assign({ state: 'ok', at: '14:32:05' }, r)) : Metric(Object.assign({}, r, { value: '--' })))))],
});

// 状态监测(2026-12-15 用户提的需求):参数配置里"状态展示"选了"是"的参数,按读数画灯——是 1 绿灯、是 0 红灯,
// 读数用同色的字再写一遍(颜色永远配文字)。先做成单独的一页,用户看了两版之后定:不单独做页面,夹在实时点位和短周期趋势中间
// 当一栏,这一页改成整页滚动。卡头 = 标题 + 采集中 + 一句汇总(有红灯是红的、列出是哪几个;有没读到或读数不是 0 / 1、但没有红灯
// 是黄的;全是 1 是绿的勾;没采样是灰的虚线圈)+ 收起;下面一行 72 高的小格(StatusTile),四格和点位卡的四列上下对齐,超过四个换行;
// 收起只剩卡头;这台设备没有状态参数时整栏不出现(这四条都是用户定的)。
// 数据就是实时监控那一次采样(离开这一页采样不停),这一栏不另外读串口,也不放"暂停 / 开始采样"(工具行里有)
const AT = '14:32:05';
// 示例:变送器1 上"状态展示"选了"是"的参数。用户举的例子是"预热成功",其余几个是照气体监测仪常见的状态位编的
const STATUS_FOUR = [
  { name: 'preheat_ok', label: '预热成功' }, { name: 'sensor_ready', label: '传感器就绪' },
  { name: 'heater_on', label: '加热器工作' }, { name: 'fan_ok', label: '风机运转' },
];
const STATUS_EIGHT = STATUS_FOUR.concat([
  { name: 'laser_ok', label: '激光器稳定' }, { name: 'purge_ok', label: '吹扫完成' },
  { name: 'chamber_ok', label: '气室正常' }, { name: 'temp_ok', label: '恒温正常' },
]);
// 每一格的状态:states 里写第几个是什么(没写的是读数 1 的绿灯);没在采样时全是"未采样"
const statusStates = (o, sampling) => o.list.map((p, i) => (sampling ? Object.assign({ at: AT }, (o.states && o.states[i]) || { state: 'on', value: '1' }) : { state: 'idle' }));
const statusGrid = (list) => {
  const rows = [];
  for (let i = 0; i < list.length; i += 4) {
    const tiles = list.slice(i, i + 4);
    // 最后一行不满四个:右边用看不见的占位补满,格子还是四列的宽、靠左排(和界面里的四列网格一样)
    const pad = Array.from({ length: 4 - tiles.length }, () => Row([], { name: '占位', w: 'fill', h: 1 }));
    rows.push(Row(tiles.concat(pad), { name: '状态格一行', w: 'fill', gap: 12 }));
  }
  return Col(rows, { name: '状态格', w: 'fill', gap: 12 });
};
// 卡头原来有一句汇总(几个红灯、哪几个;2026-12-15 加的),2026-12-16 用户让去掉:卡头只剩标题、标签和收起箭头,有没有红灯看格子里的灯
// 状态监测那一栏:没有状态参数时是 null(Page 会把 null 过滤掉)
const statusStrip = (o) => {
  const s = o.status;
  if (!s) return null;
  const collapsed = !!o.statusUp;
  const toggle = IconButton(collapsed ? 'chevronDown' : 'chevronUp', { size: 16, w: 28, h: 28, fill: null, stroke: null, name: collapsed ? '展开状态监测' : '收起状态监测' });
  return Card({
    title: '状态监测', tag: o.sampling ? Tag('采集中', 'success') : Tag('未采样'), extra: [toggle],
    padding: collapsed ? [14, 20, 14, 20] : undefined,
    children: collapsed ? [] : [statusGrid(statusStates(s, o.sampling).map((x, i) => L.StatusTile(Object.assign({ label: s.list[i].label }, x))))],
  });
};
// 叠加模式的一张宽图:四个分组各一根纵轴——左边压力/密度(MPa)、密度(kg/m3),右边温度(℃)、微水(PPM);卡头就是图例
const overlayCard = () => {
  const w = 950;
  const h = GRID_H;
  const chartH = h - 48;
  const box = { L: 96, R: w - 28 - 96, Tp: 6, B: chartH - 22 };
  return L.TrendCard({
    title: GROUPS[0].keys.concat(GROUPS[1].keys, GROUPS[2].keys, GROUPS[3].keys).map((k) => ({ name: CURVES[k].name, color: CURVES[k].color })),
    unit: null, values: [],
    range: '每个分组一根纵轴',
    w, h, name: '图卡/叠加',
    chart: {
      left: 96, right: 96,
      series: GROUPS.flatMap((g) => g.keys.map((k) => ({ color: CURVES[k].color, points: L.toPoints(curve(k, 60), box, g.range[0], g.range[1]) }))),
      yLabels: GROUPS[0].labels, yLabelsOuter: GROUPS[2].labels, yLabelsRight: GROUPS[1].labels, yLabelsRightOuter: GROUPS[3].labels,
      xLabels: [{ at: box.L + 40, label: X_LABELS[0] }, { at: (box.L + box.R) / 2, label: X_LABELS[1] }, { at: box.R - 40, label: X_LABELS[2] }],
    },
  });
};
// 归一化模式的一张宽图:每条曲线按自己在窗口里的最小～最大折成 0～100%(各占满整个高度)
const normalizedCard = () => {
  const w = 950;
  const h = GRID_H;
  const chartH = h - 48;
  const box = { L: 52, R: w - 28 - 12, Tp: 6, B: chartH - 22 };
  const keys = GROUPS[0].keys.concat(GROUPS[1].keys, GROUPS[2].keys, GROUPS[3].keys);
  const series = keys.map((k) => {
    const v = curve(k, 60);
    const lo = Math.min(...v);
    const hi = Math.max(...v);
    return { color: CURVES[k].color, points: L.toPoints(v.map((x) => ((x - lo) / (hi - lo)) * 100), box, 0, 100) };
  });
  return L.TrendCard({
    title: keys.map((k) => ({ name: CURVES[k].name, color: CURVES[k].color })),
    unit: null, values: [],
    range: '各按自己的最小 ～ 最大',
    w, h, name: '图卡/归一化',
    chart: {
      series, yLabels: ['100%', '75%', '50%', '25%', '0%'],
      xLabels: [{ at: box.L + 40, label: X_LABELS[0] }, { at: (box.L + box.R) / 2, label: X_LABELS[1] }, { at: box.R - 40, label: X_LABELS[2] }],
    },
  });
};

// "多压力传感器设备"的 8 条曲线(四路压力、四路温度,都画曲线):证明曲线多时工具行还是一行、图卡按单位合并
const MULTI_READINGS = [
  { label: 'MPM3808压力', value: '0.5120', unit: 'Mpa' }, { label: 'MPM3808温度', value: '23.60', unit: '℃' },
  { label: 'snpm602b压力', value: '0.4987', unit: 'Mpa' }, { label: 'snpm602b温度', value: '23.85', unit: '℃' },
  { label: 'cps121压力', value: '0.5031', unit: 'Mpa' }, { label: 'cps121温度', value: '23.41', unit: '℃' },
  { label: 'scce压力', value: '0.4876', unit: 'Mpa' }, { label: 'scce温度', value: '23.72', unit: '℃' },
];
const MULTI_GROUPS = [
  { keys: ['MPM3808压力', 'snpm602b压力', 'cps121压力', 'scce压力'].map((n, i) => ({ name: n, color: L.CHART[i * 2], hide: true })), unit: 'Mpa', range: [0.48, 0.52], labels: ['0.52', '0.51', '0.50', '0.49', '0.48'] },
  { keys: ['MPM3808温度', 'snpm602b温度', 'cps121温度', 'scce温度'].map((n, i) => ({ name: n, color: L.CHART[i * 2 + 1], hide: true })), unit: '℃', range: [23, 24.5], labels: ['24.5', '24.0', '23.5', '23.0'] },
];
// 多路设备的两张图卡:每张 4 条曲线(卡头只写"4 条曲线")
const multiCard = (g, h) => L.TrendCard({
  title: g.keys, unit: g.unit, values: [],
  range: g.range[0] + ' ~ ' + g.range[1],
  w: CARD_W, h,
  chart: {
    series: g.keys.map((c, i) => ({ color: c.color, points: L.toPoints(L.walk(31 + i * 7, 60, g.range[0] + (g.range[1] - g.range[0]) * (0.3 + i * 0.12), (g.range[1] - g.range[0]) * 0.05), { L: 52, R: CHART_W - 12, Tp: 6, B: h - 48 - 22 }, g.range[0], g.range[1]) })),
    yLabels: g.labels,
    xLabels: [{ at: 92, label: X_LABELS[0] }, { at: (52 + CHART_W - 12) / 2, label: X_LABELS[1] }, { at: CHART_W - 52, label: X_LABELS[2] }],
  },
});
// "独立"画法的图卡(多压力传感器设备的八条曲线,每条一张):量程按它自己的读数定——上下各留 2‰,压力 4 位小数、温度 2 位。
// 曲线是几段正弦叠起来的小波动(确定性的,每次生成一样),最后一点正好是读数卡上的当前值;不会跑出量程
const singleCards = () => MULTI_READINGS.map((r, i) => {
  const now = Number(r.value);
  const dec = r.unit === 'Mpa' ? 4 : 2;
  const min = +(now * 0.998).toFixed(dec);
  const max = +(now * 1.002).toFixed(dec);
  const span = max - min;
  const values = Array.from({ length: 60 }, (_, k) => {
    const phase = i * 1.7 + k * 0.42;
    const jitter = (((i * 7919 + k * 104729) % 97) / 97 - 0.5) * 0.08;
    return now + span * (0.16 * Math.sin(phase) + 0.1 * Math.sin(phase * 2.7 + 1.3) + jitter);
  });
  values[values.length - 1] = now;
  return L.TrendCard({
    title: [{ name: r.label, color: L.CHART[i] }], unit: r.unit, values: [r.value], range: min + ' ~ ' + max, w: CARD_W, h: CARD_H,
    chart: {
      series: [{ color: L.CHART[i], points: L.toPoints(values, { L: 52, R: CHART_W - 12, Tp: 6, B: CARD_H - 48 - 22 }, min, max) }],
      yLabels: Array.from({ length: 5 }, (_, k) => (max - (span * k) / 4).toFixed(dec)),
      xLabels: [{ at: 92, label: X_LABELS[0] }, { at: (52 + CHART_W - 12) / 2, label: X_LABELS[1] }, { at: CHART_W - 52, label: X_LABELS[2] }],
    },
  });
});
// "曲线"下拉(从按钮下面展开):第一行说明最多 30 条;中间每条曲线一行(勾选 = 显示),列表最多露出 5 行、多了滚动;最下面一行是全选 / 全不选 / 重新自动分组。
// 浮层的坐标(2026-12-15 照导出图里界面的实际落点改过):下落的框在按钮下面空 4(组件库的做法),左缘和按钮的左缘对齐;
// 挂在图卡"更多"按钮下面的两个右缘和按钮的右缘对齐。加按钮、改宽度之后工具行会挪,浮层的坐标要跟着改
const curveMenu = (x, y) => Col([
  L.Menu([{ kind: 'caption', label: '最多同时显示 30 条曲线' }], { name: '说明', plain: true }),
  L.Menu(MULTI_READINGS.map((r) => ({ kind: 'check', label: r.label + '(' + r.unit + ')', checked: r.label !== 'scce温度', active: r.label === 'cps121温度' })), { name: '曲线列表', plain: true, h: 160, scroll: true }),
  L.Menu([{ kind: 'sep' }, { kind: 'footer', labels: ['全选', '全不选', '重新自动分组'] }], { name: '底部', plain: true }),
], { name: '曲线下拉', x, y, w: 260, h: 'hug', padding: 4, fill: C.surface, stroke: C.border, radius: 'radius/md' });
// 一张图卡的"更多"菜单(从按钮下面展开):量程四选一(固定量程优先于工具行的"自动量程")、移到分组、不显示。
// 高度还是 2026-12-04 定的 209(那时窗口里第一行图卡的按钮下面只剩 220 左右;现在整页能滚动,这些帧画成滚到底,高度没改);
// 设备量程写在"固定量程"的表单里
const cardMenu = (x, y) => L.Menu([
  { kind: 'radio', label: '自动（随数据）', checked: true },
  { kind: 'radio', label: '从零开始' },
  { kind: 'radio', label: '固定量程…' },
  { kind: 'radio', label: '恢复默认' },
  { kind: 'sep' },
  { kind: 'item', label: '移到分组', sub: true },
  { kind: 'item', label: '不显示这张图的曲线', danger: true },
], { name: '图卡菜单', x, y, w: 230 });
// "固定量程"的小表单(挂在"更多"按钮下面,右缘和按钮对齐):最小值、最大值(带单位),留空的那一头还是自动;小字那行是设备量程,只做参考、不改配置
const fixedRangeForm = (x, y) => Col([
  T('固定量程', { bold: true, name: '标题' }),
  Row([T('最小值', { w: 48, color: C.sub }), Input('0.395', { w: 88, mono: true, focus: true, name: '最小值' }), T('最大值', { w: 48, color: C.sub }), Input('0.415', { w: 88, mono: true, name: '最大值' }), T('MPa', { style: 'caption', color: C.sub })], { name: '输入行', w: 'fill', gap: 8, crossAlign: 'center' }),
  T('留空 = 自动 · 设备量程 -1 ～ 1 MPa', { style: 'caption', color: C.sub, name: '说明' }),
  Row([Row([], { name: '撑开', grow: 1, h: 1 }), Button('取消', { size: 'sm' }), Button('应用', { size: 'sm', kind: 'primary' })], { name: '按钮行', w: 'fill', gap: 8, crossAlign: 'center' }),
], { name: '固定量程表单', x, y, w: 362, h: 'hug', padding: 14, gap: 10, fill: C.surface, stroke: C.border, radius: 'radius/md' });
// 联动的悬浮提示:时刻 + 每条可见曲线的值(和读数卡同一个时刻)。坐标照界面的落点(2026-12-15 改):跟着鼠标——右边 12、下面 12,
// 出了看得见的范围就贴着底边;这一帧鼠标停在第一张图图区的上下居中、竖虚线在窗口坐标 509
const trendTooltip = (x, y) => L.Tooltip({
  name: '悬浮提示', x, y, w: 250, title: '14:31:36',
  rows: [
    { color: CURVES.pressure.color, name: '压力', value: '0.4078', unit: 'MPa' },
    { color: CURVES.P20.color, name: '密度', value: '0.4021', unit: 'MPa' },
    { color: CURVES.temperature.color, name: '温度', value: '24.31', unit: '℃' },
    { color: CURVES.midu.color, name: '密度（kg）', value: '31.9740', unit: 'kg/m3' },
    { color: CURVES.PPM20.color, name: '微水PPM20', value: '489.6', unit: 'PPM' },
  ],
});

function monitor() {
  const base = { active: 'monitor', title: '实时监控', subtitle: '变送器1 · 8 个采样点位', actions: [T('设备', { color: C.sub }), Select('变送器1 (slave 1)', { w: 200, name: '监控的设备' })] };
  // 多压力传感器设备那个下拉 221 宽(界面按文字宽度撑开:文字宽 169 + 内边距和箭头 48 + 余量 4;2026-12-15 照界面改,原来 240。预演按字宽估算会说放不下,
  // 照文字宽刚好放下的 217 在 Figma 里会折成两行,所以界面和这里都留了余量)。Figma 和界面用的都是 Noto Sans SC,文字实际 167 宽、放得下,标成有意的
  const multi = { subtitle: '多压力传感器设备 · 8 个采样点位', actions: [T('设备', { color: C.sub }), Select('多压力传感器设备 (slave 1)', { w: 221, overflow: true, name: '监控的设备' })] };
  // 2026-12-15 起这一页页头固定、内容整页上下滚动(用户定的:中间加了"状态监测"一栏,一屏放不下):卡片按内容撑开,图卡全排出来。
  // scroll 是这一帧画成滚上去多少:'top' 滚到顶;'bottom' 滚到底;'trend' 滚到趋势卡的卡头贴着页头(滚不到那么多就滚到底)。
  // 各块的高度照导出图里量到的算:Figma 里比预演各多一点(带图标按钮的卡头 30、只有文字的 24、读数小格 98;预演算的是 28 / 22 / 96,
  // 照预演的算滚到底会差 10 像素);内容视口 654 高,滚到底 = 内容总高 − 654
  const VIEW_H = 654;
  const OLD_TREND_TOP = 430; // 整页滚动之前趋势卡在导出图里的 y(滚到顶、没有状态监测那一栏);浮层的坐标是照它定的
  const rowsOf = (n, perRow) => Math.ceil(n / perRow);
  const tilesH = (o) => {
    const rows = rowsOf((o.readings || READINGS).length, 4);
    return o.tilesUp ? 58 : 76 + rows * 98 + (rows - 1) * 12;
  };
  const stripH = (o) => (!o.status ? 0 : o.statusUp ? 58 : 76 + rowsOf(o.status.list.length, 4) * 84 - 12);
  const trendTop = (o) => tilesH(o) + 16 + (o.status ? stripH(o) + 16 : 0);
  const scrollTop = (o) => {
    if (o.scroll === 'top') return 0;
    const bottom = Math.max(0, trendTop(o) + 114 + o.trend.gridH + 16 - VIEW_H);
    return o.scroll === 'trend' ? Math.min(bottom, trendTop(o)) : bottom;
  };
  // 浮层挂在帧的绝对坐标上:趋势卡比 OLD_TREND_TOP 挪了多少,浮层跟着挪多少
  const shift = (o) => 130 + trendTop(o) - scrollTop(o) - OLD_TREND_TOP;
  // overlay 是浮在这一帧上面的东西(下拉、菜单、提示框),节点里带着绝对坐标
  // 采集中的帧(默认)侧栏"实时监控"是绿色的"采集中";没在采样的那一帧自己传 tags。
  // 一帧的 body:实时点位卡 → 状态监测(没有状态参数就不画)→ 趋势卡
  const page = (name, note, o, overlay) => Page(Object.assign(
    {}, base, { name, note, connected: true, tags: L.TAGS_SAMPLING, fixedHead: true, scrollTop: scrollTop(o),
      body: [tiles(o.sampling, o.tilesUp, { readings: o.readings }), statusStrip(o), trendArea(o.sampling, o.trend)] },
    o.view || {}, overlay ? { overlay } : {}));
  // 分组分图的图区(gridH 是这一块的高,算滚动位置用);o 里的 zoomed / cursorX / groups / n / times 原样带给图卡和工具行
  const grouped = (o) => Object.assign({ body: cardGrid((o.groups || GROUPS).map((g) => trendCard(g, CARD_H, o))), gridH: gridH(o.groups || GROUPS, CARD_H) }, o);
  const emptyTrend = Col([T('点了「开始采样」后，这里画出最近一段时间的曲线', { style: 'body', color: C.sub, align: 'center' })], { name: '空图区', w: 'fill', h: GRID_H, align: 'center', crossAlign: 'center' });
  const RED = { list: STATUS_FOUR, states: { 0: { state: 'off', value: '0' } } };
  const GOOD = { list: STATUS_FOUR };
  const top = { scroll: 'top' };
  const bottom = { scroll: 'bottom' };
  const wide = (mode, body) => Object.assign({}, bottom, { sampling: true, status: GOOD, trend: { mode, body, gridH: GRID_H } });
  const link = Object.assign({}, bottom, { sampling: true, status: GOOD, trend: grouped({ cursorX: 210 }) });
  const cardSetup = Object.assign({}, bottom, { sampling: true, status: GOOD, trend: grouped({}) });
  const curves = { sampling: true, readings: MULTI_READINGS, view: multi, trend: { body: cardGrid(MULTI_GROUPS.map((g) => multiCard(g, CARD_H))), gridH: gridH(MULTI_GROUPS, CARD_H), curveCount: 7, curvesOpen: true } };
  const single = { sampling: true, readings: MULTI_READINGS, view: multi, scroll: 'trend', trend: { body: cardGrid(singleCards()), gridH: gridH(MULTI_READINGS, CARD_H), mode: 'single', curveCount: 8 } };
  const PAGE_NOTE = '这一页 2026-12-15 起页头固定、内容整页上下滚动(用户定的):实时点位 → 状态监测 → 短周期趋势,卡片按内容撑开,一屏放不下。';
  const POLL_INTERVALS = ['每 1 秒', '每 2 秒', '每 5 秒', '每 10 秒', '每 30 秒', '每 1 分钟', '每 5 分钟', '每 15 分钟'];
  const interval = Object.assign({}, top, { sampling: true, status: RED, trend: grouped({}) });
  // "通讯间隔"的下拉列表展开的样子(组件库的下拉列表,不是 Menu 那种菜单;2026-12-16 照界面截图改的):和下拉框一样 110 宽,
  // 每档 36 高、八档全露出来(288 + 上下各 4 = 296,不用滚),选中的那一档铺主色浅底、字加粗;文字离列表左缘 12
  const pollIntervalDrop = (x, y) => Col(POLL_INTERVALS.map((label, i) => Row([T(label, { grow: 1, bold: i === 0 })], {
    name: '项/' + label, w: 'fill', h: 36, padding: [0, 12], crossAlign: 'center', radius: 'radius/sm', fill: i === 0 ? C.soft : null,
  })), { name: '通讯间隔下拉', x, y, w: 110, h: 'hug', padding: 4, fill: C.surface, stroke: C.border, radius: 'radius/md' });
  // 挂在那个下拉框的上面(下面放不下,组件库把它翻到了上面):左缘对齐、列表的底边离框的上缘 4。
  // 2026-12-17 两个下拉框前面加了名字:时间范围组宽了 40、通讯间隔的名字 54,下拉框从 815 挪到 909(推上去之后再核一遍);
  // 列表 296 + 上下边线 2 = 298 高 → 643 − 4 − 298
  const INTERVAL_X = 909; const INTERVAL_Y = 341;
  return spec('P04_monitor', '04 实时监控', [
    page('04_实时监控', '采集中(2026-12-15 起切到别的页面采样不停,导航栏"实时监控"是绿色的"采集中")。' + PAGE_NOTE + '第一屏只露出来第一行图卡的上半截,往下滚看全部(见"滚动"那一帧)。默认的分组分图:同单位、量程接近的合在一张,两张一行、各 200 高、各有一根纵轴。状态监测:参数配置里"状态展示"选了"是"的参数,一个一格——读数是 1 绿灯、是 0 红灯,读数用同色的字再写一遍;卡头只有标题、标签和右边的收起箭头(原来有一句汇总,2026-12-16 用户让去掉了);右边的箭头能把它收起。这台设备没有状态参数时整栏不出现。',
      Object.assign({}, top, { sampling: true, status: RED, trend: grouped({}) })),
    page('04_实时监控.滚动', '往下滚到底:' + PAGE_NOTE + '实时点位卡滚出视野,状态监测只露出下面一行格子,两行图卡都看得见。图卡全排出来、图区不再自己滚动(曲线多时页面更长)。',
      Object.assign({}, bottom, { sampling: true, status: RED, trend: grouped({}) })),
    page('04_实时监控.状态监测收起', '点了卡头右边的箭头:状态监测只剩卡头一行(58 高)——标题、采集中、展开箭头(2026-12-16 起卡头没有那句汇总了,收起时看不到有没有红灯)。',
      Object.assign({}, top, { sampling: true, status: RED, statusUp: true, trend: grouped({}) })),
    page('04_实时监控.状态监测两行', '状态参数超过四个:一行四个、多的换行(这台设备八个,两行;第二行里有一个红灯、一个读取失败)。有没有红灯看格子里的灯。',
      Object.assign({}, top, { sampling: true, status: { list: STATUS_EIGHT, states: { 4: { state: 'off', value: '0' }, 6: { state: 'fail', error: '读取失败：超时' } } }, trend: grouped({}) })),
    page('04_实时监控.状态读取失败', '采样中读数不对的两种:某一轮没读到是红的叉圈、写"读取失败"和原因(和实时点位的读数卡一个做法);读数不是 0 / 1(比如 2,或者设备回的 NaN)是黄灯、读数照实写,不算读取失败(用户定的)。',
      Object.assign({}, top, { sampling: true, status: { list: STATUS_FOUR, states: { 1: { state: 'fail', error: '读取失败：超时' }, 2: { state: 'odd', value: '2' } } }, trend: grouped({}) })),
    page('04_实时监控.点位卡收起', '点位卡收成只剩卡头(用户 2026-12-04 定的):状态监测和趋势跟着上移;两行图卡要看全再往下滚。工具行一行放完。',
      Object.assign({}, top, { sampling: true, tilesUp: true, status: GOOD, trend: grouped({}) })),
    page('04_实时监控.通讯间隔', '"通讯间隔"的下拉(2026-12-16 用户提的:原来每一档时间范围绑着一个通讯间隔——选 1 小时就 10 秒读一轮;现在和时间范围各管各的):每 1 / 2 / 5 / 10 / 30 秒、每 1 / 5 / 15 分钟,默认每 1 秒,记在本机(不分设备)。采样中改了下一轮就生效,不动曲线;历史库照旧每轮存一条。下拉框前面写着"通讯间隔"(2026-12-17 用户提的:光一个"每 1 秒",别的用户不知道这个下拉框是什么;"1 分钟"同理,时间范围前面也加了名字,两个下拉框按文字收窄)。下拉框下面放不下,组件库把它翻到了上面;八档全露出来,不用滚。',
      Object.assign({}, interval, { trend: grouped({ intervalOpen: true }) }), [pollIntervalDrop(INTERVAL_X, INTERVAL_Y)]),
    page('04_实时监控.联动', '鼠标停在任意一张图上:所有图同一条竖虚线(同一个时刻),旁边只有一个提示框,列出这一刻每条曲线的值和单位。这一帧画成滚到底的样子。',
      link, [trendTooltip(521, 651 + shift(link))]),
    page('04_实时监控.曲线选择', '"曲线"下拉(换成 8 条曲线的设备):每条一行,勾上 = 显示;列表最多露出 5 行、多了滚动;最下面一行是全选 / 全不选 / 重新自动分组。同单位的 4 路压力合在一张图里。曲线再多工具行也还是一行。按钮上的数字是显示中的条数(勾掉一条就是 7)。这台设备没有"状态展示"是"是"的参数,所以没有状态监测这一栏,页面也不用滚。',
      curves, [curveMenu(514, 515 + shift(curves))]),
    page('04_实时监控.图表设置', '一张图卡的"更多"菜单:量程四选一(自动 / 从零开始 / 固定量程 / 恢复默认,固定量程优先于工具行的"自动量程")、移到分组、不显示这张图的曲线(一张图里可能有几条曲线,这一项一次隐藏整张图的)。画成滚到底的样子。',
      cardSetup, [cardMenu(509, 570 + shift(cardSetup))]),
    page('04_实时监控.固定量程', '点了"固定量程…":挂在"更多"按钮下面的小表单——最小值、最大值(带单位),留空的那一头还是自动;小字是设备量程,只做参考、不改参数配置。应用后这张图不再跟着数据伸缩。画成滚到底的样子。',
      cardSetup, [fixedRangeForm(377, 570 + shift(cardSetup))]),
    page('04_实时监控.叠加', '多 Y 轴叠加模式:一张宽图,每个分组一根纵轴(左边压力/密度 MPa、密度 kg/m3,右边温度 ℃、微水 PPM),卡头就是图例。分组超过四个时,多出来的分组照自己的量程画、不显示刻度。画成滚到底的样子(只露出来点位卡的第二行)。',
      wide('叠加', overlayCard())),
    page('04_实时监控.归一化', '归一化模式:一张宽图,每条曲线按自己在窗口内的最小～最大折成 0～100%;悬浮提示里显示的是真实值。画成滚到底的样子。',
      wide('归一化', normalizedCard())),
    page('04_实时监控.独立', '"独立"画法(2026-12-14 用户提的):每条曲线自己一张图,不用再一条条"移到分组"。两张一行、各 200 高;每张图的量程按它自己那条曲线定。开着时"独立"按钮是主色浅底,后面三种多曲线的画法变灰;再点一次"独立"、或点那三种里的任意一种就回去。图卡的"更多"菜单里没有"移到分组"(每张已经只有一条)。八张图卡四行,一屏放不下:画成滚到趋势卡的卡头贴着页头。',
      single),
    page('04_实时监控.缩放', '滚轮放大、拖动之后:不再跟着最新,卡头右边写现在看的窗口、旁边是"回到最新"(2026-12-17 从工具行挪过来的;双击图也回去)。所有图的横轴一起缩放、平移。画成滚到底的样子。',
      Object.assign({}, bottom, { sampling: true, status: GOOD, trend: grouped({ groups: ZOOM_GROUPS, n: 20, times: ZOOM_X, zoomed: true }) })),
    page('04_实时监控.未采样', '连上了但没开始采样:读数是 --,状态监测是灰的虚线圈 + "未采样",图区只有一句提示,主操作是"开始采样"。2026-12-15 起离开这一页采样不再停:在别的页面上,导航栏"实时监控"那一项是绿色的"采集中"(这一帧没在采样,还是"8 点");回到这一页,离开那段的曲线接着画。',
      Object.assign({}, top, { sampling: false, status: RED, view: { tags: L.TAGS }, trend: { body: emptyTrend, gridH: GRID_H } })),
    Page(Object.assign({}, base, { name: '04_实时监控.未连接', note: '串口没连:只剩一句提示。', connected: false, tags: Object.assign({}, L.TAGS, { serial: OFFLINE }),
      body: [Card({ title: '实时点位', tag: Tag('未采样'), h: 'fill', children: [L.Empty('串口未连接：在右上角连接串口后，就能开始采样', { h: 'fill', icon: 'plug' })] })] })),
  ]);
}

module.exports = { overview, deviceManage, serial, monitor };
