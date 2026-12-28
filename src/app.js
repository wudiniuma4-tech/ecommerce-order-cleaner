/**
 * 清账台前端交互控制逻辑 (src/app.js)
 * 职责：文件读取（UTF-8/GBK/Excel）、界面渲染、实时规则联动、报表导出
 */
(function () {
  'use strict';

  const P = window.OrderProcessor;

  // 应用状态集中管理（类似 C 语言里的全局状态结构体）
  const state = {
    datasets: [],
    selectedMappingIndex: 0,
    activeTab: 'summary',
    anomalyFilter: '全部',
    validSearch: '',
    validChannel: '',
    result: null
  };

  // DOM 节点缓存
  const dom = {
    fileInput: document.getElementById('fileInput'),
    dropzone: document.getElementById('dropzone'),
    fileList: document.getElementById('fileList'),
    fileCountTag: document.getElementById('fileCountTag'),
    mappingFileSelect: document.getElementById('mappingFileSelect'),
    mappingContainer: document.getElementById('mappingContainer'),

    ruleDeduplicate: document.getElementById('ruleDeduplicate'),
    ruleExcludeRefunded: document.getElementById('ruleExcludeRefunded'),
    ruleExcludeTest: document.getElementById('ruleExcludeTest'),
    ruleTrimSpace: document.getElementById('ruleTrimSpace'),

    btnLoadSample: document.getElementById('btnLoadSample'),
    btnEmptySample: document.getElementById('btnEmptySample'),
    btnEmptyUpload: document.getElementById('btnEmptyUpload'),
    btnReset: document.getElementById('btnReset'),
    btnExportWorkbook: document.getElementById('btnExportWorkbook'),
    btnExportValidCsv: document.getElementById('btnExportValidCsv'),
    btnExportAnomalyCsv: document.getElementById('btnExportAnomalyCsv'),

    toastBanner: document.getElementById('toastBanner'),
    emptyState: document.getElementById('emptyState'),
    reportStage: document.getElementById('reportStage'),

    reconcileBar: document.getElementById('reconcileBar'),
    reconcileSeal: document.getElementById('reconcileSeal'),
    reconcileRowFormula: document.getElementById('reconcileRowFormula'),
    reconcileAmountFormula: document.getElementById('reconcileAmountFormula'),

    kpiValidAmount: document.getElementById('kpiValidAmount'),
    kpiValidOrdersSub: document.getElementById('kpiValidOrdersSub'),
    kpiAvgOrder: document.getElementById('kpiAvgOrder'),
    kpiRefundAmount: document.getElementById('kpiRefundAmount'),
    kpiRefundCountSub: document.getElementById('kpiRefundCountSub'),
    kpiAnomalyCount: document.getElementById('kpiAnomalyCount'),
    kpiAnomalySub: document.getElementById('kpiAnomalySub'),

    tabValidBadge: document.getElementById('tabValidBadge'),
    tabAnomalyBadge: document.getElementById('tabAnomalyBadge'),
    tabLogBadge: document.getElementById('tabLogBadge'),

    channelSummaryTable: document.getElementById('channelSummaryTable'),
    categorySummaryTable: document.getElementById('categorySummaryTable'),
    dailyTrendChart: document.getElementById('dailyTrendChart'),
    productSummaryTable: document.getElementById('productSummaryTable'),

    validSearchInput: document.getElementById('validSearchInput'),
    validChannelFilter: document.getElementById('validChannelFilter'),
    validFilterSummary: document.getElementById('validFilterSummary'),
    validOrdersTable: document.getElementById('validOrdersTable'),

    anomalyFilterPills: document.getElementById('anomalyFilterPills'),
    anomalyFilterSummary: document.getElementById('anomalyFilterSummary'),
    anomaliesTable: document.getElementById('anomaliesTable'),
    logsContainer: document.getElementById('logsContainer')
  };

  function formatMoney(num) {
    const val = Number(num || 0);
    return '¥' + val.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function escapeHtml(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(message, isWarn) {
    dom.toastBanner.textContent = message;
    dom.toastBanner.className = 'toast-banner' + (isWarn ? ' is-warn' : '');
    dom.toastBanner.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      dom.toastBanner.hidden = true;
    }, 4500);
  }

  function getCurrentRules() {
    return {
      deduplicate: dom.ruleDeduplicate.checked,
      excludeRefunded: dom.ruleExcludeRefunded.checked,
      excludeTestOrders: dom.ruleExcludeTest.checked,
      trimWhitespace: dom.ruleTrimSpace.checked
    };
  }

  /**
   * 自动检测字节数组编码（优先 UTF-8 严格解码，失败则自动回退 GBK 防止中文表格乱码）
   */
  function decodeTextBuffer(buffer) {
    try {
      const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      return { text: utf8Text, encoding: 'UTF-8' };
    } catch (e) {
      try {
        const gbkText = new TextDecoder('gbk').decode(buffer);
        return { text: gbkText, encoding: 'GBK（已自动转码）' };
      } catch (err) {
        const fallback = new TextDecoder('utf-8').decode(buffer);
        return { text: fallback, encoding: 'UTF-8（容错模式）' };
      }
    }
  }

  /**
   * 读取单个上传文件（支持 CSV/TSV 与 Excel .xlsx/.xls）
   */
  function readUploadedFile(file) {
    return new Promise(function (resolve, reject) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const reader = new FileReader();

      reader.onerror = function () {
        reject(new Error('无法读取文件：' + file.name));
      };

      reader.onload = function (evt) {
        try {
          const buffer = evt.target.result;
          if (ext === 'xlsx' || ext === 'xls') {
            if (typeof window.XLSX === 'undefined') {
              reject(new Error('当前处于离线环境，无法解析 .xlsx 文件；请在 Excel 中另存为 .csv 后导入。'));
              return;
            }
            const workbook = window.XLSX.read(buffer, { type: 'array' });
            const firstSheetName = workbook.SheetNames[0];
            const sheet = workbook.Sheets[firstSheetName];
            const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
            resolve(P.createDatasetFromRows(file.name, rows, 'Excel (' + firstSheetName + ')'));
          } else {
            const decoded = decodeTextBuffer(buffer);
            const rows = P.parseCSVText(decoded.text);
            resolve(P.createDatasetFromRows(file.name, rows, decoded.encoding));
          }
        } catch (err) {
          reject(new Error('解析「' + file.name + '」失败：' + err.message));
        }
      };

      reader.readAsArrayBuffer(file);
    });
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    let addedCount = 0;
    const errorMsgs = [];

    for (let i = 0; i < files.length; i++) {
      try {
        const ds = await readUploadedFile(files[i]);
        if (ds.records.length === 0) {
          errorMsgs.push('「' + files[i].name + '」没有检测到有效数据行');
          continue;
        }
        // 同名文件覆盖，便于运营修正源表后重新导入核验
        const existingIdx = state.datasets.findIndex(function (d) {
          return d.fileName === ds.fileName;
        });
        if (existingIdx !== -1) {
          state.datasets[existingIdx] = ds;
        } else {
          state.datasets.push(ds);
        }
        addedCount++;
      } catch (err) {
        errorMsgs.push(err.message);
      }
    }

    if (state.datasets.length > 0 && state.selectedMappingIndex >= state.datasets.length) {
      state.selectedMappingIndex = 0;
    }

    recomputeAndRender();

    if (errorMsgs.length > 0) {
      showToast(errorMsgs.join('；'), true);
    } else if (addedCount > 0) {
      showToast('已导入 ' + addedCount + ' 份订单表并完成自动清洗与对账。', false);
    }
  }

  function loadSampleDatasets() {
    state.datasets = window.SAMPLE_ORDER_FILES.map(function (sample) {
      const rows = P.parseCSVText(sample.content);
      return P.createDatasetFromRows(sample.fileName, rows, sample.encoding);
    });
    state.selectedMappingIndex = 0;
    state.anomalyFilter = '全部';
    state.validSearch = '';
    state.validChannel = '';
    dom.validSearchInput.value = '';
    recomputeAndRender();
    showToast('已载入淘宝 + 抖音双平台共 26 条模拟脏数据，可切换右侧标签查看清洗与对账明细。', false);
  }

  function resetAll() {
    state.datasets = [];
    state.selectedMappingIndex = 0;
    state.result = null;
    state.anomalyFilter = '全部';
    state.validSearch = '';
    state.validChannel = '';
    dom.fileInput.value = '';
    dom.validSearchInput.value = '';
    recomputeAndRender();
    showToast('已清空全部已导入数据。', false);
  }

  function recomputeAndRender() {
    const hasData = state.datasets.length > 0;
    dom.btnReset.disabled = !hasData;
    dom.btnExportWorkbook.disabled = !hasData;
    dom.btnExportValidCsv.disabled = !hasData;
    dom.btnExportAnomalyCsv.disabled = !hasData;

    renderFileList();
    renderMappingSection();

    if (!hasData) {
      dom.emptyState.hidden = false;
      dom.reportStage.hidden = true;
      return;
    }

    state.result = P.processDatasets(state.datasets, getCurrentRules());
    dom.emptyState.hidden = true;
    dom.reportStage.hidden = false;

    renderReconciliationAndKpis();
    renderSummaryTab();
    renderValidTab();
    renderAnomaliesTab();
    renderLogsTab();
  }

  function renderFileList() {
    dom.fileCountTag.textContent = state.datasets.length + ' 个文件';
    if (state.datasets.length === 0) {
      dom.fileList.innerHTML = '';
      return;
    }

    dom.fileList.innerHTML = state.datasets
      .map(function (ds, idx) {
        return (
          '<li class="file-item">' +
            '<div class="file-meta">' +
              '<span class="file-name" title="' + escapeHtml(ds.fileName) + '">' + escapeHtml(ds.fileName) + '</span>' +
              '<span class="file-sub">' + ds.records.length + ' 行 / ' + escapeHtml(ds.encoding) + '</span>' +
            '</div>' +
            '<button type="button" class="file-remove" data-remove-idx="' + idx + '" aria-label="移除 ' + escapeHtml(ds.fileName) + '">移除</button>' +
          '</li>'
        );
      })
      .join('');
  }

  function renderMappingSection() {
    if (state.datasets.length === 0) {
      dom.mappingFileSelect.disabled = true;
      dom.mappingFileSelect.innerHTML = '<option value="">暂无文件</option>';
      dom.mappingContainer.innerHTML = '<div class="rail-empty">导入表格后显示列映射关系</div>';
      return;
    }

    if (state.selectedMappingIndex >= state.datasets.length) {
      state.selectedMappingIndex = 0;
    }

    dom.mappingFileSelect.disabled = false;
    dom.mappingFileSelect.innerHTML = state.datasets
      .map(function (ds, idx) {
        const selected = idx === state.selectedMappingIndex ? ' selected' : '';
        return '<option value="' + idx + '"' + selected + '>' + escapeHtml(ds.fileName) + '</option>';
      })
      .join('');

    const currentDs = state.datasets[state.selectedMappingIndex];
    const requiredKeys = ['orderId', 'orderDate', 'amount'];

    dom.mappingContainer.innerHTML = Object.keys(P.FIELD_LABELS)
      .map(function (fieldKey) {
        const mappedHeader = currentDs.mapping[fieldKey] || '';
        const isMissingRequired = requiredKeys.indexOf(fieldKey) !== -1 && !mappedHeader;

        const options = ['<option value="">（不映射 / 留空）</option>']
          .concat(
            currentDs.headers.map(function (header) {
              const sel = header === mappedHeader ? ' selected' : '';
              return '<option value="' + escapeHtml(header) + '"' + sel + '>' + escapeHtml(header) + '</option>';
            })
          )
          .join('');

        return (
          '<div class="mapping-row">' +
            '<label class="mapping-label' + (isMissingRequired ? ' is-missing' : '') + '" for="map-' + fieldKey + '">' +
              escapeHtml(P.FIELD_LABELS[fieldKey]) +
            '</label>' +
            '<select id="map-' + fieldKey + '" class="compact-select' + (isMissingRequired ? ' is-missing' : '') + '" data-map-field="' + fieldKey + '">' +
              options +
            '</select>' +
          '</div>'
        );
      })
      .join('');
  }

  function renderReconciliationAndKpis() {
    const res = state.result;
    const rec = res.reconciliation;
    const m = res.metrics;

    dom.reconcileBar.classList.toggle('is-failed', !rec.passed);
    dom.reconcileSeal.textContent = rec.passed ? '对账通过' : '对账异常';

    dom.reconcileRowFormula.textContent =
      '原始 ' + rec.totalInputRows + ' 行 = 有效 ' + rec.validCount +
      ' + 重复 ' + rec.duplicateCount +
      ' + 退款/测试 ' + rec.excludedCount +
      ' + 格式异常 ' + rec.invalidCount;

    dom.reconcileAmountFormula.textContent =
      '明细 ' + formatMoney(rec.validAmount) +
      ' = 渠道汇总 ' + formatMoney(rec.channelSumAmount) +
      ' = 品类汇总 ' + formatMoney(rec.categorySumAmount);

    dom.kpiValidAmount.textContent = formatMoney(m.validAmount);
    dom.kpiValidOrdersSub.textContent = '有效 ' + m.validOrderCount + ' 单 / 共 ' + m.validQuantity + ' 件';
    dom.kpiAvgOrder.textContent = formatMoney(m.avgOrderValue);
    dom.kpiRefundAmount.textContent = formatMoney(m.refundedAmount);
    dom.kpiRefundCountSub.textContent = '共 ' + m.refundedCount + ' 单未计入实收';
    dom.kpiAnomalyCount.textContent = String(m.anomalyCount);
    dom.kpiAnomalySub.textContent =
      '格式异常 ' + m.invalidCount + ' / 重复 ' + m.duplicateCount + ' / 规则剔除 ' + m.excludedCount;

    dom.tabValidBadge.textContent = String(m.validOrderCount);
    dom.tabAnomalyBadge.textContent = String(m.anomalyCount);
    dom.tabLogBadge.textContent = String(res.logs.length);
  }

  function buildSummaryTableHtml(items, firstColTitle) {
    if (!items || items.length === 0) {
      return '<div class="empty-table-msg">当前无有效成交数据</div>';
    }

    const rowsHtml = items
      .map(function (item) {
        return (
          '<tr>' +
            '<td><strong>' + escapeHtml(item.name) + '</strong></td>' +
            '<td class="num-col">' + item.orderCount + '</td>' +
            '<td class="num-col">' + item.quantity + '</td>' +
            '<td class="num-col">' + formatMoney(item.amount) + '</td>' +
            '<td class="num-col">' + formatMoney(item.avgOrderValue) + '</td>' +
            '<td class="share-cell">' +
              '<div class="share-bar-row">' +
                '<div class="share-track"><div class="share-fill" style="width:' + Math.min(100, item.sharePercent) + '%"></div></div>' +
                '<span class="share-text">' + item.sharePercent.toFixed(1) + '%</span>' +
              '</div>' +
            '</td>' +
          '</tr>'
        );
      })
      .join('');

    return (
      '<table class="data-table">' +
        '<thead><tr>' +
          '<th>' + escapeHtml(firstColTitle) + '</th>' +
          '<th class="num-col">有效单数</th>' +
          '<th class="num-col">件数</th>' +
          '<th class="num-col">实付总额</th>' +
          '<th class="num-col">客单价</th>' +
          '<th>金额占比</th>' +
        '</tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>'
    );
  }

  function renderSummaryTab() {
    const s = state.result.summaries;
    dom.channelSummaryTable.innerHTML = buildSummaryTableHtml(s.byChannel, '销售渠道');
    dom.categorySummaryTable.innerHTML = buildSummaryTableHtml(s.byCategory, '商品品类');
    dom.productSummaryTable.innerHTML = buildSummaryTableHtml(s.byProduct.slice(0, 10), '商品名称');

    if (s.byDate.length === 0) {
      dom.dailyTrendChart.innerHTML = '<div class="empty-table-msg">暂无可绘制的日期统计数据</div>';
      return;
    }

    const maxAmount = Math.max.apply(
      null,
      s.byDate.map(function (d) { return d.amount; }).concat([1])
    );

    dom.dailyTrendChart.innerHTML = s.byDate
      .map(function (d) {
        const pct = Math.max(2, Math.round((d.amount / maxAmount) * 100));
        return (
          '<div class="trend-row">' +
            '<span class="trend-date">' + escapeHtml(d.name) + '</span>' +
            '<div class="trend-track"><div class="trend-bar" style="width:' + pct + '%"></div></div>' +
            '<span class="trend-val">' + formatMoney(d.amount) + '（' + d.orderCount + ' 单）</span>' +
          '</div>'
        );
      })
      .join('');
  }

  function renderValidTab() {
    const orders = state.result.validOrders;
    const channels = state.result.summaries.byChannel.map(function (c) { return c.name; });

    const prevChannel = state.validChannel;
    dom.validChannelFilter.innerHTML =
      '<option value="">全部渠道</option>' +
      channels
        .map(function (ch) {
          const sel = ch === prevChannel ? ' selected' : '';
          return '<option value="' + escapeHtml(ch) + '"' + sel + '>' + escapeHtml(ch) + '</option>';
        })
        .join('');

    const keyword = state.validSearch.trim().toLowerCase();
    const filtered = orders.filter(function (o) {
      if (state.validChannel && o.channel !== state.validChannel) return false;
      if (!keyword) return true;
      return (
        o.orderId.toLowerCase().indexOf(keyword) !== -1 ||
        o.productName.toLowerCase().indexOf(keyword) !== -1 ||
        o.category.toLowerCase().indexOf(keyword) !== -1 ||
        o.channel.toLowerCase().indexOf(keyword) !== -1
      );
    });

    dom.validFilterSummary.textContent = '显示 ' + filtered.length + ' / 共 ' + orders.length + ' 条有效订单';

    if (filtered.length === 0) {
      dom.validOrdersTable.innerHTML = '<div class="empty-table-msg">没有符合筛选条件的有效订单</div>';
      return;
    }

    const rowsHtml = filtered
      .map(function (o) {
        return (
          '<tr>' +
            '<td class="mono">' + escapeHtml(o.orderId) + '</td>' +
            '<td class="mono">' + escapeHtml(o.orderDate) + '</td>' +
            '<td>' + escapeHtml(o.channel) + '</td>' +
            '<td>' + escapeHtml(o.category) + '</td>' +
            '<td>' + escapeHtml(o.productName) + '</td>' +
            '<td class="num-col">' + o.quantity + '</td>' +
            '<td class="num-col">' + formatMoney(o.amount) + '</td>' +
            '<td>' + escapeHtml(o.status) + '</td>' +
            '<td class="mono">' + escapeHtml(o.sourceFile) + ':' + o.sourceRow + '</td>' +
          '</tr>'
        );
      })
      .join('');

    dom.validOrdersTable.innerHTML =
      '<table class="data-table">' +
        '<thead><tr>' +
          '<th>订单号</th>' +
          '<th>下单日期</th>' +
          '<th>渠道</th>' +
          '<th>品类</th>' +
          '<th>商品名称</th>' +
          '<th class="num-col">数量</th>' +
          '<th class="num-col">实付金额</th>' +
          '<th>状态</th>' +
          '<th>源表定位</th>' +
        '</tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>';
  }

  function renderAnomaliesTab() {
    const anomalies = state.result.anomalies;
    const typeCounts = { '全部': anomalies.length };
    anomalies.forEach(function (a) {
      typeCounts[a.issueType] = (typeCounts[a.issueType] || 0) + 1;
    });

    const filterOrder = ['全部', '数据格式异常', '重复订单', '退款/取消单', '内部测试单'];
    if (!typeCounts[state.anomalyFilter] && state.anomalyFilter !== '全部') {
      state.anomalyFilter = '全部';
    }

    dom.anomalyFilterPills.innerHTML = filterOrder
      .filter(function (type) {
        return type === '全部' || typeCounts[type] > 0;
      })
      .map(function (type) {
        const active = type === state.anomalyFilter ? ' is-active' : '';
        return (
          '<button type="button" class="filter-pill' + active + '" data-anomaly-type="' + escapeHtml(type) + '">' +
            escapeHtml(type) + '（' + (typeCounts[type] || 0) + '）' +
          '</button>'
        );
      })
      .join('');

    const filtered = state.anomalyFilter === '全部'
      ? anomalies
      : anomalies.filter(function (a) { return a.issueType === state.anomalyFilter; });

    dom.anomalyFilterSummary.textContent = '共 ' + filtered.length + ' 条记录需运营核查或知悉';

    if (filtered.length === 0) {
      dom.anomaliesTable.innerHTML = '<div class="empty-table-msg">当前规则下无拦截或剔除记录</div>';
      return;
    }

    const rowsHtml = filtered
      .map(function (a) {
        let tagClass = 'is-excluded';
        if (a.issueType === '数据格式异常') tagClass = 'is-error';
        else if (a.issueType === '重复订单') tagClass = 'is-dup';

        return (
          '<tr>' +
            '<td><span class="issue-tag ' + tagClass + '">' + escapeHtml(a.issueType) + '</span></td>' +
            '<td class="mono">' + escapeHtml(a.sourceFile) + ' 第 ' + a.sourceRow + ' 行</td>' +
            '<td class="mono">' + escapeHtml(a.orderId || '（空）') + '</td>' +
            '<td>' + escapeHtml(a.productName) + '</td>' +
            '<td class="num-col">' + escapeHtml(a.rawAmount || '（空）') + '</td>' +
            '<td>' + escapeHtml(a.reason) + '</td>' +
          '</tr>'
        );
      })
      .join('');

    dom.anomaliesTable.innerHTML =
      '<table class="data-table">' +
        '<thead><tr>' +
          '<th>拦截类别</th>' +
          '<th>源表定位</th>' +
          '<th>原始订单号</th>' +
          '<th>商品名称</th>' +
          '<th class="num-col">原始金额</th>' +
          '<th>拦截原因与处理建议</th>' +
        '</tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>';
  }

  function renderLogsTab() {
    const logs = state.result.logs;
    dom.logsContainer.innerHTML = logs
      .map(function (item) {
        return (
          '<div class="log-line">' +
            '<span class="log-badge level-' + escapeHtml(item.level) + '">' + escapeHtml(item.level) + '</span>' +
            '<span class="log-step">' + escapeHtml(item.step) + '</span>' +
            '<span class="log-msg">' + escapeHtml(item.message) + '</span>' +
          '</div>'
        );
      })
      .join('');
  }

  // 文件下载辅助函数
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function getTimestampTag() {
    const d = new Date();
    return (
      d.getFullYear() +
      String(d.getMonth() + 1).padStart(2, '0') +
      String(d.getDate()).padStart(2, '0') +
      '_' +
      String(d.getHours()).padStart(2, '0') +
      String(d.getMinutes()).padStart(2, '0')
    );
  }

  function buildValidExportMatrix(res) {
    const headers = ['订单号', '下单日期', '销售渠道', '商品品类', '商品名称', '数量', '实付金额', '订单状态', '备注', '来源文件', '原表行号'];
    const rows = res.validOrders.map(function (o) {
      return [o.orderId, o.orderDate, o.channel, o.category, o.productName, o.quantity, o.amount, o.status, o.remark, o.sourceFile, o.sourceRow];
    });
    return { headers: headers, rows: rows };
  }

  function buildAnomalyExportMatrix(res) {
    const headers = ['拦截类别', '来源文件', '原表行号', '原始订单号', '原始日期', '商品名称', '原始金额', '订单状态', '异常原因'];
    const rows = res.anomalies.map(function (a) {
      return [a.issueType, a.sourceFile, a.sourceRow, a.orderId, a.rawDate, a.productName, a.rawAmount, a.status, a.reason];
    });
    return { headers: headers, rows: rows };
  }

  function exportValidCsv() {
    if (!state.result) return;
    const data = buildValidExportMatrix(state.result);
    const csv = P.toCSVString(data.headers, data.rows);
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), '清洗后有效订单明细_' + getTimestampTag() + '.csv');
    showToast('已导出清洗后有效订单明细（UTF-8 BOM 编码，Excel/WPS 打开无乱码）。', false);
  }

  function exportAnomalyCsv() {
    if (!state.result) return;
    const data = buildAnomalyExportMatrix(state.result);
    const csv = P.toCSVString(data.headers, data.rows);
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), '异常单据核查清单_' + getTimestampTag() + '.csv');
    showToast('已导出异常单据核查清单，可按原表行号回查修正。', false);
  }

  function exportFullWorkbook() {
    if (!state.result) return;
    const res = state.result;
    const m = res.metrics;
    const rec = res.reconciliation;

    const overviewRows = [
      ['指标名称', '统计数值', '核对说明'],
      ['原始导入总行数', m.totalInputRows, '所有导入表格的数据行之和'],
      ['有效成交单数', m.validOrderCount, '通过全部校验与业务规则的订单'],
      ['有效成交总件数', m.validQuantity, '有效订单商品件数合计'],
      ['有效实付总额（元）', m.validAmount, '内部按分累计，杜绝浮点误差'],
      ['平均客单价（元）', m.avgOrderValue, '有效实付总额 / 有效成交单数'],
      ['已分离退款/取消单数', m.refundedCount, '不计入有效实收'],
      ['已分离退款/取消总额（元）', m.refundedAmount, '供售后复盘参考'],
      ['重复拦截行数', m.duplicateCount, '保留首条记录'],
      ['格式异常拦截行数', m.invalidCount, '缺单号/非法金额/非法日期/异常数量'],
      ['交付前数据守恒核验', rec.passed ? '通过' : '异常', '原始行数 = 有效 + 重复 + 退款测试 + 格式异常']
    ];

    const summaryRows = [
      ['汇总维度', '分类名称', '有效单数', '商品件数', '实付总额（元）', '客单价（元）', '金额占比（%）']
    ];
    res.summaries.byChannel.forEach(function (c) {
      summaryRows.push(['按销售渠道', c.name, c.orderCount, c.quantity, c.amount, c.avgOrderValue, c.sharePercent]);
    });
    res.summaries.byCategory.forEach(function (c) {
      summaryRows.push(['按商品品类', c.name, c.orderCount, c.quantity, c.amount, c.avgOrderValue, c.sharePercent]);
    });
    res.summaries.byDate.forEach(function (d) {
      summaryRows.push(['按日期统计', d.name, d.orderCount, d.quantity, d.amount, d.avgOrderValue, d.sharePercent]);
    });

    const validData = buildValidExportMatrix(res);
    const anomalyData = buildAnomalyExportMatrix(res);

    // 在线加载 SheetJS 时，直接生成标准多工作表 .xlsx 文件
    if (typeof window.XLSX !== 'undefined') {
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(overviewRows), '对账概览');
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(summaryRows), '多维汇总报表');
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet([validData.headers].concat(validData.rows)), '清洗后有效明细');
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet([anomalyData.headers].concat(anomalyData.rows)), '异常核查清单');
      window.XLSX.writeFile(wb, '电商运营对账汇总报表_' + getTimestampTag() + '.xlsx');
      showToast('已导出 4 工作表完整 Excel 报表（.xlsx）。', false);
      return;
    }

    // 离线降级：导出汇总 CSV（零依赖不报错）
    const fallbackCsv = P.toCSVString(summaryRows[0], summaryRows.slice(1));
    downloadBlob(new Blob([fallbackCsv], { type: 'text/csv;charset=utf-8;' }), '电商运营汇总报表_' + getTimestampTag() + '.csv');
    showToast('当前处于离线模式，已自动降级导出 UTF-8 BOM 汇总 CSV 报表。', false);
  }

  // 事件绑定
  function bindEvents() {
    dom.fileInput.addEventListener('change', function (e) {
      handleFiles(e.target.files);
      dom.fileInput.value = '';
    });

    dom.dropzone.addEventListener('dragover', function (e) {
      e.preventDefault();
      dom.dropzone.classList.add('is-dragover');
    });

    dom.dropzone.addEventListener('dragleave', function () {
      dom.dropzone.classList.remove('is-dragover');
    });

    dom.dropzone.addEventListener('drop', function (e) {
      e.preventDefault();
      dom.dropzone.classList.remove('is-dragover');
      handleFiles(e.dataTransfer.files);
    });

    dom.fileList.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-remove-idx]');
      if (!btn) return;
      const idx = parseInt(btn.getAttribute('data-remove-idx'), 10);
      state.datasets.splice(idx, 1);
      recomputeAndRender();
    });

    dom.mappingFileSelect.addEventListener('change', function (e) {
      state.selectedMappingIndex = parseInt(e.target.value, 10) || 0;
      renderMappingSection();
    });

    dom.mappingContainer.addEventListener('change', function (e) {
      const sel = e.target.closest('[data-map-field]');
      if (!sel || !state.datasets[state.selectedMappingIndex]) return;
      const fieldKey = sel.getAttribute('data-map-field');
      state.datasets[state.selectedMappingIndex].mapping[fieldKey] = sel.value;
      recomputeAndRender();
    });

    [dom.ruleDeduplicate, dom.ruleExcludeRefunded, dom.ruleExcludeTest, dom.ruleTrimSpace].forEach(function (cb) {
      cb.addEventListener('change', recomputeAndRender);
    });

    dom.btnLoadSample.addEventListener('click', loadSampleDatasets);
    dom.btnEmptySample.addEventListener('click', loadSampleDatasets);
    dom.btnEmptyUpload.addEventListener('click', function () {
      dom.fileInput.click();
    });
    dom.btnReset.addEventListener('click', resetAll);

    dom.btnExportWorkbook.addEventListener('click', exportFullWorkbook);
    dom.btnExportValidCsv.addEventListener('click', exportValidCsv);
    dom.btnExportAnomalyCsv.addEventListener('click', exportAnomalyCsv);

    // 视图标签页切换
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const target = btn.getAttribute('data-tab');
        state.activeTab = target;
        document.querySelectorAll('.tab-btn').forEach(function (b) {
          const isActive = b.getAttribute('data-tab') === target;
          b.classList.toggle('is-active', isActive);
          b.setAttribute('aria-selected', String(isActive));
        });
        document.querySelectorAll('.tab-panel').forEach(function (panel) {
          panel.hidden = panel.id !== 'panel-' + target;
        });
      });
    });

    // 有效明细搜索与筛选
    dom.validSearchInput.addEventListener('input', function (e) {
      state.validSearch = e.target.value;
      if (state.result) renderValidTab();
    });

    dom.validChannelFilter.addEventListener('change', function (e) {
      state.validChannel = e.target.value;
      if (state.result) renderValidTab();
    });

    // 异常类型筛选
    dom.anomalyFilterPills.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-anomaly-type]');
      if (!btn) return;
      state.anomalyFilter = btn.getAttribute('data-anomaly-type');
      if (state.result) renderAnomaliesTab();
    });
  }

  bindEvents();
})();
