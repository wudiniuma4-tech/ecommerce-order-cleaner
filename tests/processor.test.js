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

runTest('解析带货币符号和千分位的金额，拒绝空值和非数字', function () {
  assert.strictEqual(OrderProcessor.parseAmount('¥119.80'), 119.8);
  assert.strictEqual(OrderProcessor.parseAmount('69.90元'), 69.9);
  assert.strictEqual(OrderProcessor.parseAmount('1,047.00'), 1047);
  assert.strictEqual(OrderProcessor.parseAmount(' ￥158.00 '), 158);
  assert.ok(Number.isNaN(OrderProcessor.parseAmount('待核实')));
  assert.ok(Number.isNaN(OrderProcessor.parseAmount('')));
});

runTest('统一日期格式，拒绝不存在的日期', function () {
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026-12-01 09:15:20'), '2026-12-01');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026/12/2 14:30:00'), '2026-12-02');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026.12.05'), '2026-12-05');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026年12月5日'), '2026-12-05');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026-13-40'), '');
  assert.strictEqual(OrderProcessor.parseDateToYMD('2026-02-30'), '');
});

runTest('保留 CSV 引号内的逗号', function () {
  const csv = '订单号,金额,备注\nA001,"1,047.00","含逗号,的备注"\n';
  const rows = OrderProcessor.parseCSVText(csv);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[1][1], '1,047.00');
  assert.strictEqual(rows[1][2], '含逗号,的备注');
});

runTest('两份样表共 16 笔有效订单，实收 3137.20 元', function () {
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

  assert.strictEqual(result.metrics.totalInputRows, 26);

  assert.strictEqual(result.reconciliation.passed, true);
  assert.strictEqual(result.reconciliation.rowConservationPass, true);
  assert.strictEqual(result.reconciliation.amountReconcilePass, true);

  assert.strictEqual(result.metrics.validOrderCount, 16);
  assert.strictEqual(result.metrics.duplicateCount, 2);
  assert.strictEqual(result.metrics.excludedCount, 4); // 1测试 + 3退款/关闭
  assert.strictEqual(result.metrics.invalidCount, 4);  // 缺单号 + 坏金额 + 坏日期 + 负金额

  // 淘宝 1819.20 元，抖音 1318.00 元。
  assert.strictEqual(result.metrics.validAmount, 3137.2);
  assert.strictEqual(result.reconciliation.channelSumAmount, 3137.2);
  assert.strictEqual(result.reconciliation.categorySumAmount, 3137.2);
});

runTest('关闭过滤规则后仍排除格式错误的记录', function () {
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

runTest('跨文件去重并按分累加', function () {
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
  assert.strictEqual(result.metrics.validAmount, 0.3);
  assert.strictEqual(result.reconciliation.passed, true);
});

runTest('读取 Excel 序号、Date 和八位日期', function () {
  assert.strictEqual(OrderProcessor.parseDateToYMD(46023), '2026-01-01');
  assert.strictEqual(OrderProcessor.parseDateToYMD(new Date('2026-12-28T00:00:00Z')), '2026-12-28');
  assert.strictEqual(OrderProcessor.parseDateToYMD('20261228'), '2026-12-28');
});

runTest('导出 CSV 时写入 BOM 并转义双引号', function () {
  const csv = OrderProcessor.toCSVString(
    ['订单号', '备注'],
    [['A01', '含逗号,和"双引号"的备注']]
  );
  assert.strictEqual(csv.charCodeAt(0), 0xFEFF);
  assert.ok(csv.indexOf('"含逗号,和""双引号""的备注"') !== -1);
});

if (!process.exitCode) {
  console.log(passedCount + ' 项测试通过');
}
