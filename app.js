(function (global) {
  'use strict';

  const CASH_DEFAULTS = Object.freeze({
    opening: 30000, monthlyExpense: 6000, monthlyIncome: 8000,
    incomeWeek: 5, commitment: 12000, commitmentWeek: 3,
    buffer: 6000, scenario: 'base'
  });
  const EXPERIMENT_KEY = 'forward.experiment.v1';
  const cashCurrency = new Intl.NumberFormat('zh-CN', {
    style: 'currency', currency: 'CNY', maximumFractionDigits: 0
  });
  const cashDetailed = new Intl.NumberFormat('zh-CN', {
    style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 2
  });
  const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

  function finiteNumber(value, label, minimum, maximum, integer) {
    if (value === '' || value === null || value === undefined ||
        (typeof value === 'string' && value.trim() === '')) {
      throw new RangeError('请填写' + label + '。');
    }
    const number = Number(value);
    if (!Number.isFinite(number) || number < minimum || number > maximum ||
        (integer && !Number.isInteger(number))) {
      throw new RangeError(label + '需为' + minimum + '至' + maximum + '之间的' +
        (integer ? '整数' : '有效数字') + '。');
    }
    return number;
  }

  function localDateString(date) {
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') +
      '-' + String(date.getDate()).padStart(2, '0');
  }

  function parseStartDate(value) {
    const text = value === undefined || value === null ? localDateString(new Date()) : String(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new RangeError('请选择有效的开始日期。');
    const date = new Date(text + 'T12:00:00');
    if (!Number.isFinite(date.getTime()) || localDateString(date) !== text) {
      throw new RangeError('请选择有效的开始日期。');
    }
    return date;
  }

  /**
   * 13-week illustrative model; all inputs are assumptions, never account data.
   * Income repeats every four weeks from incomeWeek. Monthly spending is divided
   * by 4.345. Expenses and the one-off commitment occur before income within each
   * week, so minBalance checks the intrawEEK low as well as closing balances.
   * No probability, actual tax calculation, or guarantee is implied.
   */
  function calculateCash(options) {
    const input = Object.assign({}, CASH_DEFAULTS, options || {});
    const opening = finiteNumber(input.opening, '期初可用现金', 0, 1e12, false);
    const monthlyExpense = finiteNumber(input.monthlyExpense, '每月必要支出', 0, 1e12, false);
    const monthlyIncome = finiteNumber(input.monthlyIncome, '情景月收入', 0, 1e12, false);
    const incomeWeek = finiteNumber(input.incomeWeek, '首次收入周', 1, 52, true);
    const commitment = finiteNumber(input.commitment, '一次性承诺支出', 0, 1e12, false);
    const commitmentWeek = finiteNumber(input.commitmentWeek, '承诺付款周', 1, 52, true);
    const buffer = finiteNumber(input.buffer, '现金缓冲线', 0, 1e12, false);
    const scenario = ['base', 'delay', 'none'].includes(input.scenario) ? input.scenario : 'base';
    const start = parseStartDate(input.startDate);
    const firstIncomeWeek = incomeWeek + (scenario === 'delay' ? 4 : 0);
    const weeklyExpense = Math.round(monthlyExpense / 4.345 * 100) / 100;
    const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
    const rows = [];
    let balance = opening;
    let minBalance = opening;
    let firstGapWeek = opening < 0 ? 0 : null;
    let firstBufferWeek = opening < buffer ? 0 : null;
    for (let week = 1; week <= 13; week += 1) {
      const date = new Date(start);
      date.setDate(date.getDate() + (week - 1) * 7);
      const income = scenario !== 'none' && week >= firstIncomeWeek &&
        (week - firstIncomeWeek) % 4 === 0 ? monthlyIncome : 0;
      const oneOff = week === commitmentWeek ? commitment : 0;
      const weekOpening = balance;
      const beforeIncome = round(weekOpening - weeklyExpense - oneOff);
      const closing = round(beforeIncome + income);
      const low = Math.min(weekOpening, beforeIncome, closing);
      minBalance = Math.min(minBalance, low);
      if (firstGapWeek === null && low < 0) firstGapWeek = week;
      if (firstBufferWeek === null && low < buffer) firstBufferWeek = week;
      rows.push({
        week, date: localDateString(date), opening: weekOpening,
        income, expense: weeklyExpense, commitment: oneOff,
        beforeIncome, minimum: low, closing, belowBuffer: low < buffer,
        belowZero: low < 0
      });
      balance = closing;
    }
    return {
      rows, opening, monthlyExpense, monthlyIncome, weeklyExpense,
      commitment, commitmentWeek, buffer, incomeWeek, firstIncomeWeek,
      scenario, startDate: localDateString(start), minBalance: round(minBalance),
      firstGapWeek, firstBufferWeek, endBalance: balance
    };
  }

  function csvCell(value) {
    let text = typeof value === 'number' ? String(value) : String(value == null ? '' : value);
    if (typeof value !== 'number' && /^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  const api = { calculateCash, csvCell, CASH_DEFAULTS };
  global.ForwardApp = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  const $ = id => document.getElementById(id);
  const $$ = selector => Array.from(document.querySelectorAll(selector));
  const state = { view: 'overview', path: 'career', kind: 'sources', lastCash: null };
  let toastTimer;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function text(id, value) { if ($(id)) $(id).textContent = String(value); }

  function toast(message) {
    const node = $('toast');
    if (!node) return;
    clearTimeout(toastTimer);
    node.textContent = message;
    node.hidden = false;
    node.classList.add('visible');
    toastTimer = setTimeout(() => { node.classList.remove('visible'); node.hidden = true; }, 4500);
  }

  function showView(view, focus) {
    const target = document.querySelector('section.view[data-page="' + view + '"]');
    if (!target) return;
    state.view = view;
    $$('section.view[data-page]').forEach(section => {
      section.hidden = section !== target;
      section.classList.toggle('active', section === target);
      section.classList.toggle('is-active', section === target);
    });
    $$('[data-view]').forEach(button => {
      const active = button.dataset.view === view;
      button.classList.toggle('active', active);
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    const titles = { overview: '把选择看清楚', paths: '路径与取舍', cash: '现金情景', experiment: '下一次验证', library: '全球来源' };
    document.title = '向前 Forward · ' + titles[view];
    if (global.history && global.location) global.history.replaceState(null, '', '#' + view);
    if (focus) {
      const reduced = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
      global.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      const heading = target.querySelector('h1, h2');
      if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
    }
  }

  const PATHS = {
    career: {
      name: '职业收入', subtitle: '用已有证据，验证一个相邻机会。',
      description: '把已有能力接到真实岗位需求上。先找出最早卡住的一环，再决定是否补作品、换渠道或调整到岗安排。',
      details: [
        ['雇主与付款条件', '与你已有能力相邻的真实雇主；书面录用、入职和首薪是不同的阶段。'],
        ['需要的证据', '当前官方岗位要求、本人贡献、真实项目原件、评审反馈和可展示权限。'],
        ['进入缺口', '逐项核对经验、能力、地点、薪资口径和到岗窗口；本网站没有替你确认匹配。'],
        ['时间与现金投入', '案例整理、定向接触、面试与必要学习，共用同一周的时间预算。'],
        ['首次到账', '以实际录用、履约和发薪安排为准；面试推进不等于已获得收入。'],
        ['主要失败方式', '岗位不匹配、证据难以判断、渠道无效或时机不合；一次无回复不能区分这些原因。'],
        ['退出与保留选项', '依据现金与到岗条件决定何时调整目标范围；保留当前收入的可能性取决于真实安排。'],
        ['长期积累', '可证明的能力、作品证据、行业联系，以及更清楚的岗位定位。']
      ]
    },
    service: {
      name: '窄范围服务', subtitle: '先验证一个明确问题和一个真实付款人。',
      description: '把服务边界缩到能够解释、交付和验收的一件事。报价、签约、交付与到账逐步验证，不把口头认可算成成交。',
      details: [
        ['客户与付款人', '近期有具体任务、能够接触且具备预算决策权的客户；需要核对谁实际付款。'],
        ['需要的证据', '客户最近采购和工作过程、现有替代办法、预算、验收方式与原始反馈。'],
        ['进入缺口', '可证明的交付能力、服务边界、渠道、报价、付款和返工约定。'],
        ['时间与现金投入', '获客、沟通、准备、交付、返工、维护都计入工时；新增支出由本人设上限。'],
        ['首次到账', '以真实合同或订单约定及付款记录为准；应收款不等于可用现金。'],
        ['主要失败方式', '问题不值得付费、付款权不在联系人手中、范围失控、成本被低估或回款延期。'],
        ['退出与保留选项', '先做有限试单，在承诺前明确停止条件；已承诺义务仍需按真实约定处理。'],
        ['长期积累', '客户问题理解、交付范式、可信案例与可能重复的需求。']
      ]
    },
    product: {
      name: '可复用数字产品', subtitle: '让重复需求先出现，再考虑规模化。',
      description: '产品能否卖出，需要需求和分发证据。先验证真实问题是否重复出现，再决定是否值得投入制作与长期支持。',
      details: [
        ['买方与付款条件', '有重复任务的具体用户群；需要验证触达方式、支付意愿和实际购买。'],
        ['需要的证据', '原始任务、重复付费问题、实际使用、购买与退款记录，不只看点赞或下载量。'],
        ['进入缺口', '需求重复性、原创与使用权限、分发渠道、支持能力和可接受的维护成本。'],
        ['时间与现金投入', '制作之外，计入推广、支持、更新与退款处理；不能同时假定有无限求职或接单时间。'],
        ['首次到账', '实际购买及支付结算后确认；完成制作本身不产生收入。'],
        ['主要失败方式', '先做后找客户、获客成本过高、替代品更合适、支持成本吞掉收益。'],
        ['退出与保留选项', '先用低成本原型验证，在扩大投入前设门槛；保留未做完整产品的选择。'],
        ['长期积累', '可复用内容、分发经验与维护能力；只有真实使用与交易才支持扩张判断。']
      ]
    }
  };

  function choosePath(path) {
    if (!PATHS[path]) return;
    state.path = path;
    $$('[data-path]').forEach(button => {
      const selected = button.dataset.path === path;
      button.classList.toggle('active', selected);
      button.classList.toggle('is-active', selected);
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    const info = PATHS[path];
    text('selected-path', info.name);
    const container = $('path-detail');
    if (container) {
      const intro = element('div', 'detail-intro');
      intro.append(element('p', 'detail-kicker', '条件候选 · 按你的证据调整'),
        element('h3', '', info.subtitle), element('p', '', info.description));
      const grid = element('div', 'detail-grid');
      info.details.forEach(([label, value]) => {
        const item = element('div', 'detail-item');
        item.append(element('h4', '', label), element('p', '', value));
        grid.append(item);
      });
      container.replaceChildren(intro, grid);
    }
  }

  function timeValues() {
    return {
      capacity: finiteNumber($('weekly-hours').value, '每周可用工时', 0, 168, false),
      career: finiteNumber($('hours-career').value, '职业准备工时', 0, 168, false),
      service: finiteNumber($('hours-service').value, '服务验证工时', 0, 168, false),
      learning: finiteNumber($('hours-learning').value, '学习与保留选项工时', 0, 168, false)
    };
  }

  function updateTime() {
    if (!$('weekly-hours')) return;
    const feedback = $('time-feedback');
    try {
      const values = timeValues();
      const total = Math.round((values.career + values.service + values.learning) * 10) / 10;
      const difference = Math.round((values.capacity - total) * 10) / 10;
      text('time-total', numberFormat.format(total) + ' / ' + numberFormat.format(values.capacity) + ' 小时');
      if (feedback) {
        feedback.classList.toggle('over-budget', difference < 0);
        feedback.classList.toggle('within-budget', difference >= 0);
        feedback.dataset.status = difference < 0 ? 'over' : 'within';
        feedback.textContent = difference < 0 ?
          '超出可用时间 ' + numberFormat.format(-difference) + ' 小时。请减少一项投入，并明确它让位给什么。' :
          difference === 0 ? '时间已分配完。新增任务需要挤掉现有任务，主路径由你决定。' :
          '仍有 ' + numberFormat.format(difference) + ' 小时未分配，可以留给休息、意外和必要沟通。';
      }
    } catch (error) {
      text('time-total', '—');
        if (feedback) {
          feedback.classList.remove('over-budget', 'within-budget');
          feedback.dataset.status = 'error'; feedback.textContent = error.message;
        }
    }
  }

  function cashInput() {
    return {
      opening: $('cash-opening').value, monthlyExpense: $('cash-expense').value,
      monthlyIncome: $('cash-income').value, incomeWeek: $('cash-income-week').value,
      commitment: $('cash-commitment').value, commitmentWeek: $('cash-commitment-week').value,
      buffer: $('cash-buffer').value, startDate: $('cash-start').value,
      scenario: (document.querySelector('input[name="cash-scenario"]:checked') || {}).value || 'base'
    };
  }

  function svgNode(tag, attributes, content) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.entries(attributes || {}).forEach(([name, value]) => node.setAttribute(name, String(value)));
    if (content !== undefined) node.textContent = String(content);
    return node;
  }

  function renderCashChart(result) {
    const host = $('cash-chart');
    if (!host) return;
    const svg = host.tagName.toLowerCase() === 'svg' ? host : svgNode('svg');
    svg.replaceChildren();
    svg.setAttribute('viewBox', '0 0 800 280');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', '13周现金情景：折线为周末余额，虚线为缓冲线，圆点包含付款先于收入的周内最低值。');
    svg.append(svgNode('title', {}, '13周现金情景，最低可用现金' + cashCurrency.format(result.minBalance)));
    const points = [{ week: 0, closing: result.opening }].concat(result.rows);
    const highValue = Math.max(result.opening, result.buffer, ...result.rows.map(row => row.closing), 100);
    const lowValue = Math.min(0, result.minBalance);
    const padding = Math.max((highValue - lowValue) * 0.12, 100);
    const high = highValue + padding;
    const low = lowValue - padding;
    const left = 68, right = 774, top = 18, bottom = 242;
    const x = week => left + week / 13 * (right - left);
    const y = value => bottom - (value - low) / (high - low) * (bottom - top);
    for (let i = 0; i < 4; i += 1) {
      const value = lowValue + (highValue - lowValue) / 3 * i;
      svg.append(svgNode('line', { x1: left, y1: y(value), x2: right, y2: y(value), stroke: '#e5e5ea', 'stroke-width': 1 }));
      svg.append(svgNode('text', { x: left - 10, y: y(value) + 4, 'text-anchor': 'end', fill: '#6e6e73', 'font-size': 12, 'font-family': 'system-ui, sans-serif' },
        Math.abs(value) >= 10000 ? (value / 10000).toFixed(1) + '万' : Math.round(value).toLocaleString('zh-CN')));
    }
    svg.append(svgNode('line', { x1: left, y1: y(0), x2: right, y2: y(0), stroke: '#c7c7cc', 'stroke-width': 1.2 }));
    svg.append(svgNode('line', { x1: left, y1: y(result.buffer), x2: right, y2: y(result.buffer), stroke: '#b47c2e', 'stroke-dasharray': '5 5', 'stroke-width': 1.5 }));
    svg.append(svgNode('text', { x: right, y: y(result.buffer) - 7, 'text-anchor': 'end', fill: '#90601e', 'font-size': 12, 'font-family': 'system-ui, sans-serif' }, '缓冲线'));
    const path = points.map((point, index) => (index ? 'L' : 'M') + x(point.week).toFixed(2) + ',' + y(point.closing).toFixed(2)).join(' ');
    const area = path + ' L' + x(13) + ',' + bottom + ' L' + left + ',' + bottom + ' Z';
    svg.append(svgNode('path', { d: area, fill: '#0071e3', opacity: 0.07 }));
    svg.append(svgNode('path', { d: path, fill: 'none', stroke: '#0071e3', 'stroke-width': 3, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    result.rows.forEach(row => {
      if (row.minimum !== row.closing || row.belowZero) {
        const circle = svgNode('circle', { cx: x(row.week), cy: y(row.minimum), r: 3.5, fill: row.belowZero ? '#c93436' : '#b47c2e' });
        circle.append(svgNode('title', {}, '第' + row.week + '周周内最低 ' + cashCurrency.format(row.minimum)));
        svg.append(circle);
      }
    });
    [0, 1, 4, 7, 10, 13].forEach(week => {
      svg.append(svgNode('text', { x: x(week), y: bottom + 25, 'text-anchor': 'middle', fill: '#6e6e73', 'font-size': 12, 'font-family': 'system-ui, sans-serif' },
        week === 0 ? '现在' : '第' + week + '周'));
    });
    if (svg !== host) host.replaceChildren(svg);
  }

  function renderCashTable(result) {
    const table = $('cash-table');
    if (!table) return;
    const body = table.tagName.toLowerCase() === 'tbody' ? table : table.querySelector('tbody');
    if (!body) return;
    body.replaceChildren();
    result.rows.forEach(row => {
      const tr = element('tr', row.belowZero ? 'cash-negative' : row.belowBuffer ? 'cash-warning' : '');
      const cells = ['第' + row.week + '周', row.date.slice(5).replace('-', '/'), row.opening,
        row.income, row.expense + row.commitment, row.minimum, row.closing];
      cells.forEach((value, index) => {
        const cell = element(index === 0 ? 'th' : 'td', '', typeof value === 'number' ? cashDetailed.format(value) : value);
        if (index === 0) cell.scope = 'row';
        tr.append(cell);
      });
      body.append(tr);
    });
  }

  function updateCash(event) {
    if (event) event.preventDefault();
    if (!$('cash-form')) return;
    const errorNode = $('cash-error');
    try {
      const result = calculateCash(cashInput());
      state.lastCash = result;
      if (errorNode) { errorNode.hidden = true; errorNode.textContent = ''; }
      text('cash-min', cashCurrency.format(result.minBalance));
      text('cash-end', cashCurrency.format(result.endBalance));
      text('cash-gap', result.firstGapWeek === null ? '13周内无缺口' : '第' + result.firstGapWeek + '周');
      const scenarios = { base: '按假设到账', delay: '收入延后4周', none: '无新收入' };
      let summary = '当前为“' + scenarios[result.scenario] + '”示例情景。';
      if (result.firstGapWeek !== null) summary += '第' + result.firstGapWeek + '周出现现金不足，需在相关付款之前调整安排。';
      else if (result.firstBufferWeek !== null) summary +=
        (result.firstBufferWeek === 0 ? '开始时已' : '第' + result.firstBufferWeek + '周') +
        '低于你设置的缓冲线，但尚未低于零。';
      else summary += '在这些假设下，13周内未低于缓冲线。';
      summary += '支出按月额÷4.345计，每周先支出再收入；收入每4周重复，均为简化假设。';
      text('cash-summary', summary);
      renderCashChart(result);
      renderCashTable(result);
    } catch (error) {
      state.lastCash = null;
      if (errorNode) { errorNode.textContent = error.message; errorNode.hidden = false; }
      ['cash-min', 'cash-end', 'cash-gap'].forEach(id => text(id, '—'));
      text('cash-summary', '请先修正输入。现金结果暂不显示，避免把无效数据当成结论。');
      if ($('cash-chart')) $('cash-chart').replaceChildren();
      const body = $('cash-table') && $('cash-table').querySelector('tbody');
      if (body) body.replaceChildren();
    }
  }

  function download(filename, body, mime) {
    const blob = new Blob([body], { type: mime || 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = element('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function exportCash() {
    updateCash();
    const result = state.lastCash;
    if (!result) { toast('请修正现金输入后再导出。'); return; }
    const records = [['向前 Forward · 现金情景示例，非收入保证'],
      ['开始日期', result.startDate, '情景', result.scenario],
      ['口径', '每月必要支出÷4.345；收入每4周重复；先付款后收入；含周内最低值'],
      ['周', '日期', '期初', '收入', '必要支出', '一次性支出', '周内最低', '期末', '低于缓冲', '低于零']];
    result.rows.forEach(row => records.push([row.week, row.date, row.opening, row.income,
      row.expense, row.commitment, row.minimum, row.closing, row.belowBuffer ? '是' : '否', row.belowZero ? '是' : '否']));
    download('forward-cash-' + result.startDate + '.csv', '\ufeff' + records.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
    toast('现金情景已生成，请在浏览器下载中确认文件。');
  }

  const EXP_FIELDS = ['hypothesis', 'action', 'evidence', 'alternative', 'limit', 'days', 'continue', 'stop'];
  const EXP_LABELS = {
    hypothesis: '最关键的假设', action: '一个现实动作', evidence: '观察什么证据',
    alternative: '还有哪些可能解释', limit: '投入上限', days: '观察窗口',
    continue: '何时继续或调整', stop: '何时停止或换方案'
  };
  const EXP_DEFAULTS = {
    hypothesis: '一份真实项目的能力证据，能与目标岗位的一项核心要求对应。',
    action: '选择一条当前官方岗位要求，用有权展示的真实材料完成一次定向验证；实际投递或联系前自行确认。',
    evidence: '原始岗位要求、对应作品版本与具体反馈；保留无回复和未通过的记录。',
    alternative: '结果也可能受渠道、岗位时机和到岗条件影响；无回复不能单独证明能力不足。',
    limit: '累计不超过3小时，新增支出0元（可调整）。', days: '14',
    continue: '获得能判断能力匹配的具体追问或反馈，再决定补证、换渠道或继续接触。',
    stop: '确认硬性条件不符、展示权限不足或投入超限时，暂停并重新比较路径。'
  };

  function getExperiment() {
    const record = {};
    EXP_FIELDS.forEach(name => { record[name] = $('exp-' + name) ? $('exp-' + name).value.trim() : ''; });
    return record;
  }

  function experimentMarkdown(record) {
    return '# 向前 Forward · 验证卡\n\n主路径：' + PATHS[state.path].name +
      '\n\n这是事前假设与观察计划，尚不代表已执行或已取得结果。\n\n' +
      EXP_FIELDS.map(name => '## ' + EXP_LABELS[name] + '\n\n' + (record[name] || '待填写') + '\n').join('\n') +
      '\n## 执行后记录\n\n实际做了什么：\n\n观察到什么：\n\n仍无法区分的解释：\n\n下一步决定：\n';
  }

  function previewExperiment() {
    const preview = $('experiment-preview');
    if (preview) preview.textContent = experimentMarkdown(getExperiment());
  }

  function validateExperiment(record) {
    for (const name of EXP_FIELDS) {
      if (!record[name]) {
        const input = $('exp-' + name);
        if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
        toast('请填写“' + EXP_LABELS[name] + '”，暂不确定可以写明未知及补证动作。');
        return false;
      }
    }
    // A window may be a date/cycle condition rather than an arbitrary day count.
    if (/^\d+(?:\.\d+)?$/.test(record.days)) {
      try { finiteNumber(record.days, '观察窗口天数', 1, 365, true); }
      catch (error) { toast(error.message); if ($('exp-days')) $('exp-days').focus(); return false; }
    }
    EXP_FIELDS.forEach(name => { if ($('exp-' + name)) $('exp-' + name).removeAttribute('aria-invalid'); });
    return true;
  }

  function saveExperiment(event) {
    if (event) event.preventDefault();
    const record = getExperiment();
    if (!validateExperiment(record)) return;
    try {
      global.localStorage.setItem(EXPERIMENT_KEY, JSON.stringify({ version: 1, fields: record, path: state.path, savedAt: new Date().toISOString() }));
      text('saved-state', '已保存在当前浏览器，仅此验证卡会保存。现金输入不会保存。');
      toast('验证卡已保存在这台设备的当前浏览器。');
    } catch (_) {
      text('saved-state', '浏览器暂不允许本地保存，可使用导出保留验证卡。');
      toast('本地保存不可用，请导出验证卡。');
    }
  }

  function loadExperiment() {
    let record = null;
    try {
      const stored = global.localStorage.getItem(EXPERIMENT_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.version === 1 && parsed.fields && typeof parsed.fields === 'object') record = parsed;
      }
    } catch (_) { /* A blocked or damaged local record never prevents the page from working. */ }
    EXP_FIELDS.forEach(name => {
      const input = $('exp-' + name);
      if (!input) return;
      const value = record && typeof record.fields[name] === 'string' ? record.fields[name] : null;
      if (value !== null) input.value = value;
      else if (!input.value) input.value = EXP_DEFAULTS[name];
    });
    if (record && PATHS[record.path]) choosePath(record.path);
    text('saved-state', record ? '已读取当前浏览器保存的验证卡。修改后请再次保存。' : '尚未保存。只有点击“保存验证卡”才会写入当前浏览器。');
    previewExperiment();
  }

  function safeLink(url) {
    try {
      const parsed = new URL(url);
      return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null;
    } catch (_) { return null; }
  }

  function renderLibrary() {
    const container = $('library-grid');
    if (!container) return;
    const data = global.FORWARD_DATA || { repos: [], sources: [] };
    const query = $('library-search') ? $('library-search').value.trim().toLocaleLowerCase() : '';
    const category = $('library-filter') ? $('library-filter').value : 'all';
    const all = Array.isArray(data[state.kind]) ? data[state.kind] : [];
    const items = all.filter(item => {
      const sameCategory = category === 'all' || item.category === category;
      const words = [item.name, item.title, item.org, item.region, item.category,
        item.summary, item.fit, item.apply, item.limit].filter(Boolean).join(' ').toLocaleLowerCase();
      return sameCategory && (!query || words.includes(query));
    });
    text('library-count', items.length + ' 项' + (state.kind === 'repos' ? ' GitHub 项目' : '一手来源'));
    text('research-date', data.verifiedAt || '待核验');
    text('repo-count', Array.isArray(data.repos) ? data.repos.length : 0);
    text('source-count', Array.isArray(data.sources) ? data.sources.length : 0);
    $$('[data-kind]').forEach(button => {
      const active = button.dataset.kind === state.kind;
      button.classList.toggle('active', active);
      button.classList.toggle('is-active', active);
      if (button.getAttribute('role') === 'tab') button.setAttribute('aria-selected', String(active));
      else button.setAttribute('aria-pressed', String(active));
    });
    container.replaceChildren();
    if (!items.length) {
      const empty = element('div', 'empty-state');
      empty.append(element('h3', '', '暂时没有匹配内容'), element('p', '', '试试更短的关键词，或清除筛选。'));
      const clear = element('button', 'button button-secondary', '清除筛选');
      clear.type = 'button';
      clear.addEventListener('click', () => {
        if ($('library-search')) $('library-search').value = '';
        if ($('library-filter')) $('library-filter').value = 'all';
        renderLibrary();
      });
      empty.append(clear);
      container.append(empty);
      return;
    }
    items.forEach(item => {
      const card = element('article', 'resource-card');
      const meta = element('div', 'resource-meta');
      meta.append(element('span', 'resource-category', item.category || '方法与工具'));
      if (state.kind === 'repos') meta.append(element('span', '', '★ ' + Number(item.stars || 0).toLocaleString('zh-CN')));
      else meta.append(element('span', '', item.region || '原始发布方'));
      card.append(meta, element('h3', '', item.title || item.name || '原始来源'));
      if (item.org) card.append(element('p', 'resource-org', item.org));
      card.append(element('p', 'resource-summary', item.summary || '查看原始内容并核对适用范围。'));
      const use = item.apply || item.fit;
      if (use) {
        const p = element('p', 'resource-use');
        p.append(element('strong', '', '可以借鉴 '), document.createTextNode(use));
        card.append(p);
      }
      if (item.limit) {
        const p = element('p', 'resource-limit');
        p.append(element('strong', '', '适用边界 '), document.createTextNode(item.limit));
        card.append(p);
      }
      if (state.kind === 'repos') card.append(element('p', 'resource-license', '许可：' + (item.license || '需核对原件') + ' · Stars 仅反映关注度'));
      const url = safeLink(item.url);
      if (url) {
        const link = element('a', 'resource-link', state.kind === 'repos' ? '打开 GitHub 原项目' : '打开原始来源');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        card.append(link);
      }
      container.append(card);
    });
  }

  function exportPlan() {
    let time;
    try { time = timeValues(); }
    catch (error) { toast(error.message); showView('paths', true); return; }
    const path = PATHS[state.path];
    const total = time.career + time.service + time.learning;
    const body = '# 向前 Forward · 当前路径与验证计划\n\n' +
      '导出日期：' + localDateString(new Date()) + '\n\n' +
      '这是一份可调整的条件式计划，不代表已取得收入或已完成现实验证。\n\n' +
      '## 当前选择\n\n' + path.name + '\n\n' + path.description + '\n\n' +
      path.details.map(([label, value]) => '- ' + label + '：' + value).join('\n') +
      '\n\n## 同一本时间账\n\n' +
      '- 每周可用：' + time.capacity + '小时\n- 职业准备：' + time.career + '小时\n' +
      '- 服务验证：' + time.service + '小时\n- 学习与保留选项：' + time.learning + '小时\n' +
      '- 已分配：' + total + '小时；' + (total > time.capacity ? '超出预算，需先取舍。' : '未超出工时预算。') +
      '\n\n## 我暂缓什么\n\n待本人填写。\n\n## 什么证据会使我改道\n\n待本人填写，并结合真实现金和到期义务。\n\n' +
      experimentMarkdown(getExperiment()).replace(/^# .*?\n/, '## 第一张验证卡\n') +
      '\n\n本导出不包含现金输入。需要现金情景时，请在现金页单独导出CSV。\n';
    download('forward-plan-' + localDateString(new Date()) + '.md', body);
    toast('当前路径与验证计划已导出，未包含现金输入。');
  }

  function init() {
    $$('[data-view]').forEach(button => button.addEventListener('click', event => { event.preventDefault(); showView(button.dataset.view, true); }));
    $$('[data-go]').forEach(button => button.addEventListener('click', event => { event.preventDefault(); showView(button.dataset.go, true); }));
    $$('[data-path]').forEach(button => button.addEventListener('click', () => { choosePath(button.dataset.path); previewExperiment(); }));
    ['weekly-hours', 'hours-career', 'hours-service', 'hours-learning'].forEach(id => { if ($(id)) $(id).addEventListener('input', updateTime); });
    choosePath('career');
    updateTime();
    if ($('cash-form')) {
      if ($('cash-start') && !$('cash-start').value) $('cash-start').value = localDateString(new Date());
      $('cash-form').addEventListener('submit', updateCash);
      $('cash-form').addEventListener('input', updateCash);
      $('cash-form').addEventListener('change', updateCash);
      updateCash();
    }
    if ($('export-cash')) $('export-cash').addEventListener('click', exportCash);
    loadExperiment();
    if ($('experiment-form')) {
      $('experiment-form').addEventListener('submit', saveExperiment);
      $('experiment-form').addEventListener('input', event => {
        if (event.target && event.target.removeAttribute) event.target.removeAttribute('aria-invalid');
        previewExperiment(); text('saved-state', '有未保存的修改。点击保存后才会更新本地记录。');
      });
    }
    if ($('save-experiment')) $('save-experiment').addEventListener('click', saveExperiment);
    if ($('export-experiment')) $('export-experiment').addEventListener('click', () => {
      const record = getExperiment();
      if (!validateExperiment(record)) return;
      download('forward-experiment-' + localDateString(new Date()) + '.md', experimentMarkdown(record));
      toast('验证卡已导出到本机。');
    });
    if ($('export-plan')) $('export-plan').addEventListener('click', exportPlan);
    if ($('clear-local')) $('clear-local').addEventListener('click', () => {
      if ($('clear-confirm')) { $('clear-confirm').hidden = false; if ($('confirm-clear')) $('confirm-clear').focus(); }
    });
    if ($('cancel-clear')) $('cancel-clear').addEventListener('click', () => {
      if ($('clear-confirm')) $('clear-confirm').hidden = true;
      if ($('clear-local')) $('clear-local').focus();
    });
    if ($('confirm-clear')) $('confirm-clear').addEventListener('click', () => {
      try {
        global.localStorage.removeItem(EXPERIMENT_KEY);
        text('saved-state', '已清除本站保存的验证卡。当前编辑内容仍在页面中，刷新后恢复示例。');
        toast('仅清除了本站保存的验证卡。');
      } catch (_) { toast('浏览器暂不允许访问本地存储。'); }
      if ($('clear-confirm')) $('clear-confirm').hidden = true;
      if ($('clear-local')) $('clear-local').focus();
    });
    if ($('library-search')) $('library-search').addEventListener('input', renderLibrary);
    if ($('library-filter')) $('library-filter').addEventListener('change', renderLibrary);
    $$('[data-kind]').forEach(button => button.addEventListener('click', () => {
      if (['sources', 'repos'].includes(button.dataset.kind)) { state.kind = button.dataset.kind; renderLibrary(); }
    }));
    renderLibrary();
    const hashView = global.location ? global.location.hash.slice(1) : '';
    showView(['overview', 'paths', 'cash', 'experiment', 'library'].includes(hashView) ? hashView : 'overview', false);
    global.addEventListener('hashchange', () => {
      const view = global.location.hash.slice(1);
      if (view !== state.view) showView(view, true);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window !== 'undefined' ? window : globalThis);
