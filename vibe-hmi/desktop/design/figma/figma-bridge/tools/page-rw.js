'use strict';
// 页面规格 15:设备读写(2026-12-22 用户新提的)。他的原话:"还需要再加一个菜单页面'设备读写'……和设备寄存器相比,设备寄存器展示该设备全量
// 寄存器参数,而设备读写仅展示用户关联选择的部分参数……有些参数是开关类型只有 1 和 0,比如循环泵控制开关,所以我希望在'设备读写'页面中,
// 展示和启用离线判定按钮一样的按钮组件,能通过开关控制泵的启停;设备读写页面中的采样和配置参数读写按钮、开关按钮可以动态拖动布局,可以由
// 用户在设备读写页面自由拖动自定义放置。先设计 Figma 原型图"。
// 参数来自参数配置:新增 / 编辑参数的表单里"关联到设备读写"选"是"的出现在这一页,"按钮展示"选"是"的画成开关(和 05 页"启用离线判定"同一种;
// 表单的两个下拉在 pages-b.js 的 06_参数配置 最后一帧)。出设计稿那一步界面没动;2026-12-22 中午他说"可以",界面做完了;页码(15)是暂定的。
// 侧栏和别的页面同一套(lib.js 的 MENU,15 项——原来只给 13、14、15 三页用的那一套,他点头之后挪进去了)。
// 2026-12-25 用户提的、和这一页有关的几件(界面那天先改的,他选的"直接改界面,设计稿随后补";2026-12-28 补进设计稿):
//   卡头"读取全部"后面多了"写入全部"——所有填了内容的写入框一起写,开关卡片不参与,括号里是填了的张数(见"写入全部"四帧);
//   写入成功后写入框不再清空;没有单位的参数读数后面不写"无";一行几张跟着窗口宽度走(至少三张,窗口更宽时每张最宽约 265、
//   自动多放:2048 宽一行六张;1280 宽里还是三张,所以画出来的样子没变)。
const L = require('./lib');
const { C, T, Icon, Row, Col, Tag, Button, Select, Input, Card, Empty, Page } = L;

const spec = (key, section, frames) => ({ page: '页面', section, key, cols: 1, frames });
const sub = (text, o) => T(text, Object.assign({ style: 'caption', color: C.sub }, o || {}));

/* ---- 卡片 ---- */
// 一张卡片 308×124,一行三张(卡片里宽 952:(952 - 2 × 14) ÷ 3 = 308);高 124 = 上下各 14 + 名字 22 + 6 + 数值区和控件 68
// (原来 128:"未连接"那一帧卡头下面多一条提示条,四行放不下,预演报主轴放不下 642 > 640)
const TILE_W = 308;
const TILE_H = 124;
const GAP = 14;
const COLS = 3;
// 网格左上角在画板里的位置(卡片里宽的左缘 285;网格顶 189)。"拖动中"那一帧的浮层用。顶原来照参数配置页的表头写成 193,导出图里一量
// 卡片是从 189 起的,浮层的两个格子比卡片低了 4、上下各露出一道双线(2026-12-22 晚改;改卡片头的高度之后要重量)。
const GRID = { x: 285, y: 189 };

// 示例:变送器1 上关联到设备读写的 11 条(变送器1 的参数见 pages-b.js;"循环泵控制开关"是 06_参数配置.开关参数 那一帧新加的)。
// kind:switch(按钮展示 = 是,画成开关)/ rw(可写的配置参数)/ ro(只读的采样参数)。读到的值:量级照参数配置页和设备寄存器页的示例
const P = (kind, name, unit, val, ph) => ({ kind, name, unit, val, ph });
const TILES = [
  P('switch', '循环泵控制开关', '', '1'),
  P('switch', '继电器', '', '0'),
  P('rw', '采样周期', 'ms', '1000', '整数'),
  P('rw', '设备地址', '', '1', '整数'),
  P('ro', '压力', 'MPa', '0.4070'),
  P('ro', '温度', '℃', '23.60'),
  P('ro', '微水PPM20', 'PPM', '486.20'),
  P('ro', '密度（kg）', 'kg/m3', '31.9180'),
  P('ro', '罐位', 'm', '1.250'),
  P('ro', '流量', 'm3/h', '0.85'),
  P('ro', '硫化氢', 'ppm', '0.0000'),
];

// 一张卡片。o.on 开关的位置(只有 switch 用);o.writing 正在写入;o.result 'ok' 写入成功;o.reason 写入失败的原因(开关的换掉时刻那一行,
// 可写的卡片下面多一行红字);o.grip 排版时右上角的把手、卡片描主色的边;o.dim 这时不能操作(开关和"写入"变灰);
// o.disabled 串口没连上:当前值是 --、开关和"写入"都是灰的
const tile = (p, o = {}) => {
  const off = !!o.disabled;
  const dim = off || !!o.dim || !!o.writing;
  // 开关的位置:正在写入时是要写进去的那个;没专门给就看读到的值(1 是开)
  const on = !!o.writing || (o.on === undefined ? p.val === '1' : !!o.on);
  const value = () => Row([
    T(off ? '--' : (o.val || p.val), { style: 'value', mono: true, color: off ? C.sub : C.text, name: '当前值' }),
    p.unit ? T(p.unit, { style: 'caption', color: C.sub }) : null,
    o.result === 'ok' ? Tag('已写入', 'success') : null,
  ], { name: '数值', w: 'fill', crossAlign: 'end', gap: 6 });
  const body = p.kind === 'switch'
    // 和 05 页"启用离线判定"同一种开关:左边是大字的开 / 关和读到的值、时刻,右边是开关。
    // 开关靠卡片的最右边(两端对齐):用户说挤——原来靠撑开的空格子推,本机预览里它量成 0 宽,开关就贴着"开"字了
    ? Row([
      Col([
        T(o.writing ? '写入中…' : on ? '开' : '关', { style: 'value', color: o.writing ? C.sub : on ? C.primary : C.text, name: '状态' }),
        o.reason
          ? Row([Icon('alert', 12, C.danger), T(o.reason, { style: 'caption', color: C.danger, name: '原因' })], { name: '写入失败的原因', gap: 4, crossAlign: 'center' })
          : T((on ? '1' : '0') + ' · ' + (o.at || '14:30:12'), { style: 'caption', color: C.sub, name: '读到的值' }),
      ], { name: '状态组', gap: 4 }),
      Object.assign(L.Switch(on), { opacity: dim ? 0.45 : 1 }),
    ], { name: '开关行', w: 'fill', h: 68, align: 'spaceBetween', crossAlign: 'center' })
    : Col([
      value(),
      p.kind === 'rw'
        ? Row([
          Input(o.typed || p.ph, { w: 'fill', h: 28, placeholder: !o.typed, name: '写入值', mono: true, focus: o.focus, readonly: off }),
          Button('写入', { size: 'sm', disabled: dim }),
        ], { name: '写入', w: 'fill', crossAlign: 'center', gap: 8 })
        // 只读的采样参数没有写入框:采样开着时(侧栏"实时监控"是"采集中")跟着自动更新
        : Row([Tag('只读', 'default'), sub('跟着采样自动更新')], { name: '只读', w: 'fill', h: 32, crossAlign: 'center', gap: 8 }),
    ], { name: '读写区', w: 'fill', h: 68, gap: 8 });
  return Col([
    // 把手靠右:两端对齐(撑开的空格子预演量成 0 宽,靠它不行)
    Row([T(p.name, { bold: true, name: '名称' }), o.grip ? Icon('grip', 16, C.primary) : null], { name: '卡头', w: 'fill', h: 22, crossAlign: 'center', ...(o.grip ? { align: 'spaceBetween' } : {}) }),
    body,
    o.reason && p.kind !== 'switch'
      ? Row([Icon('alert', 12, C.danger), T(o.reason, { style: 'caption', color: C.danger, name: '原因' })], { name: '写入失败的原因', w: 'fill', h: 22, gap: 6, crossAlign: 'center' })
      : null,
  ], Object.assign({
    name: '卡片/' + p.name, w: TILE_W, h: o.reason && p.kind !== 'switch' ? TILE_H + 28 : TILE_H,
    padding: [14, 16, 14, 16], gap: 6, radius: 'radius/md', fill: C.surface, stroke: C.border,
  }, o.grip ? { stroke: C.primary } : {}));
};

// 空位:排版时才画(细边的空格子);平时那里就是留白
const slot = () => Row([sub('空位')], { name: '空位', w: TILE_W, h: TILE_H, align: 'center', crossAlign: 'center', radius: 'radius/md', stroke: C.border });

const chunk = (list, n) => list.reduce((rows, item, i) => {
  if (i % n === 0) rows.push([]);
  rows[rows.length - 1].push(item);
  return rows;
}, []);

// 网格:一行三张。o.editing 排版时(卡片带把手、描主色的边,最后一行后面的空位画出来);o.of(p, i) 给某一张自己的状态
const grid = (o = {}) => {
  const tiles = TILES.map((p, i) => tile(p, Object.assign({ grip: o.editing, dim: o.editing, disabled: o.disabled, at: o.at }, o.of ? o.of(p, i) : {})));
  const rows = chunk(tiles, COLS);
  if (o.editing) {
    const last = rows[rows.length - 1];
    while (last.length < COLS) last.push(slot());
  }
  return Col(rows.map((r) => Row(r, { name: '一行卡片', w: 'fill', gap: GAP })), { name: '卡片网格', w: 'fill', h: 'hug', gap: GAP });
};

// 卡头右边的"写入全部"(2026-12-25 用户提的):所有填了内容的写入框一起写,开关卡片不参与。括号里是填了内容的张数(o.writeAll);
// 一张都没填、或者串口没连上时是灰的、不带括号。它和"编辑布局"一样是次要按钮(白底细边),"读取全部"仍是这一页唯一的主操作
const writeAllButton = (n, off) => Object.assign(
  Button(n ? '写入全部（' + n + '）' : '写入全部', { size: 'sm', icon: 'upload', disabled: !n || !!off }),
  { fill: C.surface, stroke: C.border },
);

// 轻提示(界面里是窗口顶上居中的一条白底小条,带阴影,离顶 8、44 高;构建器不画投影,设计稿用细边代替——和"拖动中"那一帧同一个约定)。
// tone: ok(绿色的勾)| warn(黄色的叹号)| danger(红色的叉)。挂在帧的 overlay 上:外面一层撑满 1280 宽的透明层负责居中
// (竖排的层里横向居中是 crossAlign——第一遍写成 align,本机渲染里小条贴到了左上角)
const toast = (text, tone) => ({
  name: '轻提示层', layout: 'vertical', x: 0, y: 8, w: 1280, h: 'hug', fill: null, crossAlign: 'center',
  children: [Row([
    Icon(tone === 'ok' ? 'circleCheck' : tone === 'warn' ? 'info' : 'circleX', 16, tone === 'ok' ? C.success : tone === 'warn' ? C.warning : C.danger),
    T(text),
  ], { name: '轻提示', w: 'hug', h: 'hug', padding: [10, 16], gap: 8, crossAlign: 'center', fill: C.surface, stroke: C.border, radius: 'radius/sm' })],
});

const rwCard = (o = {}) => Card({
  title: '参数', tag: Tag(o.count || TILES.length + ' 条', 'primary'), subtitle: o.subtitle || '2 个开关 · 2 个可写 · 7 个只读',
  h: 'fill', gap: 12, padding: [14, 20, 0, 20],
  extra: o.editing
    ? [
      sub('拖动卡片换位置，放到有卡片的格子上就互换'), Button('恢复默认排列', { kind: 'ghost', size: 'sm', icon: 'refresh' }),
      Button('完成', { kind: 'primary', size: 'sm', icon: 'check' }),
    ]
    : [
      sub(o.at ? '更新 ' + o.at : o.disabled ? '串口未连接' : '未读取'),
      Button('编辑布局', { kind: 'secondary', size: 'sm', icon: 'grip' }),
      Button('读取全部', { kind: 'primary', size: 'sm', icon: 'download', disabled: o.disabled }),
      writeAllButton(o.writeAll, o.disabled),
    ],
  children: [o.hint || null, grid(o)],
});

function devRw() {
  const page = (o) => Page(Object.assign({
    active: 'devRw', connected: true, tags: L.TAGS_SAMPLING, 
    title: '设备读写', subtitle: '变送器1 · 关联到设备读写的 11 条参数 · 开关和读写都在这里，卡片可以拖着排',
    actions: [T('设备', { color: C.sub }), Select('变送器1 (slave 1)', { w: 200, name: '设备' })],
  }, o));
  const hint = Row([Icon('info', 14, C.warning), T('串口未连接，读取、写入和开关都不可用。连上串口后点「读取全部」。', { style: 'caption', color: C.warning })], {
    name: '提示', w: 'fill', h: 32, padding: [0, 12], gap: 6, crossAlign: 'center', fill: C.warningSoft, radius: 'radius/sm',
  });
  // "拖动中"的浮层(画板里的绝对坐标):原位留一个浅蓝的空位,鼠标到的那一格描一圈主色,跟着鼠标的卡片浮在上面
  const cell = (c, r, o) => Object.assign(Row([], { name: o.name, w: TILE_W, h: TILE_H, radius: 'radius/md' }), { x: GRID.x + c * (TILE_W + GAP), y: GRID.y + r * (TILE_H + GAP) }, o.extra || {});
  const dragOverlay = [
    cell(0, 0, { name: '原位', extra: { fill: C.soft, stroke: C.primary } }),
    cell(2, 0, { name: '目标格', extra: { stroke: C.primary, strokeWeight: 2 } }),
    Object.assign(tile(TILES[0], { on: true, at: '14:30:12' }), { x: GRID.x + 196, y: GRID.y + 38, stroke: C.primary, strokeWeight: 2, opacity: 0.96, name: '拖动中的卡片' }),
  ];
  return spec('P15_devRw', '15 设备读写', [
    page({
      name: '15_设备读写',
      note: '2026-12-22 用户新提的一页,界面还没做。和「设备寄存器」的区别:那一页是这个型号的全部寄存器(来自寄存器管理系统),这一页只有用户在参数配置里挑出来的几条参数(新增 / 编辑参数时"关联到设备读写"选"是"的)。每条参数一张卡片,一行三张:开关型的("按钮展示"选了"是")是 05 页"启用离线判定"同一种开关——左边是大字的开 / 关和读到的值、时刻,右边是开关,拨一下就往设备写 1 / 0;可写的配置参数(采样周期、设备地址)是大字的当前值 + 写入框 + "写入";只读的采样参数(压力、温度……)只显示当前值,采样开着时跟着自动更新。点开关、点"写入"都不弹框、不确认(沿用国网页和设备寄存器页的规矩),结果写在卡片上(见后面几帧)。卡头:"编辑布局"(进入排版,见下一帧)、"读取全部"(这一页唯一的主操作,把全部卡片读一遍)和"写入全部"(2026-12-25 用户提的:所有填了内容的写入框一起写,开关卡片不参与,括号里是填了的张数——一张都没填时是灰的、不带括号;见后面四帧)。没有单位的参数(设备地址)读数后面不写"无"。一行几张跟着窗口宽度走:至少三张,窗口更宽时每张最宽约 265、自动多放(2048 宽的窗口里一行六张);1280 宽里就是三张,所以这一帧的样子没变。',
      body: [rwCard({ at: '14:30:12' })],
    }),
    page({
      name: '15_设备读写.编辑布局',
      note: '点了"编辑布局":卡片描主色的边、右上角出现拖动的把手,开关和"写入"暂时不能点(免得拖着的时候误操作);空着的格子画出来(细边的空位,这里只有最后一行末尾一个)。按住一张卡片拖到别的格子:空位就放进去,已经有卡片的就两张互换。卡头右边是"恢复默认排列"(回到参数配置里的顺序)和"完成"。排好的位置记在这台设备上(每台设备各排各的),下次进来还是这样。',
      body: [rwCard({ editing: true, subtitle: '排版中 · 开关和写入暂停' })],
    }),
    page({
      name: '15_设备读写.拖动中',
      note: '正在把"循环泵控制开关"往右拖:跟着鼠标的那张卡片浮在上面、描主色的边;它原来的格子留一个浅蓝的空位;鼠标到了哪一格,那一格就描一圈主色(这里是"采样周期"那一格——松手就互换,拖到空位上就是放进去)。',
      body: [rwCard({ editing: true, subtitle: '排版中 · 开关和写入暂停' })],
      overlay: dragOverlay,
    }),
    page({
      name: '15_设备读写.开关写入',
      note: '拨开关之后的两种样子,都在卡片上、不弹框:"循环泵控制开关"刚拨到开——开关先显示成新的位置、变淡,左边写"写入中…",这时不能再拨它;"继电器"写入被设备拒绝——开关弹回原来的位置(关),左边一行红字写明原因(设备回的是 Modbus 异常 04"从机设备故障")。写入成功后自动读一次,左边的开 / 关、读到的值和时刻换成设备回的。',
      body: [rwCard({
        at: '14:32:40',
        of: (p) => p.name === '循环泵控制开关' ? { on: true, writing: true }
          : p.name === '继电器' ? { on: false, reason: '写入失败：Modbus 异常 04' } : {},
      })],
    }),
    page({
      name: '15_设备读写.读写写入',
      note: '写入框的两种样子:"采样周期"写成功了——当前值换成写入后又读回来的 2000,旁边一个绿色的"已写入",写入框里留着刚写的值、不清空(2026-12-25 用户定的:改一下就能再写);"设备地址"被设备拒绝——写入框里也留着刚写的值,卡片下面多一行红字写明原因(设备回的是 Modbus 异常 04"从机设备故障")。两个框里都有内容,所以卡头的"写入全部"带着"（2）"。只读的采样参数(压力、温度……)没有写入框。',
      body: [rwCard({
        at: '14:32:40',
        writeAll: 2,
        of: (p) => p.name === '采样周期' ? { result: 'ok', val: '2000', typed: '2000' }
          : p.name === '设备地址' ? { typed: '2', focus: true, reason: '设备拒绝了这次写入（Modbus 异常 04）' } : {},
      })],
    }),
    // "写入全部"的四种样子(2026-12-25 用户提的;界面 12-25 做完,设计稿 2026-12-28 补):填好 → 已写入 / 中途失败 / 值不合法
    page({
      name: '15_设备读写.写入全部',
      note: '点"写入全部"之前:两个写入框里都填了内容(采样周期 1500、设备地址 2)。卡头的"写入全部"括号里是填了内容的张数——"写入全部（2）":所有填了内容的写入框一起写,开关卡片不参与;一张都没填时它是灰的、不带括号(见第一帧)。写的时候按地址排序,挨着的并成一帧、不挨着的各发一帧,一帧和一帧之间按波特率留够时间;这几张卡片变淡、别的卡片先不能操作。它和"编辑布局"一样是次要按钮,"读取全部"仍是这一页唯一的主操作。',
      body: [rwCard({
        at: '14:32:40',
        writeAll: 2,
        of: (p) => p.name === '采样周期' ? { typed: '1500', focus: true } : p.name === '设备地址' ? { typed: '2' } : {},
      })],
    }),
    page({
      name: '15_设备读写.写入全部.已写入',
      note: '"写入全部"写成了:两张卡片各自换成写入后又读回来的新值、旁边绿色的"已写入";写入框里留着刚写的值、不清空。窗口顶上一条轻提示"已写入 2 条"。',
      body: [rwCard({
        at: '14:33:02',
        writeAll: 2,
        of: (p) => p.name === '采样周期' ? { typed: '1500', result: 'ok', val: '1500' } : p.name === '设备地址' ? { typed: '2', result: 'ok', val: '2' } : {},
      })],
      overlay: [toast('已写入 2 条', 'ok')],
    }),
    page({
      name: '15_设备读写.写入全部.中途失败',
      note: '写到一半被设备拒绝:采样周期写成了(当前值 1600,绿色的"已写入"),设备地址被拒绝——这张卡片下面一行红字写明原因,写入框里留着 3;排在它后面的卡片一张都没写(这里它正好是最后一张),卡片上写着"前面的一条写入失败,这一条没有写"。一帧失败就停、不接着往下写,免得哪些写进去了说不清;窗口顶上红色的轻提示说是哪一张、为什么、后面几条没有写。',
      body: [rwCard({
        at: '14:33:20',
        writeAll: 2,
        of: (p) => p.name === '采样周期' ? { typed: '1600', result: 'ok', val: '1600' } : p.name === '设备地址' ? { typed: '3', reason: '设备拒绝了这次写入（Modbus 异常 04）' } : {},
      })],
      overlay: [toast('「设备地址」没有写进去：设备拒绝了这次写入（Modbus 异常 04：设备故障）', 'danger')],
    }),
    page({
      name: '15_设备读写.写入全部.值不合法',
      note: '填的值不合法(采样周期 9999,超出量程 200 ~ 5000):一条都不发。原因写在那张卡片下面(一行红字),别的卡片不动、读数也没变;窗口顶上黄色的轻提示说是哪几张不能写。开关卡片不参与"写入全部"。',
      body: [rwCard({
        at: '14:32:40',
        writeAll: 2,
        of: (p) => p.name === '采样周期' ? { typed: '9999', focus: true, reason: '超出参数的量程（200 ~ 5000）' } : p.name === '设备地址' ? { typed: '2' } : {},
      })],
      overlay: [toast('采样周期 不能写：一条都没有写，原因写在卡片上', 'warn')],
    }),
    page({
      name: '15_设备读写.未关联',
      subtitle: '变送器2 · 还没有关联到设备读写的参数',
      // 侧栏"实时监控"是当前设备的采样参数个数:变送器2 一条参数都没有,是 0 点
      tags: Object.assign({}, L.TAGS_SAMPLING, { monitor: { text: '0 点' } }),
      actions: [T('设备', { color: C.sub }), Select('变送器2 (slave 1)', { w: 200, name: '设备' })],
      note: '这台设备还没有参数关联到设备读写(2026-12-21 用户定的:设备对应哪份寄存器清单是给设备加型号;这一页的参数则在参数配置里一条一条挑):卡片里是空态,两行小字写明去哪里选,主操作"去参数配置"(跳到 06 页、还是这台设备)。',
      body: [Card({ title: '参数', tag: Tag('0 条'), h: 'fill', children: [Empty('「变送器2」还没有关联到设备读写的参数', { icon: 'sliders', textW: 420, button: Col([
        sub('在参数配置里新增或编辑参数时，把「关联到设备读写」选成「是」，它就会出现在这里。', { w: 580, align: 'center' }),
        sub('只有 0 / 1 两个值的参数（比如循环泵控制开关）再把「按钮展示」选成「是」，在这边就是一个开关。', { w: 580, align: 'center' }),
        Button('去参数配置', { kind: 'primary', icon: 'sliders' }),
      ], { name: '空态操作', gap: 12, crossAlign: 'center' }) })] })],
    }),
    page({
      name: '15_设备读写.未连接',
      note: '串口没连上:卡片和排好的位置照样看得见(参数和布局都记在本机),但"读取全部""写入"和开关都是灰的、当前值是 --,卡头下面一条提示。',
      connected: false,
      body: [rwCard({ disabled: true, hint })],
    }),
  ]);
}

module.exports = { devRw };
