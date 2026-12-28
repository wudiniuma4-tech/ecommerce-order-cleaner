/**
 * 电商订单批量清洗、对账与汇总核心引擎 (src/processor.js)
 *
 * 设计说明（面向有 C 语言基础的同学）：
 * - 整个模块采用“纯函数”思路：输入原始表格文本或二维数组，输出清洗结果、汇总报表、异常清单和运行日志。
 * - 同时兼容浏览器（挂载到 window.OrderProcessor）和 Node.js（module.exports），
 *   因此同一份代码既能在网页里直接跑，也能在命令行用 `node tests/processor.test.js` 做自动化测试。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OrderProcessor = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * 常见电商平台（淘宝/天猫、抖音、拼多多、小红书等）的表头别名词典
   * 作用：不同平台导出的列名不一样，导入时自动匹配到统一的标准字段
   */
  const FIELD_ALIASES = {
    orderId: ['订单号', '订单编号', '主订单编号', '平台订单号', '单号', 'order_id', 'orderid', 'order id'],
    orderDate: ['下单时间', '付款时间', '成交时间', '订单日期', '创建日期', '日期', 'order_date', 'date', 'created_at'],
    channel: ['渠道', '平台', '店铺', '店铺名称', '销售渠道', '来源平台', 'channel', 'platform', 'store'],
    category: ['品类', '商品类目', '类目', '分类', '商品分类', 'category'],
    productName: ['商品名称', '商品标题', '货品名称', 'SKU名称', '商品名', 'product', 'product_name', 'title'],
    quantity: ['数量', '购买数量', '商品数量', '件数', '销量', 'qty', 'quantity', 'count'],
    amount: ['实付金额', '实收金额', '成交金额', '买家实付', '订单金额', '金额', '实付', 'amount', 'paid_amount', 'total'],
    status: ['订单状态', '状态', '交易状态', '售后状态', 'status', 'order_status'],
    remark: ['备注', '运营备注', '卖家备注', '买家留言', 'remark', 'note']
  };

  /**
   * 标准字段中文名定义（用于前端字段映射下拉框和导出表头）
   */
  const FIELD_LABELS = {
    orderId: '订单号（必填）',
    orderDate: '下单日期（必填）',
    channel: '销售渠道 / 店铺',
    category: '商品品类',
    productName: '商品名称',
    quantity: '购买数量',
    amount: '实付金额（必填）',
    status: '订单状态',
    remark: '备注'
  };

  /**
   * 识别为“退款/取消/关闭”状态的关键词
   */
  const REFUND_OR_CANCEL_KEYWORDS = [
    '退款', '退货', '已取消', '交易关闭', '已关闭', '作废', '售后完成', 'refund', 'cancel', 'closed'
  ];

  /**
   * 识别为“测试单/刷单”的关键词
   */
  const TEST_ORDER_KEYWORDS = ['测试', 'test', '内部测试', '演示单'];

  /**
   * 默认清洗规则配置
   */
  const DEFAULT_RULES = {
    deduplicate: true,         // 按订单号去重（保留首条，重复项记入异常清单）
    excludeRefunded: true,     // 将退款/取消单从有效成交中分离
    excludeTestOrders: true,   // 过滤包含“测试/test”字样的内部测试单
    trimWhitespace: true       // 清理首尾空格及全角/不可见空白字符
  };

  /**
   * 清理字符串首尾空白与零宽字符
   */
  function cleanText(value, shouldTrim) {
    if (value === null || value === undefined) return '';
    let str = String(value).replace(/[\u200B-\u200D\uFEFF]/g, '');
    if (shouldTrim) {
      str = str.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
    }
    return str;
  }

  /**
   * RFC-4180 兼容的 CSV 解析器
   * 支持：双引号包裹、字段内逗号、双引号转义 ("")、CRLF/LF 换行、自动识别逗号或制表符分隔
   */
  function parseCSVText(text) {
    if (!text || typeof text !== 'string') return [];

    // 去除 UTF-8 BOM 头
    const normalized = text.replace(/^\uFEFF/, '');
    if (!normalized.trim()) return [];

    // 检测第一行分隔符（逗号 vs 制表符）
    const firstLine = normalized.split(/\r?\n/, 1)[0] || '';
    const commaCount = (firstLine.match(/,/g) || []).length;
    const tabCount = (firstLine.match(/\t/g) || []).length;
    const delimiter = tabCount > commaCount ? '\t' : ',';

    const rows = [];
    let currentRow = [];
    let currentField = '';
    let inQuotes = false;

    for (let i = 0; i < normalized.length; i++) {
      const ch = normalized[i];
      const next = normalized[i + 1];

      if (inQuotes) {
        if (ch === '"' && next === '"') {
          currentField += '"';
          i++; // 跳过转义的第二个引号
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          currentField += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === delimiter) {
          currentRow.push(currentField);
          currentField = '';
        } else if (ch === '\r' && next === '\n') {
          currentRow.push(currentField);
          rows.push(currentRow);
          currentRow = [];
          currentField = '';
          i++;
        } else if (ch === '\n' || ch === '\r') {
          currentRow.push(currentField);
          rows.push(currentRow);
          currentRow = [];
          currentField = '';
        } else {
          currentField += ch;
        }
      }
    }

    // 补上最后一行
    if (currentField.length > 0 || currentRow.length > 0) {
      currentRow.push(currentField);
      rows.push(currentRow);
    }

    // 过滤全空行
    return rows.filter(function (row) {
      return row.some(function (cell) {
        return cleanText(cell, true) !== '';
      });
    });
  }

  /**
   * 自动根据表头数组推断标准字段映射
   * @param {string[]} headers 表头列表
   * @returns {Object} 例如 { orderId: '订单编号', amount: '买家实付', ... }
   */
  function detectColumnMapping(headers) {
    const mapping = {};
    const cleanedHeaders = (headers || []).map(function (h) {
      return cleanText(h, true);
    });

    Object.keys(FIELD_ALIASES).forEach(function (fieldKey) {
      const aliases = FIELD_ALIASES[fieldKey];
      // 优先精确匹配（忽略大小写）
      let matched = cleanedHeaders.find(function (header) {
        const lower = header.toLowerCase();
        return aliases.some(function (alias) {
          return lower === alias.toLowerCase();
        });
      });

      // 其次模糊包含匹配
      if (!matched) {
        matched = cleanedHeaders.find(function (header) {
          const lower = header.toLowerCase();
          return aliases.some(function (alias) {
            return lower.indexOf(alias.toLowerCase()) !== -1;
          });
        });
      }

      mapping[fieldKey] = matched || '';
    });

    return mapping;
  }

  /**
   * 金额清洗：支持 ¥ / ￥ / $ / 元 / 千分位逗号 / 前后空格
   * 例如 "¥1,299.50元" -> 1299.5；无法解析则返回 NaN
   */
  function parseAmount(rawValue) {
    if (typeof rawValue === 'number') {
      return Number.isFinite(rawValue) ? rawValue : NaN;
    }
    const text = cleanText(rawValue, true);
    if (!text) return NaN;
    const stripped = text
      .replace(/[¥￥$,，\s]/g, '')
      .replace(/(元|RMB|CNY)$/i, '');
    if (!/^-?\d+(\.\d+)?$/.test(stripped)) {
      return NaN;
    }
    return Number(stripped);
  }

  /**
   * 数量清洗：支持 "2件"、"3" 等格式；空值默认按 1 处理（并在调用方记录），非法负值/非数字返回 NaN
   */
  function parseQuantity(rawValue) {
    if (typeof rawValue === 'number') {
      return Number.isInteger(rawValue) ? rawValue : Math.round(rawValue);
    }
    const text = cleanText(rawValue, true);
    if (!text) return 1;
    const stripped = text.replace(/(件|个|份|套|盒|台)$/g, '').trim();
    if (!/^-?\d+(\.0+)?$/.test(stripped)) {
      return NaN;
    }
    return parseInt(stripped, 10);
  }

  /**
   * 日期清洗：支持 YYYY-MM-DD、YYYY/MM/DD、YYYY.MM.DD、带时分秒时间戳、以及 Excel 序列日期
   * 返回标准 "YYYY-MM-DD" 字符串，无法解析返回 ""
   */
  function parseDateToYMD(rawValue) {
    if (rawValue === null || rawValue === undefined || rawValue === '') return '';

    // JavaScript Date 对象（部分 Excel 解析库会直接返回 Date 实例）
    if (rawValue instanceof Date && !isNaN(rawValue.getTime())) {
      return formatDateUTC(rawValue);
    }

    // Excel 序列日期（例如 46020）
    if (typeof rawValue === 'number' && rawValue > 20000 && rawValue < 80000) {
      const utcDays = Math.floor(rawValue - 25569);
      const dt = new Date(utcDays * 86400 * 1000);
      if (!isNaN(dt.getTime())) {
        return formatDateUTC(dt);
      }
    }

    const text = cleanText(rawValue, true);
    if (!text) return '';

    // 常见中文/斜杠/横杠格式：2026-12-05 14:22:00 / 2026/12/5 / 2026.12.05 / 2026年12月5日
    const match = text.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    if (match) {
      const year = parseInt(match[1], 10);
      const month = parseInt(match[2], 10);
      const day = parseInt(match[3], 10);
      if (isValidCalendarDate(year, month, day)) {
        return (
          String(year) +
          '-' +
          String(month).padStart(2, '0') +
          '-' +
          String(day).padStart(2, '0')
        );
      }
      return '';
    }

    // 8位纯数字格式：20261205
    const compact = text.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (compact) {
      const year = parseInt(compact[1], 10);
      const month = parseInt(compact[2], 10);
      const day = parseInt(compact[3], 10);
      if (isValidCalendarDate(year, month, day)) {
        return compact[1] + '-' + compact[2] + '-' + compact[3];
      }
    }

    return '';
  }

  function isValidCalendarDate(year, month, day) {
    if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
      return false;
    }
    const testDate = new Date(Date.UTC(year, month - 1, day));
    return (
      testDate.getUTCFullYear() === year &&
      testDate.getUTCMonth() === month - 1 &&
      testDate.getUTCDate() === day
    );
  }

  function formatDateUTC(dt) {
    return (
      dt.getUTCFullYear() +
      '-' +
      String(dt.getUTCMonth() + 1).padStart(2, '0') +
      '-' +
      String(dt.getUTCDate()).padStart(2, '0')
    );
  }

  /**
   * 金额精度四舍五入（避免 JS 浮点数 0.1 + 0.2 = 0.30000000000000004 问题）
   * 工程做法：内部用“分（整数）”汇总，展示时再转回元
   */
  function toCents(amount) {
    return Math.round(amount * 100);
  }

  function fromCents(cents) {
    return Number((cents / 100).toFixed(2));
  }

  /**
   * 判断是否包含某组关键词（忽略大小写）
   */
  function matchesKeywords(text, keywords) {
    if (!text) return false;
    const lower = text.toLowerCase();
    return keywords.some(function (kw) {
      return lower.indexOf(kw.toLowerCase()) !== -1;
    });
  }

  /**
   * 将二维表格（第一行为表头）转换为带来源信息的标准化数据集对象
   */
  function createDatasetFromRows(fileName, rows, encodingInfo) {
    if (!rows || rows.length === 0) {
      return {
        fileName: fileName,
        encoding: encodingInfo || 'UTF-8',
        headers: [],
        records: [],
        mapping: detectColumnMapping([])
      };
    }

    const headers = rows[0].map(function (h, idx) {
      const cleaned = cleanText(h, true);
      return cleaned || '未命名列_' + (idx + 1);
    });

    const records = [];
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const obj = {};
      let hasAnyValue = false;
      for (let c = 0; c < headers.length; c++) {
        const val = c < row.length ? row[c] : '';
        if (cleanText(val, true) !== '') hasAnyValue = true;
        obj[headers[c]] = val;
      }
      if (hasAnyValue) {
        records.push({
          __sourceFile: fileName,
          __sourceRow: r + 1, // 对应 Excel 里的实际行号（第 1 行为表头）
          raw: obj
        });
      }
    }

    return {
      fileName: fileName,
      encoding: encodingInfo || 'UTF-8',
      headers: headers,
      records: records,
      mapping: detectColumnMapping(headers)
    };
  }

  /**
   * 从文件名猜测默认销售渠道（当表里缺少“渠道”列时兜底）
   */
  function inferChannelFromFileName(fileName) {
    const lower = (fileName || '').toLowerCase();
    if (lower.indexOf('taobao') !== -1 || lower.indexOf('淘宝') !== -1 || lower.indexOf('天猫') !== -1) {
      return '淘宝/天猫';
    }
    if (lower.indexOf('douyin') !== -1 || lower.indexOf('抖音') !== -1) {
      return '抖音小店';
    }
    if (lower.indexOf('pdd') !== -1 || lower.indexOf('拼多多') !== -1) {
      return '拼多多';
    }
    if (lower.indexOf('xhs') !== -1 || lower.indexOf('小红书') !== -1) {
      return '小红书';
    }
    return '未标注渠道';
  }

  /**
   * 核心执行函数：对多个数据集执行映射、清洗、异常拦截、对账校验与多维汇总
   *
   * @param {Array} datasets 由 createDatasetFromRows 生成的数组，每个元素可携带自定义 mapping
   * @param {Object} userRules 清洗规则开关
   */
  function processDatasets(datasets, userRules) {
    const rules = Object.assign({}, DEFAULT_RULES, userRules || {});
    const logs = [];
    const seenOrderIds = new Map();

    const validOrders = [];
    const duplicateOrders = [];
    const excludedOrders = []; // 退款 / 取消 / 测试单
    const invalidOrders = [];  // 脏数据（缺订单号、非法金额、非法日期等）

    let totalInputRows = 0;

    function addLog(level, step, message) {
      logs.push({
        level: level, // 'INFO' | 'WARN' | 'OK' | 'ERROR'
        step: step,
        message: message
      });
    }

    if (!datasets || datasets.length === 0) {
      addLog('WARN', '初始化', '当前没有已导入的数据表。');
    }

    (datasets || []).forEach(function (ds) {
      const mapping = ds.mapping || detectColumnMapping(ds.headers);
      const fallbackChannel = inferChannelFromFileName(ds.fileName);

      addLog(
        'INFO',
        '文件载入',
        '读取「' + ds.fileName + '」（编码：' + (ds.encoding || 'UTF-8') + '），共 ' + ds.records.length + ' 条原始数据。'
      );

      const missingRequired = ['orderId', 'orderDate', 'amount'].filter(function (k) {
        return !mapping[k];
      });
      if (missingRequired.length > 0) {
        addLog(
          'WARN',
          '字段映射',
          '「' + ds.fileName + '」未匹配到必填列：' +
            missingRequired.map(function (k) { return FIELD_LABELS[k]; }).join('、') +
            '，请在左侧手动指定映射列。'
        );
      } else {
        addLog(
          'INFO',
          '字段映射',
          '「' + ds.fileName + '」自动映射完成：订单号→[' + mapping.orderId +
            ']，日期→[' + mapping.orderDate +
            ']，金额→[' + mapping.amount + ']。'
        );
      }

      ds.records.forEach(function (entry) {
        totalInputRows++;
        const raw = entry.raw;

        const getVal = function (fieldKey) {
          const colName = mapping[fieldKey];
          if (!colName) return '';
          return cleanText(raw[colName], rules.trimWhitespace);
        };

        const orderId = getVal('orderId');
        const rawDate = mapping.orderDate ? raw[mapping.orderDate] : '';
        const orderDate = parseDateToYMD(rawDate);
        const channel = getVal('channel') || fallbackChannel;
        const category = getVal('category') || '未分类';
        const productName = getVal('productName') || '未填写商品';
        const rawQty = mapping.quantity ? raw[mapping.quantity] : '';
        const quantity = parseQuantity(rawQty);
        const rawAmount = mapping.amount ? raw[mapping.amount] : '';
        const amount = parseAmount(rawAmount);
        const status = getVal('status') || '已支付';
        const remark = getVal('remark');

        const baseRecord = {
          sourceFile: entry.__sourceFile,
          sourceRow: entry.__sourceRow,
          orderId: orderId,
          orderDate: orderDate,
          rawDate: cleanText(rawDate, true),
          channel: channel,
          category: category,
          productName: productName,
          quantity: Number.isNaN(quantity) ? 0 : quantity,
          amount: Number.isNaN(amount) ? 0 : fromCents(toCents(amount)),
          amountCents: Number.isNaN(amount) ? 0 : toCents(amount),
          rawAmount: cleanText(rawAmount, true),
          status: status,
          remark: remark
        };

        // 1. 基础字段合法性校验（最优先拦截脏数据）
        const errors = [];
        if (!orderId) {
          errors.push('缺失订单号');
        }
        if (!orderDate) {
          errors.push('下单日期格式无法识别（原值：' + (baseRecord.rawDate || '空') + '）');
        }
        if (Number.isNaN(amount)) {
          errors.push('实付金额非合法数字（原值：' + (baseRecord.rawAmount || '空') + '）');
        } else if (amount < 0) {
          errors.push('实付金额为负数（' + amount + '）');
        }
        if (Number.isNaN(quantity) || quantity <= 0) {
          errors.push('购买数量异常（原值：' + (cleanText(rawQty, true) || '空') + '）');
        }

        if (errors.length > 0) {
          invalidOrders.push(Object.assign({}, baseRecord, {
            issueType: '数据格式异常',
            reason: errors.join('；')
          }));
          return;
        }

        // 2. 订单号去重校验
        if (rules.deduplicate && seenOrderIds.has(orderId)) {
          const firstSeen = seenOrderIds.get(orderId);
          duplicateOrders.push(Object.assign({}, baseRecord, {
            issueType: '重复订单',
            reason: '与「' + firstSeen.sourceFile + '」第 ' + firstSeen.sourceRow + ' 行订单号重复，已保留首条'
          }));
          return;
        }
        seenOrderIds.set(orderId, { sourceFile: entry.__sourceFile, sourceRow: entry.__sourceRow });

        // 3. 过滤测试单
        if (
          rules.excludeTestOrders &&
          (matchesKeywords(orderId, TEST_ORDER_KEYWORDS) ||
            matchesKeywords(productName, TEST_ORDER_KEYWORDS) ||
            matchesKeywords(remark, TEST_ORDER_KEYWORDS))
        ) {
          excludedOrders.push(Object.assign({}, baseRecord, {
            issueType: '内部测试单',
            reason: '命中测试单规则（订单号/商品名/备注含测试字样），已从有效成交剔除'
          }));
          return;
        }

        // 4. 分离退款/取消单
        if (rules.excludeRefunded && matchesKeywords(status, REFUND_OR_CANCEL_KEYWORDS)) {
          excludedOrders.push(Object.assign({}, baseRecord, {
            issueType: '退款/取消单',
            reason: '订单状态为「' + status + '」，已单独统计退款额，不计入有效实收'
          }));
          return;
        }

        // 5. 全部通过，进入有效订单集合
        validOrders.push(baseRecord);
      });
    });

    // 汇总计算（全部使用整数“分”累加，杜绝浮点误差）
    const totalValidCents = validOrders.reduce(function (sum, item) {
      return sum + item.amountCents;
    }, 0);
    const totalValidQty = validOrders.reduce(function (sum, item) {
      return sum + item.quantity;
    }, 0);

    const refundedOrders = excludedOrders.filter(function (o) {
      return o.issueType === '退款/取消单';
    });
    const totalRefundedCents = refundedOrders.reduce(function (sum, item) {
      return sum + item.amountCents;
    }, 0);

    const byChannel = aggregateByKey(validOrders, 'channel', totalValidCents);
    const byCategory = aggregateByKey(validOrders, 'category', totalValidCents);
    const byDate = aggregateByKey(validOrders, 'orderDate', totalValidCents, true);
    const byProduct = aggregateByKey(validOrders, 'productName', totalValidCents);

    // 交付前自动对账校验（数据守恒 + 汇总总额一致）
    const accountedRows =
      validOrders.length + duplicateOrders.length + excludedOrders.length + invalidOrders.length;
    const channelSumCents = byChannel.reduce(function (s, r) { return s + r.amountCents; }, 0);
    const categorySumCents = byCategory.reduce(function (s, r) { return s + r.amountCents; }, 0);
    const dateSumCents = byDate.reduce(function (s, r) { return s + r.amountCents; }, 0);

    const rowConservationPass = totalInputRows === accountedRows;
    const amountReconcilePass =
      totalValidCents === channelSumCents &&
      totalValidCents === categorySumCents &&
      totalValidCents === dateSumCents;

    const reconciliation = {
      passed: rowConservationPass && amountReconcilePass,
      rowConservationPass: rowConservationPass,
      amountReconcilePass: amountReconcilePass,
      totalInputRows: totalInputRows,
      accountedRows: accountedRows,
      validCount: validOrders.length,
      duplicateCount: duplicateOrders.length,
      excludedCount: excludedOrders.length,
      invalidCount: invalidOrders.length,
      validAmount: fromCents(totalValidCents),
      channelSumAmount: fromCents(channelSumCents),
      categorySumAmount: fromCents(categorySumCents)
    };

    const allAnomalies = [].concat(invalidOrders, duplicateOrders, excludedOrders);

    addLog(
      reconciliation.passed ? 'OK' : 'ERROR',
      '清洗与对账',
      '处理完成：原始 ' + totalInputRows + ' 行 → 有效 ' + validOrders.length +
        ' 行，重复 ' + duplicateOrders.length + ' 行，退款/测试剔除 ' + excludedOrders.length +
        ' 行，格式异常 ' + invalidOrders.length + ' 行。对账核验：' +
        (reconciliation.passed ? '通过（行数守恒且多维汇总分毫不差）' : '未通过，请排查！')
    );

    return {
      rules: rules,
      metrics: {
        totalInputRows: totalInputRows,
        validOrderCount: validOrders.length,
        validQuantity: totalValidQty,
        validAmount: fromCents(totalValidCents),
        avgOrderValue: validOrders.length > 0 ? fromCents(Math.round(totalValidCents / validOrders.length)) : 0,
        refundedCount: refundedOrders.length,
        refundedAmount: fromCents(totalRefundedCents),
        anomalyCount: allAnomalies.length,
        invalidCount: invalidOrders.length,
        duplicateCount: duplicateOrders.length,
        excludedCount: excludedOrders.length
      },
      reconciliation: reconciliation,
      validOrders: validOrders,
      anomalies: allAnomalies,
      duplicateOrders: duplicateOrders,
      excludedOrders: excludedOrders,
      invalidOrders: invalidOrders,
      summaries: {
        byChannel: byChannel,
        byCategory: byCategory,
        byDate: byDate,
        byProduct: byProduct
      },
      logs: logs
    };
  }

  /**
   * 通用分组聚合函数
   */
  function aggregateByKey(orders, keyName, totalCents, sortByKeyAsc) {
    const map = new Map();
    orders.forEach(function (order) {
      const key = order[keyName] || '未标注';
      if (!map.has(key)) {
        map.set(key, {
          name: key,
          orderCount: 0,
          quantity: 0,
          amountCents: 0
        });
      }
      const bucket = map.get(key);
      bucket.orderCount += 1;
      bucket.quantity += order.quantity;
      bucket.amountCents += order.amountCents;
    });

    const list = Array.from(map.values()).map(function (item) {
      return {
        name: item.name,
        orderCount: item.orderCount,
        quantity: item.quantity,
        amountCents: item.amountCents,
        amount: fromCents(item.amountCents),
        avgOrderValue: item.orderCount > 0 ? fromCents(Math.round(item.amountCents / item.orderCount)) : 0,
        sharePercent: totalCents > 0 ? Number(((item.amountCents / totalCents) * 100).toFixed(1)) : 0
      };
    });

    if (sortByKeyAsc) {
      list.sort(function (a, b) {
        return a.name.localeCompare(b.name);
      });
    } else {
      list.sort(function (a, b) {
        return b.amountCents - a.amountCents;
      });
    }

    return list;
  }

  /**
   * 将二维数组转为带 UTF-8 BOM 的 CSV 文本（Windows Excel/WPS 打开不乱码）
   */
  function toCSVString(headers, rows) {
    function escapeCell(val) {
      const str = val === null || val === undefined ? '' : String(val);
      if (/[",\r\n]/.test(str)) {
        return '"' + str.replace(/"/g, '""') + '"';
      }
      return str;
    }

    const lines = [headers.map(escapeCell).join(',')];
    rows.forEach(function (row) {
      lines.push(row.map(escapeCell).join(','));
    });
    return '\uFEFF' + lines.join('\r\n');
  }

  return {
    FIELD_ALIASES: FIELD_ALIASES,
    FIELD_LABELS: FIELD_LABELS,
    DEFAULT_RULES: DEFAULT_RULES,
    cleanText: cleanText,
    parseCSVText: parseCSVText,
    detectColumnMapping: detectColumnMapping,
    parseAmount: parseAmount,
    parseQuantity: parseQuantity,
    parseDateToYMD: parseDateToYMD,
    createDatasetFromRows: createDatasetFromRows,
    processDatasets: processDatasets,
    toCSVString: toCSVString
  };
});
