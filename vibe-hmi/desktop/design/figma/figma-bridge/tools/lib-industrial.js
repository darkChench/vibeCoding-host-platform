'use strict';
// 「工业主题提案」(2026-12-16)的构件:自定义标题栏、纯图标的导航栏、串口工具栏、页头、面板、读数格、状态条、趋势图。
// 只给 page-industrial.js 用。颜色全部走 design/tokens-industrial.json 里的令牌(名字和原来那套保持一致,多了 hover / grid / text-muted),
// 所以 lib.js 里的 Menu、Tooltip、Checkbox、Switch、Segmented 在这套主题下照常能用。字号用这份令牌里新加的 micro(11)/ control(13)/ data(22)/ headline(16)。
const L = require('./lib');
const { T, Icon, Row, Col } = L;

const I = {
  bg: 'color/bg', surface: 'color/surface', panel: 'color/surface/alt', hover: 'color/hover',
  border: 'color/border', divider: 'color/divider', grid: 'color/grid',
  text: 'color/text/primary', sub: 'color/text/secondary', muted: 'color/text/muted',
  primary: 'color/primary', soft: 'color/primary/soft', onPrimary: 'color/on/primary',
  success: 'color/success', warning: 'color/warning', danger: 'color/danger',
};
const CHART = Array.from({ length: 10 }, (_, i) => 'color/chart/' + (i + 1));
const R = 'radius/sm';

// 窗口的尺寸:整扇窗口 1280×836 = 标题栏 36 + 页面区 1280×800(用户定的:窗口加高 36,页面区不变)
const WIN = { w: 1280, h: 836, title: 36, nav: 60, toolbar: 40, head: 40 };
const CONTENT_H = 800 - WIN.toolbar - WIN.head; // 720:页头下面的那一块(含上下各 12 的边距)

// 窗口按钮的图形(24 的视图盒、线宽 2,显示成 14:线 about 1.2 像素);和 Windows 自己的三个记号一个意思,线更细
const GLYPH = {
  min: '<path d="M4 12h16"/>',
  max: '<rect width="14" height="14" x="5" y="5"/>',
  restore: '<path d="M9 6V4h11v11h-2"/><rect width="11" height="11" x="4" y="9"/>',
  close: '<path d="M5 5l14 14"/><path d="M19 5 5 19"/>',
};
const glyph = (name, color) => ({ type: 'icon', name: '图标/' + name, svg: GLYPH[name], size: 14, color: color || I.sub });

const line = (name, w, h) => ({ type: 'rect', name, w, h, fill: I.border });
const vDiv = (h = 18) => line('分隔线', 1, h);
const dot = (color, size = 7) => ({ type: 'rect', name: '圆点', w: size, h: size, radius: size / 2, fill: color });
const spacer = (name) => Row([], { name: name || '撑开', grow: 1, h: 1 });

/* ---------------- 标题栏 ---------------- */

/**
 * 自定义标题栏(替代 Windows 原生的白色标题栏):36 高,和应用主背景同一个底,下面一道分隔线。
 * 左边是软件名称 + 版本 + 工作区名;右边是最小化、最大化 / 还原、关闭(各 46×36)。
 * maximized 画还原的记号;closeHover 画鼠标停在关闭按钮上的样子(红的底、白的叉)
 */
function WinBtn(name, hover) {
  return Row([glyph(name, hover === 'close' ? I.onPrimary : I.sub)], {
    name: '窗口按钮/' + name, w: 46, h: WIN.title, align: 'center', crossAlign: 'center', fill: hover === 'close' ? I.danger : hover ? I.hover : null,
  });
}

function TitleBar(o = {}) {
  const button = (name, hover) => WinBtn(name, hover);
  return Row([
    T(L.PRODUCT_NAME, { style: 'control', bold: true, name: '软件名称' }),
    T('v0.1.0', { style: 'micro', mono: true, color: I.muted, name: '版本' }),
    vDiv(14),
    T(L.WORKSPACE_NAME, { style: 'control', color: I.sub, name: '工作区名' }),
    spacer('拖动区'),
    Row([
      button('min', o.hover === 'min'),
      button(o.maximized ? 'restore' : 'max'),
      button('close', o.closeHover ? 'close' : null),
    ], { name: '窗口按钮', gap: 0 }),
  ], {
    name: '标题栏', w: 'fill', h: WIN.title, padding: [0, 0, 0, 12], gap: 8, crossAlign: 'center',
    fill: I.bg, stroke: I.divider, strokeSides: 'bottom', note: '整条可拖动,双击最大化;右边三个按钮不拖',
  });
}

/* ---------------- 导航栏 ---------------- */

/**
 * 纯图标的导航栏:60 宽。每组之间一道 16 宽的短线;项是 40×40 的可点区域,图标 20。
 * 当前项是低饱和蓝的底 + 主色的图标;平时没有底,鼠标停上去是 hover 色。采样中"实时监控"的右上角一个绿点,
 * 有未确认的报警时"报警记录"的右上角一个黄点(详情写在鼠标停留的提示里)。hover 画某一项停上去的样子
 */
function Nav(o = {}) {
  const item = (it) => {
    const on = o.active === it.id;
    const mark = it.id === 'monitor' && o.sampling ? I.success : it.id === 'alarms' && o.alarms ? I.warning : null;
    return {
      name: '菜单项/' + it.name, layout: 'none', w: 40, h: 40, radius: R, fill: on ? I.soft : o.hover === it.id ? I.hover : null, onClick: it.frame,
      children: [
        Object.assign(Icon(it.icon, 20, on ? I.primary : I.sub), { x: 10, y: 10 }),
        mark ? Object.assign(dot(mark), { x: 29, y: 7, name: '状态点' }) : null,
      ].filter(Boolean),
    };
  };
  const groups = L.MENU.map((g, gi) => [
    gi ? Row([line('分组线', 16, 1)], { name: '分组间隔/' + g.name, w: 'fill', h: 17, align: 'center', crossAlign: 'center' }) : null,
    ...g.items.map(item),
  ]);
  return Col([].concat(...groups), { name: '导航栏', w: WIN.nav, h: 'fill', padding: [8, 10], gap: 4, fill: I.surface, stroke: I.border, strokeSides: 'right' });
}

/** 导航项的鼠标停留提示:名字( + 状态) */
function NavTip(text, status, x, y) {
  return Row([T(text, { style: 'control', name: '名字' }), status ? T(status, { style: 'caption', color: I.sub, name: '状态' }) : null], {
    name: '提示/' + text, x, y, w: 'hug', h: 28, padding: [0, 10], gap: 8, align: 'center', crossAlign: 'center', radius: R, fill: I.panel, stroke: I.border,
  });
}

/* ---------------- 控件 ---------------- */

/**
 * 文字按钮。kind: primary(一页只放一个)| ghost | 不写是次要按钮(面板色的底 + 细边);
 * active 是开关类按钮打开时的样子(主色浅底 + 主色的字)。工具行里 28 高,顶栏里 30 高;给了 w 就等宽(字居中)
 */
function Btn(text, o = {}) {
  const k = o.kind === 'primary'
    ? { fill: I.primary, stroke: null, color: I.onPrimary }
    : o.active
      ? { fill: I.soft, stroke: null, color: I.primary }
      : o.kind === 'ghost'
        ? { fill: null, stroke: null, color: I.sub }
        : { fill: I.panel, stroke: I.border, color: I.text };
  return Row([o.icon ? Icon(o.icon, 14, k.color) : null, T(text, { style: o.style || 'control', bold: o.kind === 'primary' || !!o.active, color: k.color, align: o.w ? 'center' : 'left', grow: o.w ? 1 : undefined })], {
    name: '按钮/' + text, w: o.w, h: o.h || 28, padding: [0, o.w ? 0 : 12], gap: 6, align: 'center', crossAlign: 'center', radius: R, fill: k.fill, stroke: k.stroke,
    ...(o.disabled ? { opacity: 0.45 } : {}),
  });
}

/** 图标按钮:默认 28 见方、16 的图标、没有底;hover 画停上去的样子 */
function IconBtn(icon, o = {}) {
  return Row([Icon(icon, o.size || 16, o.color || I.sub)], {
    name: '图标按钮/' + (o.name || icon), w: o.w || 28, h: o.h || 28, align: 'center', crossAlign: 'center', radius: R, fill: o.hover ? I.hover : null,
  });
}

/**
 * 带名称的下拉框(画的是收起的样子):名称(次要色的小字)+ 值 + 箭头,30 高。输入类的控件用比工具栏更深一层的底(应用的底色)+ 细边,
 * 看得出是"凹进去"的。placeholder 时值是次要色
 */
function Pick(label, value, o = {}) {
  return Row([
    label ? T(label, { style: 'caption', color: I.muted, name: '名称' }) : null,
    T(value, { style: 'control', color: o.placeholder ? I.muted : I.text, name: '值', grow: 1 }),
    Icon('chevronDown', 14, I.sub),
  ], {
    name: '下拉/' + (label ? label + ' ' + value : value), w: o.w, h: o.h || 30, padding: [0, 8], gap: 6, crossAlign: 'center', radius: R, fill: I.bg, stroke: I.border,
    ...(o.focus ? { stroke: I.primary, strokeWeight: 2 } : {}),
  });
}

/** 带箭头的下拉按钮(工具行里"曲线 N"这种,点开是菜单);open 是打开时的样子 */
function Drop(text, o = {}) {
  return Row([T(text, { style: 'control', bold: !!o.open, color: o.open ? I.primary : I.text, name: '文字' }), Icon('chevronDown', 14, o.open ? I.primary : I.sub)], {
    name: '按钮/' + text, w: o.w, h: 28, padding: [0, o.w ? 0 : 10], gap: 6, align: 'center', crossAlign: 'center', radius: R, fill: o.open ? I.soft : I.panel, stroke: o.open ? null : I.border,
  });
}

// 分段选择里选中的那一片:深色时比轨道再亮一档,浅色时是白底(凸出来的感觉)
const SEG_ON = { industrial: 'color/hover', industrialLight: 'color/surface' };

/** 分段选择(工具行里 28 高):轨道是面板色,选中的一片见 SEG_ON、字是主色的 */
function Seg(options, active, o = {}) {
  return Row(options.map((x) => Row([T(x, { style: 'control', bold: x === active, color: x === active ? I.primary : I.sub })], {
    name: '段/' + x, h: o.h || 24, padding: [0, 12], align: 'center', crossAlign: 'center', radius: R, fill: x === active ? SEG_ON : null,
  })), { name: '分段选择', padding: 2, gap: 2, radius: R, fill: I.panel });
}

/** 连接状态:小圆点 + 状态文字,没有底(工具栏里不再是胶囊) */
function Conn(connected) {
  return Row([dot(connected ? I.success : I.muted), T(connected ? '已连接' : '未连接', { style: 'control', bold: true, color: connected ? I.success : I.sub, name: '状态' })], {
    name: '连接状态/' + (connected ? '已连接' : '未连接'), h: 28, padding: [0, 4], gap: 7, crossAlign: 'center',
  });
}

/* ---------------- 外壳 ---------------- */

/**
 * 串口工具栏(标题栏下面那一行,40 高):通信配置(串口、波特率、数据位、校验位、停止位、高级设置)| 连接状态 + 连接 / 断开 …… 时间、主题。
 * 相关的控件挨在一起,两组之间一道竖线;控件一律 30 高(工具行里的按钮也是 30),连接和断开等宽
 */
function SerialToolbar(o = {}) {
  const on = !!o.connected;
  return Row([
    Row([
      Pick('串口', o.port || 'COM47', { w: 128, placeholder: o.port === '' }),
      Pick('波特率', o.baud || '9600', { w: 116 }),
      Pick('数据位', '8', { w: 92 }),
      Pick('校验位', '无', { w: 96 }),
      Pick('停止位', '1', { w: 92 }),
      IconBtn('sliders', { name: '串口高级设置', hover: o.hover === 'advanced' }),
    ], { name: '通信配置', gap: 8, crossAlign: 'center' }),
    vDiv(),
    Row([
      Conn(on),
      on ? Btn('断开', { w: 64, h: 30 }) : Btn('连接', { kind: 'primary', w: 64, h: 30, disabled: o.port === '' }),
    ], { name: '连接状态', gap: 10, crossAlign: 'center' }),
    spacer(),
    T('2026-12-16 14:32:05', { style: 'micro', mono: true, color: I.muted, name: '时间' }),
    IconBtn('moon', { name: '主题', hover: o.hover === 'theme' }),
  ], {
    name: '串口工具栏', w: 'fill', h: WIN.toolbar, padding: [0, 12], gap: 12, crossAlign: 'center',
    fill: I.surface, stroke: I.divider, strokeSides: 'bottom',
  });
}

/** 页头(40 高,一行):页面名 + 一句说明 …… 这一页的控件(实时监控是设备下拉框) */
function PageHead(o = {}) {
  return Row([
    T(o.title, { style: 'headline', name: '页标题' }),
    o.subtitle ? T(o.subtitle, { style: 'caption', color: I.muted, name: '说明' }) : null,
    spacer(),
    ...(o.actions || []),
  ], { name: '页头', w: 'fill', h: WIN.head, padding: [0, 16], gap: 12, crossAlign: 'center' });
}

/**
 * 整扇窗口(1280×836):标题栏 + [导航栏 | 串口工具栏、页头、内容]。根画板不做自动布局,状态帧可以在上面盖浮层(overlay 用绝对坐标)
 */
function Shell(o) {
  return {
    name: o.name, note: o.note, w: WIN.w, h: WIN.h, layout: 'none', fill: I.bg,
    children: [
      Col([
        TitleBar(o.title),
        Row([
          Nav(o.nav),
          Col([SerialToolbar(o.toolbar), PageHead(o.head), o.content], { name: '主区', w: 'fill', h: 'fill' }),
        ], { name: '窗口主体', w: 'fill', h: 'fill' }),
      ], { name: '窗口', x: 0, y: 0, w: WIN.w, h: WIN.h }),
      ...[].concat(o.overlay || []).filter(Boolean),
    ],
  };
}

/** 内容区:页头下面,四周 12(上面 4,页头自己留了余量),几块面板之间隔 8 */
const contentCol = (children) => Col(children, { name: '内容', w: 'fill', h: 'fill', padding: [4, 12, 12, 12], gap: 8 });

/* ---------------- 面板 ---------------- */

/**
 * 面板:面板色的底 + 一道细边 + 6 的圆角。面板头一行(34 高,下面一道分隔线):左边标题组、右边操作;下面是内容。
 * 不像卡片那样留大边距、大圆角——靠 8 的间隔和细边把区域分开
 */
function Panel(o) {
  const hasBody = !!(o.children && o.children.length);
  return Col([
    Row([
      Row([].concat(o.left || []).filter(Boolean), { name: '标题组', gap: 8, crossAlign: 'center' }),
      spacer(),
      o.right && o.right.length ? Row(o.right, { name: '操作', gap: 8, crossAlign: 'center' }) : null,
    ], { name: '面板头', w: 'fill', h: o.headH || 34, padding: [0, 12], gap: 8, crossAlign: 'center', stroke: hasBody ? I.divider : null, strokeSides: 'bottom' }),
    ...(o.children || []).filter(Boolean),
  ], { name: o.name, w: o.w || 'fill', h: o.h, padding: 0, gap: 0, fill: I.surface, stroke: I.border, radius: 'radius/md' });
}

/** 读数格(实时点位):名称 + 单位 / 数值(等宽粗体,22) / 一行小字(时刻,或者读取失败的原因)。76 高;last 是这一行最后一格时不画右边的线 */
function TileCell(r, o = {}) {
  const idle = o.state === 'idle';
  const fail = o.state === 'fail';
  const status = fail
    ? Row([Icon('alert', 12, I.danger), T(r.error || '读取失败：无数据', { style: 'micro', color: I.danger, name: '状态' })], { name: '状态行', w: 'fill', gap: 4, crossAlign: 'center' })
    : T(idle ? '还没有读到数据' : o.at, { style: 'micro', mono: !idle, color: I.muted, name: '状态' });
  return Col([
    Row([T(r.label, { style: 'caption', color: I.sub, name: '名称' }), r.unit ? T(r.unit, { style: 'caption', color: I.muted, name: '单位' }) : null], { name: '名称行', w: 'fill', gap: 6, crossAlign: 'center' }),
    T(idle || fail ? '--' : r.value, { style: 'data', mono: true, name: '数值', color: fail ? I.danger : idle ? I.muted : I.text }),
    status,
  ], {
    name: '读数/' + r.label, w: 'fill', h: 76, padding: [6, 12], gap: 0,
    stroke: o.last ? null : I.divider, strokeSides: 'right',
  });
}

/** 实时点位面板:面板头(标题 + 几个采样参数 + 采集中 / 未采样 …… 更新于、收起),下面一行(或几行)读数格,每行 8 格,格与格之间是细线 */
function TilesPanel(o = {}) {
  const list = o.readings || [];
  const sampling = !!o.sampling;
  const perRow = 8;
  const rows = [];
  for (let i = 0; i < list.length; i += perRow) {
    const cells = list.slice(i, i + perRow);
    const pad = Array.from({ length: perRow - cells.length }, () => Row([], { name: '占位', w: 'fill', h: 1 }));
    // 没采样时每一格都是"还没读到数"(数值是 --),不看 states
    rows.push(Row(cells.map((r, k) => TileCell(r, { state: !sampling ? 'idle' : o.states ? o.states[i + k] : 'ok', at: o.at, last: k === perRow - 1 })).concat(pad), { name: '读数行', w: 'fill' }));
  }
  return Panel({
    name: '实时点位',
    left: [
      T('实时点位', { style: 'control', bold: true, name: '标题' }),
      T(list.length + ' 个采样参数', { style: 'caption', color: I.muted, name: '数量' }),
      sampling ? dot(I.success) : dot(I.muted),
      T(sampling ? '采集中' : '未采样', { style: 'caption', color: sampling ? I.success : I.muted, name: '状态' }),
    ],
    right: [
      sampling ? T('每 1 秒刷新 · 更新于 ' + (o.at || ''), { style: 'caption', color: I.muted, name: '刷新' }) : null,
      IconBtn(o.collapsed ? 'chevronDown' : 'chevronUp', { size: 16, name: o.collapsed ? '展开点位' : '收起点位' }),
    ].filter(Boolean),
    children: o.collapsed ? [] : rows,
  });
}

const STATUS_TONE = { on: I.success, off: I.danger, odd: I.warning, fail: I.danger, idle: I.muted };
/** 一格状态的说法:读数是 1 正常;是 0 写"= 0";读数不是 0 / 1 照实写;这一轮没读到写原因;没采样 */
const statusDesc = (p) => p.state === 'on' ? (p.at || '')
  : p.state === 'off' ? '读数是 0'
    : p.state === 'odd' ? '读数是 ' + p.value + ',不是 0 / 1'
      : p.state === 'fail' ? ('读取失败：' + (p.error || '无数据'))
        : '未采样';

/**
 * 状态监测:默认只是一条 38 高的条——重点信息是异常的个数(红的),其次才是是哪几个、怎么回事;全部正常时是一颗小绿点 + "全部正常"
 * (不铺绿的标签)。open 画展开的样子:下面是一张紧凑的表(状态、显示名、参数名、读数、说明),一行 26 高
 */
function StatusPanel(o = {}) {
  const list = (o.list || []).map((p) => (o.sampling ? p : Object.assign({}, p, { state: 'idle' })));
  const bad = list.filter((p) => p.state !== 'on');
  const sampling = !!o.sampling;
  const summary = !sampling
    ? [T('未采样', { style: 'caption', color: I.muted, name: '汇总' })]
    : bad.length
      ? [dot(I.danger, 8), T('异常 ' + bad.length, { style: 'headline', color: I.danger, name: '异常数' }), T('/ ' + list.length + ' 个状态参数', { style: 'caption', color: I.muted, name: '总数' }),
        vDiv(14), T(bad.map((p) => p.label + (p.state === 'off' ? ' = 0' : p.state === 'odd' ? ' = ' + p.value : ' 读取失败')).join('　'), { style: 'caption', color: I.text, name: '异常项' })]
      : [dot(I.success), T('全部正常', { style: 'control', bold: true, color: I.sub, name: '汇总' }), T(list.length + ' 个状态参数', { style: 'caption', color: I.muted, name: '总数' })];
  const head = { left: [T('状态监测', { style: 'control', bold: true, name: '标题' })].concat(summary), right: [T(o.open ? '收起' : '详情', { style: 'caption', color: I.muted, name: '展开' }), IconBtn(o.open ? 'chevronUp' : 'chevronDown', { size: 16, name: o.open ? '收起状态详情' : '展开状态详情' })] };
  if (!o.open) return Panel({ name: '状态监测', headH: 38, left: head.left, right: head.right });
  const cell = (text, o2) => T(text, { style: o2.style || 'control', mono: o2.mono, bold: o2.bold, color: o2.color || I.text, w: o2.w, align: o2.align, name: o2.name });
  const header = Row([
    Row([line('表头线', 12, 1)], { name: '表头/状态', w: 28, align: 'center', crossAlign: 'center' }),
    cell('显示名', { style: 'caption', color: I.muted, w: 150, name: '表头/显示名' }),
    cell('参数名', { style: 'caption', color: I.muted, w: 150, mono: true, name: '表头/参数名' }),
    cell('读数', { style: 'caption', color: I.muted, w: 72, align: 'right', name: '表头/读数' }),
    cell('说明', { style: 'caption', color: I.muted, grow: 1, name: '表头/说明' }),
  ], { name: '表头', w: 'fill', h: 26, padding: [0, 12], gap: 12, crossAlign: 'center', fill: I.panel });
  const rows = list.map((p, i) => Row([
    p.state === 'idle' ? Row([Icon('circleDashed', 14, I.muted)], { name: '未采样', w: 14, h: 14, align: 'center', crossAlign: 'center' }) : dot(STATUS_TONE[p.state]),
    cell(p.label, { w: 150, name: '显示名' }),
    cell(p.name, { w: 150, mono: true, color: I.muted, style: 'caption', name: '参数名' }),
    cell(p.state === 'idle' || p.state === 'fail' ? '--' : p.value, { w: 72, align: 'right', mono: true, bold: true, color: p.state === 'on' ? I.text : STATUS_TONE[p.state], name: '读数' }),
    cell(statusDesc(p), { style: 'caption', grow: 1, color: p.state === 'on' ? I.muted : STATUS_TONE[p.state], name: '说明' }),
  ], {
    name: '行/' + p.label, w: 'fill', h: 26, padding: [0, 12], gap: 12, crossAlign: 'center',
    fill: p.state === 'off' || p.state === 'fail' ? 'color/danger/soft' : p.state === 'odd' ? 'color/warning/soft' : null,
    stroke: i < list.length - 1 ? I.divider : null, strokeSides: 'bottom',
  }));
  return Panel({ name: '状态监测', headH: 38, left: head.left, right: head.right, children: [header].concat(rows) });
}

/* ---------------- 趋势图 ---------------- */

/**
 * 趋势图:固定大小的画框里一段 svg(坐标轴、网格线、折线)+ 刻度文字。和 lib.js 的 Chart 是一个做法,按工业主题改了:
 * 网格线用更淡的 grid 色、多画几条竖线;刻度 11 号的次要色小字;折线 1.5 宽。series 的坐标是画框里的像素。
 * o: { w, h, left, right, top, bottom, series: [{ color, points }], yLabels, xLabels: [{ at, label }], cursorX, xTicks: [x, …] }
 */
function Chart(o) {
  const w = o.w;
  const h = o.h;
  const Lx = o.left == null ? 56 : o.left;
  const Rr = w - (o.right == null ? 12 : o.right);
  const Tp = o.top == null ? 10 : o.top;
  const B = h - (o.bottom == null ? 24 : o.bottom);
  const marks = [];
  const yTicks = o.yTicks || 5;
  for (let i = 0; i < yTicks; i++) {
    const y = Math.round(Tp + (i / (yTicks - 1)) * (B - Tp)) + 0.5;
    marks.push('<line x1="' + Lx + '" y1="' + y + '" x2="' + Rr + '" y2="' + y + '" stroke="{{hex:color/grid}}" stroke-width="1"/>');
  }
  (o.xTicks || []).forEach((x) => marks.push('<line x1="' + (Math.round(x) + 0.5) + '" y1="' + Tp + '" x2="' + (Math.round(x) + 0.5) + '" y2="' + B + '" stroke="{{hex:color/grid}}" stroke-width="1"/>'));
  // 两根坐标轴(比网格线深一档)
  marks.push('<line x1="' + (Lx - 0.5) + '" y1="' + Tp + '" x2="' + (Lx - 0.5) + '" y2="' + B + '" stroke="{{hex:color/border}}" stroke-width="1"/>');
  marks.push('<line x1="' + Lx + '" y1="' + (B + 0.5) + '" x2="' + Rr + '" y2="' + (B + 0.5) + '" stroke="{{hex:color/border}}" stroke-width="1"/>');
  (o.series || []).forEach((s) => {
    marks.push('<polyline points="' + s.points.map((p) => p[0] + ',' + Math.round(p[1] * 10) / 10).join(' ') + '" fill="none" stroke="{{hex:' + (s.color || CHART[0]) + '}}" stroke-width="1.5" stroke-linejoin="round"/>');
  });
  if (o.cursorX != null) marks.push('<line x1="' + Math.round(o.cursorX) + '" y1="' + Tp + '" x2="' + Math.round(o.cursorX) + '" y2="' + B + '" stroke="{{hex:color/text/secondary}}" stroke-width="1" stroke-dasharray="3 3"/>');
  const kids = [{ type: 'svg', name: '曲线', svg: marks.join(''), w, h }];
  (o.yLabels || []).forEach((label, i) => {
    const y = Tp + (i / (Math.max(o.yLabels.length, 2) - 1)) * (B - Tp);
    kids.push(T(label, { style: 'micro', color: I.muted, mono: true, w: Lx - 10, x: 0, y: Math.round(y - 8), align: 'right', name: '刻度/纵' }));
  });
  (o.xLabels || []).forEach((label) => {
    kids.push(T(label.label, { style: 'micro', color: I.muted, mono: true, w: 64, x: Math.round(label.at - 32), y: B + 6, align: 'center', name: '刻度/横' }));
  });
  return { name: '图表', layout: 'none', w, h, clip: false, children: kids };
}

module.exports = {
  I, CHART, R, WIN, CONTENT_H, WinBtn, TitleBar, Nav, NavTip, Btn, IconBtn, Pick, Drop, Seg, Conn, SerialToolbar, PageHead, Shell, contentCol,
  Panel, TilesPanel, StatusPanel, statusDesc, Chart, dot, line, vDiv, spacer,
};
