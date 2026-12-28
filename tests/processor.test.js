/**
 * 自动化单元测试 (tests/processor.test.js)
 * 运行方式：node tests/processor.test.js
 *
 * 作用：直接验证清洗规则、字段映射、金额精度和数据守恒对账逻辑，
 * 避免“改一个需求弄坏另一个逻辑”。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const OrderProcessor = require('../src/processor.js');

let passedCount = 0;

function runTest(name, fn) {
  try {
    fn();
    passedCount++;
    console.log('[PASS] ' + name);
  } catch (err) {
    console.error('[FAIL] ' + name);
    console.error('       ' + err.message);
    process.exitCode = 1;
  }
}

runTest('1. 金额清洗应支持货币符号、千分位逗号、中文单位，并拦截非法值', function () {
  assert.strictEqual(OrderProcessor.parseAmount('¥119.80'), 119.8);
  assert.strictEqual(OrderProcessor.parseAmount('69.90元'), 69.9);
  assert.strictEqual(OrderProcessor.parseAmount('1,047.00'), 1047);
  assert.strictEqual(OrderProcessor.parseAmount(' ￥158.00 '), 158);
  assert.ok(Number.isNaN(OrderProcessor.parseAmount('待核实')));
  assert.ok(Number.isNaN(OrderProcessor.parseAmount('')));
});

runTest('2. 日期清洗应支持多种常见分隔符并拦截非法日历日期', function () {
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026-12-01 09:15:20'), '2026-12-01');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026/12/2 14:30:00'), '2026-12-02');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026.12.05'), '2026-12-05');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026年12月5日'), '2026-12-05');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026-13-40'), '');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026-02-30'), '');
});

runTest('3. CSV 解析应正确处理带双引号和千分位逗号的单元格', function () {
  const csv = '订单号,金额,备注\nA001,"1,047.00","含逗号,的备注"\n';
  const rows = OrderProcessor.parseCSVText(csv);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[1][1], '1,047.00');
  assert.strictEqual(rows[1][2], '含逗号,的备注');
});

runTest('4. 双平台模拟脏数据合并清洗：数据守恒与人工手算总额完全一致', function () {
  const taobaoText = fs.readFileSync(path.join(__dirname, '../data/sample_taobao.csv'), 'utf8');
  const douyinText = fs.readFileSync(path.join(__dirname, '../data/sample_douyin.csv'), 'utf8');

  const dsTaobao = OrderProcessor.createDatasetFromRows(
    'sample_taobao.csv',
    OrderProcessor.parseCSVText(taobaoText),
    'UTF-8'
  );
  const dsDouyin = OrderProcessor.createDatasetFromRows(
    'sample_douyin.csv',
    OrderProcessor.parseCSVText(douyinText),
    'UTF-8'
  );

  const result = OrderProcessor.processDatasets([dsTaobao, dsDouyin]);

  // 原始行数：淘宝 14 行 + 抖音 12 行 = 26 行
  assert.strictEqual(result.metrics.totalInputRows, 26);

  // 数据守恒对账必须通过
  assert.strictEqual(result.reconciliation.passed, true);
  assert.strictEqual(result.reconciliation.rowConservationPass, true);
  assert.strictEqual(result.reconciliation.amountReconcilePass, true);

  // 分类数量精确核对：
  // 淘宝有效 9 单（14 - 1重复 - 1退款 - 1缺单号 - 1坏金额 - 1测试单）
  // 抖音有效 7 单（12 - 1重复 - 2退款/关闭 - 1坏日期 - 1负金额）
  assert.strictEqual(result.metrics.validOrderCount, 16);
  assert.strictEqual(result.metrics.duplicateCount, 2);
  assert.strictEqual(result.metrics.excludedCount, 4); // 1测试 + 3退款/关闭
  assert.strictEqual(result.metrics.invalidCount, 4);  // 缺单号 + 坏金额 + 坏日期 + 负金额

  // 人工手算总金额核对：
  // 淘宝有效：119.80 + 69.90 + 89.00 + 1047.00 + 59.90 + 118.00 + 39.60 + 178.00 + 98.00 = 1819.20
  // 抖音有效：116.00 + 95.00 + 158.00 + 329.00 + 174.00 + 190.00 + 256.00 = 1318.00
  // 合计 = 3137.20
  assert.strictEqual(result.metrics.validAmount, 3137.2);
  assert.strictEqual(result.reconciliation.channelSumAmount, 3137.2);
  assert.strictEqual(result.reconciliation.categorySumAmount, 3137.2);
});

runTest('5. 关闭去重和退款过滤开关后，规则应实时生效且仍保持数据守恒', function () {
  const taobaoText = fs.readFileSync(path.join(__dirname, '../data/sample_taobao.csv'), 'utf8');
  const dsTaobao = OrderProcessor.createDatasetFromRows(
    'sample_taobao.csv',
    OrderProcessor.parseCSVText(taobaoText),
    'UTF-8'
  );

  const result = OrderProcessor.processDatasets([dsTaobao], {
    deduplicate: false,
    excludeRefunded: false,
    excludeTestOrders: false
  });

  // 仅剩 2 条格式异常（缺单号、坏金额），其余 12 条均进入有效集合
  assert.strictEqual(result.metrics.validOrderCount, 12);
  assert.strictEqual(result.metrics.invalidCount, 2);
  assert.strictEqual(result.reconciliation.passed, true);
});

runTest('6. 跨文件重复订单号（含首尾空格）与浮点数精度累加（0.1 + 0.2）边界测试', function () {
  const ds1 = OrderProcessor.createDatasetFromRows('batch1.csv', [
    ['订单号', '日期', '实付金额', '数量'],
    ['ORD-9001', '2026-12-06', '0.10', '1'],
    ['ORD-9002', '2026-12-06', '0.20', '1']
  ]);
  const ds2 = OrderProcessor.createDatasetFromRows('batch2.csv', [
    ['订单编号', '下单时间', '买家实付', '件数'],
    [' ORD-9001 ', '2026-12-06', '0.10', '1'],
    ['ORD-9003', '2026-12-06', '0', '2件'] // 0元赠品单允许有效
  ]);

  const result = OrderProcessor.processDatasets([ds1, ds2]);
  assert.strictEqual(result.metrics.validOrderCount, 3);
  assert.strictEqual(result.metrics.duplicateCount, 1);
  // 0.1 + 0.2 必须精确等于 0.3，不能出现 0.30000000000000004
  assert.strictEqual(result.metrics.validAmount, 0.3);
  assert.strictEqual(result.reconciliation.passed, true);
});

runTest('7. Excel 序列日期与 Date 对象输入边界测试', function () {
  // Excel 序列号 46023 对应 2026-01-01
  assert.strictEqual(OrderProcessor.parseDateToYMD(46023), '2026-01-01');
  assert.strictEqual(OrderProcessor.parseDateToYMD(new Date('2026-12-28T00:00:00Z')), '2026-12-28');
  assert.strictEqual(OrderProcessor.parseDateToYMD('20261228'), '2026-12-28');
});

runTest('8. CSV 导出应包含 UTF-8 BOM 并正确转义逗号与双引号', function () {
  const csv = OrderProcessor.toCSVString(
    ['订单号', '备注'],
    [['A01', '含逗号,和"双引号"的备注']]
  );
  assert.strictEqual(csv.charCodeAt(0), 0xFEFF);
  assert.ok(csv.indexOf('"含逗号,和""双引号""的备注"') !== -1);
});

if (!process.exitCode) {
  console.log('\n全部 ' + passedCount + ' 项核心与边界测试通过！');
}
