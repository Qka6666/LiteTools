/**
 * JSON 处理工具 · 交互主逻辑
 * 依赖：lib/highlight.min.js（代码高亮）、lib/json-utils.js（解析与转换内核）
 */
(function () {
    'use strict';

    var U = window.JSONUtils;

    /* ---------------- DOM ---------------- */
    var $ = function (sel) { return document.querySelector(sel); };

    var app = $('#app');
    var srcEl = $('#src');
    var srcHl = $('#srcHl');
    var resultEl = $('#result');
    var emptyEl = $('#empty');
    var errorEl = $('#resultError');
    var errorMsgEl = $('#resultErrorMsg');
    var errorDetailEl = $('#resultErrorDetail');
    var resultModeEl = $('#resultMode');
    var statusPill = $('#statusPill');
    var statusText = $('#statusText');
    var statText = $('#statText');

    /* ---------------- 状态 ---------------- */
    var state = {
        resultText: '',
        resultMode: 'json',   // json | text | raw
        errorIndex: -1,       // 出错位置在源文本中的下标，用于「定位」
        foldedPaths: {},      // 已折叠节点路径（按路径记忆，重渲染后保持）
        resultValue: undefined, // 当前结果对应的 JS 值，供 JS 过滤
        filterExpr: '',       // 当前过滤表达式
        cmpDiffList: [],      // 对比差异列表
        cmpFilter: 'all',     // 当前差异筛选类型
        cmpCompared: false,   // 是否已执行过对比（用于区分「待对比」与「无差异」）
        chainText: '',        // 链式基准：上一次操作的输出，作为下一次操作的输入
        filterText: '',       // 当前过滤结果文本
        filterValue: undefined, // 当前过滤结果值（用于压缩复制）
        pendingRange: null,   // 结果来自选区时记录范围，用于「应用到输入」
        history: [],
        activePane: 'result',
        hits: { source: [], result: [] },
        find: {
            source: { open: false, keyword: '', caseSensitive: false, index: 0 },
            result: { open: false, keyword: '', caseSensitive: false, index: 0 }
        },
        searchNodes: [],        // 结果区可搜索文本节点缓存（每次搜索时重建，避免全量 TreeWalker）
        lastResultMarks: []     // 上一次结果搜索创建的 <mark> 列表，用于「增量」清除（替代全量 querySelectorAll）
    };

    /* ---------------- 通用工具 ---------------- */
    function debounce(fn, wait) {
        var timer = null;
        return function () {
            var args = arguments, self = this;
            clearTimeout(timer);
            timer = setTimeout(function () { fn.apply(self, args); }, wait);
        };
    }

    function escapeHtml(str) {
        return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function toast(message, type) {
        var layer = $('#toastLayer');
        var item = document.createElement('div');
        item.className = 'toast' + (type ? ' ' + type : '');
        var dot = document.createElement('i');
        dot.className = 'tdot';
        var span = document.createElement('span');
        span.textContent = message;
        item.appendChild(dot);
        item.appendChild(span);
        layer.appendChild(item);
        while (layer.children.length > 3) layer.removeChild(layer.firstChild);
        setTimeout(function () {
            item.classList.add('out');
            setTimeout(function () { if (item.parentNode) item.parentNode.removeChild(item); }, 200);
        }, 2200);
    }

    /* ---------------- 源码快照 / 撤销 ---------------- */
    function pushHistory(value, start, end) {
        // 与上一条相同则不重复记录，避免历史里堆积无意义项
        var last = state.history[state.history.length - 1];
        if (last && last.value === value) return;
        state.history.push({ value: value, start: start, end: end });
        if (state.history.length > 60) state.history.shift();
        updateUndoState();
    }

    /** 在改动源文本前记录当前状态 */
    function snapshot() {
        pushHistory(srcEl.value, srcEl.selectionStart, srcEl.selectionEnd);
    }

    /** 程序化改写源文本（非用户输入）时同步输入基线，避免误记历史 */
    function syncTypedBaseline() {
        lastTypedValue = srcEl.value;
    }

    /**
     * 输入过程中的快照：记录「改动前」的值
     * input 事件触发时内容已变，用 lastTypedValue 保存上一次的文本用于入栈
     */
    var lastTypedValue = '';

    function onSourceInput() {
        if (state.chainText) setChain('');
        updateStats();
        analyzeDebounced();

        // 源文本变了：若源区搜索仍打开，按新内容重算高亮
        if (state.find.source.open && state.find.source.keyword) {
            state.hits.source = buildSourceHits(state.find.source.keyword, state.find.source.caseSensitive);
            renderSourceHighlights(state.hits.source, state.find.source.keyword, state.find.source.index);
        }

        // 把「输入前」的文本记入历史（连续输入会被 pushHistory 去重合并）
        if (lastTypedValue !== srcEl.value) {
            pushHistory(lastTypedValue, srcEl.selectionStart, srcEl.selectionEnd);
            lastTypedValue = srcEl.value;
        }
    }

    /**
     * 是否为可输入的文本控件（不含 CM6 这类 contenteditable）
     * 这些控件由浏览器自行维护撤销栈
     */
    function isTextInput(el) {
        if (!el) return false;
        var tag = el.tagName;
        if (tag === 'TEXTAREA') return true;
        if (tag === 'INPUT') {
            var t = (el.getAttribute('type') || 'text').toLowerCase();
            return ['text', 'search', 'url', 'email', 'tel', 'password', 'number'].indexOf(t) > -1;
        }
        return false;
    }

    /**
     * 焦点是否落在「源文本框以外」的输入控件上（过滤框 / 查找框 / CM6 编辑器）
     * 此时应交由该控件自己的撤销栈处理，不能被源文本的撤销逻辑劫持
     */
    function isOtherInputFocused() {
        var el = document.activeElement;
        if (!el || el === document.body || el === srcEl) return false;
        // CM6 编辑器内部（contenteditable）由编辑器自身的 history 处理
        if (el.closest && el.closest('.cm-editor')) return true;
        return isTextInput(el);
    }

    function undo() {
        if (!state.history.length) { toast('没有可撤销的操作', 'err'); return; }
        var last = state.history.pop();
        // 记录当前值，便于「重做」语义下再次撤销时回到这里
        srcEl.value = last.value;
        lastTypedValue = last.value;
        updateUndoState();
        analyze(true);
        try {
            srcEl.focus();
            srcEl.setSelectionRange(last.start, last.end);
        } catch (e) { /* 忽略选区恢复失败 */ }
        toast('已撤销上一步改动');
    }

    function updateUndoState() {
        $('#btnUndo').disabled = state.history.length === 0;
    }

    /* ---------------- 结果渲染 ---------------- */
    var foldInfo = { containers: [] };

    /**
     * 用 hljs 高亮一段 JSON 文本
     * 必须显式指定 language：不指定时 hljs 会自动嗅探语法，小体积 JSON
     * 常被识别成 CSS，键名变成 hljs-selector-tag，配色错乱且 HTML 结构不可预期
     */
    function highlightHtml(text) {
        try { return hljsJson(text); } catch (e) { return escapeHtml(text); }
    }

    /** hljs 的 json 语法已把键名标成 hljs-attr（键色）、字符串值标成 hljs-string（值色），无需二次标注 */
    function hljsJson(text) {
        return hljs.highlight(text, { language: 'json', ignoreIllegals: true }).value;
    }

    /** 生成每行的高亮 HTML 片段 */
    function highlightFragments(text, canHighlight) {
        if (canHighlight && window.hljs && text.length < 300000) {
            try { return hljsJson(text).split('\n'); } catch (e) { /* 高亮失败则退回纯文本 */ }
        }
        return text.split('\n').map(escapeHtml);
    }

    /** 由格式化文本推断层级：容器行可折叠，其余行记录所属祖先容器 */
    function analyzeStructure(text, fragments) {
        var rawLines = text.split('\n');
        var containers = [];
        var counts = {};
        var stack = [];
        var rows = [];

        for (var i = 0; i < rawLines.length; i++) {
            var trimmed = rawLines[i].replace(/^\s+/, '');
            var owners = stack.map(function (c) { return c.id; });

            // 统计父容器的直接子项数（容器的结束行不计入自身子项）
            var isCloseLine = /^[}\]]/.test(trimmed);
            if (!isCloseLine && owners.length) {
                var pid = owners[owners.length - 1];
                counts[pid] = (counts[pid] || 0) + 1;
            }

            if (isCloseLine) {                      // 容器结束行
                stack.pop();
                rows.push({ content: fragments[i], owners: owners, foldId: null });
                continue;
            }

            var inlineClosed = /^[{\[].*[}\]]\s*,?$/.test(trimmed);   // 同行闭合的空容器
            if (/[{[]$/.test(trimmed) && !inlineClosed) {              // 容器开始行
                var parent = owners.length ? containers[owners[owners.length - 1]] : null;
                var keyMatch = /^"((?:[^"\\]|\\.)*)"\s*:/.exec(trimmed);
                var key = keyMatch ? keyMatch[1] : null;
                var idx = parent ? (counts[parent.id] || 1) - 1 : 0;
                var seg = key !== null ? key : '[' + idx + ']';
                var path = parent ? (parent.isArray ? parent.path + seg : parent.path + '.' + seg)
                                  : (key !== null ? key : seg);
                var id = containers.length;
                containers.push({ id: id, path: path, isArray: /\[$/.test(trimmed) });
                stack.push({ id: id, path: path });
                rows.push({ content: fragments[i], owners: owners, foldId: id });
                continue;
            }

            rows.push({ content: fragments[i], owners: owners, foldId: null });
        }

        return { rows: rows, containers: containers, counts: counts };
    }

    function rowHtml(lineNo, content, owners, foldId, summary, isArray) {
        var isFoldable = foldId !== null && foldId !== undefined;
        var attrs = ' data-line="' + lineNo + '"';
        if (owners && owners.length) attrs += ' data-owners="' + owners.join(' ') + '"';
        if (isFoldable) attrs += ' data-fold-id="' + foldId + '"';

        var twisty = isFoldable
            ? '<i class="twisty" title="折叠 / 展开"><svg width="9" height="9" viewBox="0 0 16 16"><path d="M2.5 5h11L8 12z"/></svg></i>'
            : '<i class="twisty"></i>';
        // 折叠摘要按容器类型带前缀：对象→「对象内 N 个字段」，数组→「数组内 N 个元素」
        var tail = '';
        if (isFoldable) {
            var label = isArray ? '数组内' : '对象内';
            var unit = isArray ? '个元素' : '个字段';
            tail = '<span class="fold-summary"> … ' + label + summary + unit + ' </span>';
        }

        return '<div class="code-line' + (isFoldable ? ' foldable' : '') + '"' + attrs + '>' +
            '<span class="gutter"><span class="ln">' + lineNo + '</span>' + twisty + '</span>' +
            '<code class="hljs">' + content + tail + '</code></div>';
    }

    function buildRows(text, structured) {
        var fragments = highlightFragments(text, structured);

        if (!structured) {
            foldInfo.containers = [];
            var plain = '';
            for (var i = 0; i < fragments.length; i++) {
                plain += rowHtml(i + 1, fragments[i], null, null, 0);
            }
            return plain;
        }

        var info = analyzeStructure(text, fragments);
        var html = '';
        for (var j = 0; j < info.rows.length; j++) {
            var r = info.rows[j];
            var isArr = r.foldId !== null && r.foldId !== undefined && info.containers[r.foldId].isArray;
            html += rowHtml(j + 1, r.content, r.owners, r.foldId, info.counts[r.foldId] || 0, isArr);
        }
        foldInfo.containers = info.containers;
        return html;
    }

    /** 依据折叠路径集合刷新行的显示/隐藏 */
    function applyFoldState() {
        var foldedIds = {};
        foldInfo.containers.forEach(function (c) {
            if (state.foldedPaths[c.path]) foldedIds[c.id] = true;
        });
        Array.prototype.forEach.call(resultEl.querySelectorAll('.code-line'), function (line) {
            line.classList.remove('folded', 'folded-hidden');
            var fid = line.getAttribute('data-fold-id');
            if (fid !== null && foldedIds[fid]) line.classList.add('folded');
            var owners = (line.getAttribute('data-owners') || '').split(' ');
            for (var i = 0; i < owners.length; i++) {
                if (owners[i] && foldedIds[owners[i]]) { line.classList.add('folded-hidden'); break; }
            }
        });
    }

    /** 折叠 / 展开某个容器 */
    function toggleFold(id) {
        var c = foldInfo.containers[id];
        if (!c) return;
        if (state.foldedPaths[c.path]) delete state.foldedPaths[c.path];
        else state.foldedPaths[c.path] = true;
        applyFoldState();
        refreshResultFind();
    }

    /** 搜索跳转时，自动展开被折叠的祖先 */
    function ensureVisible(node) {
        var line = node.closest ? node.closest('.code-line') : null;
        if (!line || !line.classList.contains('folded-hidden')) return;
        var owners = (line.getAttribute('data-owners') || '').split(' ');
        var changed = false;
        owners.forEach(function (id) {
            var c = foldInfo.containers[id];
            if (c && state.foldedPaths[c.path]) { delete state.foldedPaths[c.path]; changed = true; }
        });
        if (changed) applyFoldState();
    }

    function setResult(text, mode, value) {
        state.resultText = text || '';
        state.resultMode = mode;
        state.resultValue = value;
        resultModeEl.textContent =
            mode === 'json' ? 'JSON 视图' : (mode === 'text' ? '文本视图' : '原文（未解析）');

        if (!state.resultText) {
            resultEl.innerHTML = '';
            foldInfo.containers = [];
            emptyEl.classList.add('show');
        } else {
            emptyEl.classList.remove('show');
            var structured = mode === 'json';
            resultEl.innerHTML = buildRows(state.resultText, structured);
            if (structured) applyFoldState();
        }
        refreshResultFind();
        refreshResultCopyButtons();
        if (state.filterExpr) runFilter();   // 结果变化后自动重算过滤
    }

    /* ---------------- 状态栏 ---------------- */
    function setStatus(kind, text) {
        statusPill.className = 'status-pill' + (kind ? ' ' + kind : '');
        statusText.textContent = text;
    }

    /**
     * title 为简短主提示（可省略），detail 为换行显示的补充说明
     * tone: 'error'（红色，默认） | 'info'（蓝色，用于说明已自动做了什么）
     */
    function showError(title, detail, index, tone) {
        var btn = $('#btnLocateError');
        errorEl.classList.toggle('info', tone === 'info');
        if (!title) {
            errorEl.classList.remove('show');
            state.errorIndex = -1;
            btn.classList.add('hidden');
            return;
        }
        errorMsgEl.textContent = title;
        errorDetailEl.textContent = detail || '';
        errorDetailEl.style.display = detail ? '' : 'none';
        errorEl.classList.add('show');
        state.errorIndex = (typeof index === 'number' && index >= 0) ? index : -1;
        btn.classList.toggle('hidden', state.errorIndex < 0);
    }

    function updateStats() {
        var text = srcEl.value;
        var lines = text ? text.split('\n').length : 0;
        statText.textContent = text.length + ' 字符 · ' + lines + ' 行';
    }

    /* ---------------- 核心：解析源文本 ---------------- */
    function analyze(silent) {
        var text = srcEl.value;
        updateStats();

        if (!text.trim()) {
            showError('');
            setStatus('idle', '等待输入');
            setResult('', 'raw');
            return;
        }

        var parsed = U.parseTolerant(text);
        if (parsed.ok) {
            if (parsed.mode === 'partial') {
                // 内容不完整：能恢复的部分照常格式化，并提示出错行与补全内容
                setStatus('partial', '部分解析 · 已自动补全');
                showPartial(parsed, parsed.error ? parsed.error.index : -1, expandNote(parsed));
            } else if (parsed.mode === 'repaired') {
                showError('');
                setStatus('repaired', '非标准 JSON · 已自动修正');
                if (parsed.expanded) {
                    showError('已展开 ' + parsed.expanded + ' 处字符串中的嵌套 JSON',
                        '这些字段原本是 JSON 字符串，已就地展开为可折叠的结构', -1, 'info');
                }
            } else if (parsed.mode === 'escaped') {
                // 源文本是转义后的 JSON：还原预览，并说明自动做了哪些处理
                setStatus('escaped', '已转义 JSON · 已还原预览');
                setResult(U.pretty(parsed.value), 'json', parsed.value);
                var escFixes = parsed.fixes || [];
                var escDetail = (escFixes.length
                    ? ('已自动去转义，并' + escFixes.join('、') + '，可识别的内容已照常格式化')
                    : '源文本是转义后的 JSON，已自动去转义并还原为可读格式') + expandNote(parsed);
                showError('已自动去转义并还原预览',
                    escDetail + '；点「去转义」输出结果，或点「应用到输入」写回',
                    -1, 'info');
            } else {
                showError('');
                setStatus('valid', '有效标准 JSON');
                if (parsed.expanded) {
                    showError('已展开 ' + parsed.expanded + ' 处字符串中的嵌套 JSON',
                        '这些字段原本是 JSON 字符串，已就地展开为可折叠的结构，复制/导出的也是展开后的内容',
                        -1, 'info');
                }
            }
            setResult(U.pretty(parsed.value), 'json', parsed.value);
        } else {
            var err = parsed.error || { message: '无法解析为 JSON' };
            var errLoc = err.line ? ('第 ' + err.line + ' 行第 ' + err.column + ' 列') : '未定位到具体位置';
            showError(errLoc + ' · ' + err.message,
                '可点「修复」尝试自动补全，或点「定位」跳到出错处', err.index);
            setStatus('invalid', '无法解析为 JSON');
            setResult(text, 'raw', text);
        }
        if (silent) { /* 撤销等场景不需要提示 */ }
    }

    var analyzeDebounced = debounce(function () { analyze(true); }, 250);

    /* ---------------- 取值：选区优先 ---------------- */
    function getTarget() {
        var start = srcEl.selectionStart;
        var end = srcEl.selectionEnd;
        if (start !== null && end !== null && end > start) {
            return { text: srcEl.value.slice(start, end), range: { start: start, end: end } };
        }
        return { text: srcEl.value, range: null };
    }

    function setSourceValue(value) {
        snapshot();
        srcEl.value = value;
        lastTypedValue = value;
        updateStats();
        analyze(true);
    }

    /* ---------------- 功能按钮 ---------------- */
    var actions = {
        format: function () {
            var target = getActionTarget();
            var parsed = U.parseTolerant(target.text);
            if (!parsed.ok) {
                // 选区不是完整 JSON 时退回整篇
                if (target.range) {
                    parsed = U.parseTolerant(srcEl.value);
                    state.pendingRange = null;
                }
                if (!parsed.ok) { toast('内容无法解析为 JSON', 'err'); return; }
            } else {
                state.pendingRange = target.range;
            }
            var text = maybeUnicode(U.pretty(parsed.value), target.text);
            setResult(text, 'json', parsed.value);
            setChain(text);
            toast('已格式化' + (target.chained ? '（基于上一次结果）' : '') + '，可点「应用到输入」写回', 'ok');
        },

        minify: function () {
            var target = getActionTarget();
            var parsed = U.parseTolerant(target.text);
            if (!parsed.ok) {
                parsed = U.parseTolerant(srcEl.value);
                if (!parsed.ok) { toast('内容无法解析为 JSON', 'err'); return; }
                state.pendingRange = null;
            } else {
                state.pendingRange = target.range;
            }
            var text = maybeUnicode(U.minify(parsed.value), target.text);
            setResult(text, 'json', parsed.value);
            setChain(text);
            toast('已压缩为一行' + (target.chained ? '（基于上一次结果）' : ''), 'ok');
        },

        repair: function () {
            var text = srcEl.value;
            if (!text.trim()) { toast('内容为空', 'err'); return; }
            var r = U.parseTolerant(text);
            if (!r.ok) {
                toast('未能自动修复该内容', 'err');
                return;
            }
            if (!r.fixes || !r.fixes.length) {
                toast('内容已是标准 JSON，无需修复');
                return;
            }
            snapshot();
            srcEl.value = U.pretty(r.value);
            lastTypedValue = srcEl.value;
            state.pendingRange = null;
            setChain('');
            updateStats();
            analyze(true);
            toast('已修复：' + r.fixes.join('、'), 'ok');
        },

        // 转义 / 编码类：先把 JSON 压成单行，避免结果里混入 \n
        escape: function () { runText(compactThen(U.escapeJson), 'JSON 转义'); },
        urlEncode: function () { runText(compactThen(U.urlEncode), 'URL 编码'); },
        cn2Unicode: function () { runText(compactThen(U.cn2Unicode), '中文 → Unicode'); },

        // 还原类：结果若是合法 JSON，直接按 JSON 高亮展示
        unescape: function () { runText(U.unescapeJson, 'JSON 去转义', { tryJson: true }); },
        urlDecode: function () { runText(U.urlDecode, 'URL 解码', { tryJson: true }); },
        unicode2Cn: function () { runText(U.unicode2Cn, 'Unicode → 中文', { tryJson: true }); },

        apply: function () {
            if (!state.resultText) { toast('结果为空，无内容可应用', 'err'); return; }
            var range = state.pendingRange;
            snapshot();
            if (range) {
                var value = srcEl.value;
                srcEl.value = value.slice(0, range.start) + state.resultText + value.slice(range.end);
                state.pendingRange = null;
            } else {
                srcEl.value = state.resultText;
            }
            lastTypedValue = srcEl.value;
            // 应用后重新按当前源文本刷新，并结束链式（源文本成为新的起点）
            setChain('');
            updateStats();
            analyze(true);
            toast('已写回源文本');
        },

        copy: function () {
            var text = state.resultText || srcEl.value;
            if (!text) { toast('没有可复制的内容', 'err'); return; }
            copyToClipboard(text).then(function (ok) {
                toast(ok ? '已复制到剪贴板' : '复制失败，请手动选择复制', ok ? 'ok' : 'err');
            });
        },

        exportFile: function () {
            var text = state.resultText || srcEl.value;
            if (!text) { toast('没有可导出的内容', 'err'); return; }
            if (typeof window.saveContentToFile === 'function') {
                Promise.resolve(window.saveContentToFile(text))
                    .then(function (done) { if (done) toast('已导出为文件', 'ok'); })
                    .catch(function () { fallbackDownload(text); });
            } else {
                fallbackDownload(text);
            }
        },

        clear: function () {
            if (!srcEl.value) return;
            snapshot();
            srcEl.value = '';
            lastTypedValue = '';
            state.pendingRange = null;
            setChain('');
            updateStats();
            showError('');
            setStatus('idle', '等待输入');
            setResult('', 'raw');
            toast('已清空');
        },

        sample: function () {
            snapshot();
            srcEl.value = U.sampleText();
            lastTypedValue = srcEl.value;
            state.pendingRange = null;
            setChain('');
            updateStats();
            analyze(true);
            toast('已载入示例 JSON', 'ok');
        },

        fullscreen: function () {
            app.classList.toggle('fullscreen');
            if (app.classList.contains('fullscreen')) refreshResultFind();
        }
    };

    /** 把字符串中的非 ASCII 字符转成 \uXXXX */
    function toUnicodeEscapes(s) {
        return s.replace(/[\u0080-\uffff]/g, function (ch) {
            return '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4);
        });
    }

    /** 输入里含 \uXXXX 时，输出保持转义形式（避免中文被还原） */
    function maybeUnicode(text, sourceText) {
        return hasUnicodeEscape(sourceText) ? toUnicodeEscapes(text) : text;
    }

    /**
     * 操作取输入：优先用「上一次操作的输出」（链式），否则取源文本（支持选区）
     */
    function getActionTarget() {
        if (state.chainText) {
            return { text: state.chainText, range: null, chained: true };
        }
        return getTarget();
    }

    /** 设置链式基准并刷新结果栏标识 */
    function setChain(text) {
        state.chainText = text || '';
        refreshModeLabel();
    }

    function refreshModeLabel() {
        var base = state.resultMode === 'json' ? 'JSON 视图'
            : (state.resultMode === 'text' ? '文本视图' : '原文（未解析）');
        resultModeEl.textContent = base + (state.chainText ? ' · 链式' : '');
    }

    /** 严格判断文本是否为「对象/数组型 JSON」（不做容错，避免把转义串误判为 JSON） */
    function tryParseJsonObject(text) {
        try {
            var v = U.parseLossless(text);
            return (v !== null && typeof v === 'object' && !U.isRawNumber(v)) ? v : null;
        } catch (e) { return null; }
    }

    /** 文本中是否含有 \uXXXX 转义序列 */
    function hasUnicodeEscape(text) {
        return /\\[uU][0-9a-fA-F]{4}/.test(text);
    }

    /** 格式化但保留 \uXXXX 形式（用于「中文 → Unicode」的结果展示） */
    function stringifyKeepUnicode(value) {
        var s = U.stringify(value, 2);
        return s.replace(/[\u0080-\uffff]/g, function (ch) {
            return '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4);
        });
    }

    /**
     * 转换前：仅当输入是「对象或数组型 JSON」时才压缩为单行
     * 避免把普通文本（如 a"b）误判成 JSON 字符串而多做一次压缩
     */
    function compactThen(fn) {
        return function (text) {
            var head = text.replace(/^\s+/, '').charAt(0);
            if (head === '{' || head === '[') {
                var parsed = U.parseTolerant(text);
                if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
                    return fn(U.minify(parsed.value));
                }
            }
            return fn(text);
        };
    }

    /** 内容不完整时的提示：主标题给行列，详情说明已做的补全 */
    function showPartial(parsed, index, extra) {
        var pe = parsed.error || {};
        var fixes = parsed.fixes || [];
        var loc = pe.line ? ('第 ' + pe.line + ' 行第 ' + pe.column + ' 列') : '未定位到具体位置';
        showError(loc + ' · ' + (pe.message || '内容不完整'),
            (fixes.length ? '已自动' + fixes.join('、') + '，' : '') + '可识别的内容已照常格式化' + (extra || ''),
            typeof index === 'number' ? index : -1);
    }

    /** “字符串里的 JSON 被展开”的提示文案（无展开时返回空串） */
    function expandNote(parsed) {
        return parsed.expanded ? ('，并展开 ' + parsed.expanded + ' 处字符串中的嵌套 JSON') : '';
    }

    /**
     * opts.tryJson：还原类操作的结果若是 JSON（含残缺可补全的），都按 JSON 高亮展示
     * 所有转换类操作都基于「链式基准」继续，并保留 \u 转义，除非用户主动还原
     */
    function runText(fn, label, opts) {
        var target = getActionTarget();
        if (!target.text) { toast('没有可处理的内容', 'err'); return; }
        state.pendingRange = target.range;
        var out = fn(target.text);
        var asJson = false;
        var chainOut = out;

        if (opts && opts.tryJson) {
            var parsed = U.parseTolerant(out);
            // 只接受对象/数组型结果，避免把普通文本误当 JSON 格式化
            if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
                // 还原类（Unicode→中文 等）明确得到真实对象，用普通格式化
                var prettyText = U.pretty(parsed.value);
                setResult(prettyText, 'json', parsed.value);
                if (parsed.mode === 'partial') {
                    showPartial(parsed, -1); // 结果来自转换后文本，不在源文本定位
                } else {
                    showError('');
                }
                chainOut = prettyText;
                asJson = true;
            }
        }
        // 编码类（转义/URL 编码/中文→Unicode）：输出若仍是合法 JSON，保留 \u 转义展示
        if (!asJson) {
            var obj = tryParseJsonObject(out);
            if (obj) {
                var keepText = hasUnicodeEscape(out) ? stringifyKeepUnicode(obj) : U.pretty(obj);
                setResult(keepText, 'json', obj);
                chainOut = keepText;
                asJson = true;
            }
        }
        if (!asJson) setResult(out, 'text', out);

        setChain(chainOut);
        toast(label + '完成' + (target.chained ? '（基于上一次结果）' : (target.range ? '（选区）' : '（全文）')), 'ok');
    }

    function fallbackDownload(text) {
        try {
            var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = 'json_export.txt';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
            toast('已导出为 json_export.txt', 'ok');
        } catch (err) {
            toast('导出失败：' + err.message, 'err');
        }
    }

    function copyToClipboard(text) {
        if (navigator.clipboard && window.isSecureContext) {
            return navigator.clipboard.writeText(text).then(function () { return true; },
                function () { return legacyCopy(text); });
        }
        return Promise.resolve(legacyCopy(text));
    }

    function legacyCopy(text) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        return ok;
    }

    /* ---------------- JS 过滤 ---------------- */

    /**
     * 构造求值函数：
     * - this / $ 指向当前结果值
     * - 以 . 或 [ 开头的链式写法自动补上根对象（.a.b / [0][1] / .map(x=>x.val)）
     * - 也支持完整表达式与 return 语句
     */
    function buildFilterFn(expr) {
        var src = expr.replace(/\bthis\b/g, '$');
        if (/^[.\[]/.test(src)) src = '$' + src;
        var body = /^return\b/.test(src) ? src : 'return (' + src + ')';
        return new Function('$', body);
    }

    function typeLabel(value) {
        if (value === null) return 'null';
        if (U.isRawNumber(value)) return 'number';
        if (Array.isArray(value)) return 'array(' + value.length + ')';
        var t = typeof value;
        if (t === 'object') return 'object(' + Object.keys(value).length + ' 键)';
        return t;
    }

    /* ---------------- 复制菜单 ---------------- */

    /** 打开浮层菜单（items: [{ label, action }]） */
    function openMenu(anchor, items) {
        var menu = $('#copyMenu');
        menu.innerHTML = '';
        items.forEach(function (item) {
            var btn = document.createElement('button');
            btn.className = 'menu-item';
            btn.type = 'button';
            btn.textContent = item.label;
            btn.addEventListener('click', function () {
                closeMenu();
                item.action();
            });
            menu.appendChild(btn);
        });

        menu.classList.add('open');
        var rect = anchor.getBoundingClientRect();
        var mw = menu.offsetWidth || 172;
        var mh = menu.offsetHeight || 72;
        var left = Math.min(rect.right - mw, (window.innerWidth || 1024) - mw - 8);
        if (left < 8) left = 8;
        var top = rect.bottom + 4;
        if (top + mh > (window.innerHeight || 768) - 8) top = Math.max(8, rect.top - mh - 4);
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
    }

    function closeMenu() {
        var menu = $('#copyMenu');
        menu.classList.remove('open');
        menu.innerHTML = '';
    }

    function copyText(text, label) {
        if (!text) { toast('没有可复制的内容', 'err'); return; }
        copyToClipboard(text).then(function (ok) {
            toast(ok ? (label + '已复制到剪贴板') : '复制失败，请手动选择复制', ok ? 'ok' : 'err');
        });
    }

    /** 值是对象/数组时给出压缩（单行）JSON，否则返回 null */
    function compactOf(value) {
        if (value !== null && value !== undefined && typeof value === 'object' && !U.isRawNumber(value)) {
            try {
                var s = U.stringify(value);
                if (s) return s;
            } catch (e) { /* 循环引用等，忽略 */ }
        }
        return null;
    }

    function openSourceCopyMenu(anchor) {
        var text = srcEl.value;
        var items = [{ label: '复制源文本', action: function () { copyText(text, '源文本'); } }];
        var parsed = U.parseTolerant(text);
        if (parsed.ok) {
            items.push({
                label: '复制压缩 JSON（单行）',
                action: function () { copyText(U.minify(parsed.value), '压缩 JSON'); }
            });
        }
        openMenu(anchor, items);
    }

    function refreshResultCopyButtons() {
        var compactBtn = $('#btnCopyCompact');
        if (!compactBtn) return;
        var ok = compactOf(state.resultValue) !== null;
        compactBtn.disabled = !ok;
        compactBtn.title = ok ? '复制压缩后的单行 JSON' : '当前结果不是对象/数组，无法压缩复制';
    }

    function openFilterCopyMenu(anchor) {
        var items = [{
            label: '复制当前结果',
            action: function () { copyText(state.filterText, '结果'); }
        }];
        var compact = compactOf(state.filterValue);
        if (compact !== null) {
            items.push({
                label: '复制压缩 JSON（单行）',
                action: function () { copyText(compact, '压缩 JSON'); }
            });
        }
        openMenu(anchor, items);
    }

    /** 把 JSON 文本转成带高亮标记的 HTML（输入来自 textContent，已转义，安全） */
    function highlightJsonToHtml(text) {
        if (!window.hljs || text.length > 300000) return escapeHtml(text);
        return highlightHtml(text);
    }

    function showFilterOut(text, isError, label, kind) {
        var el = $('#filterOut');
        el.innerHTML = '';

        var head = document.createElement('div');
        head.className = 'fhead';
        var info = document.createElement('span');
        info.textContent = label || (isError ? '执行失败' : '结果');
        head.appendChild(info);

        if (!isError) {
            var copyBtn = document.createElement('button');
            copyBtn.className = 'mini';
            copyBtn.textContent = '复制';
            copyBtn.textContent = '复制 ▾';
            copyBtn.title = '复制当前结果 / 压缩 JSON';
            copyBtn.addEventListener('click', function (event) {
                event.stopPropagation();
                openFilterCopyMenu(copyBtn);
            });
            head.appendChild(copyBtn);
        }

        var pre = document.createElement('pre');
        if (isError) {
            pre.className = 'ferr';
            pre.textContent = text;
        } else if (kind === 'json') {
            pre.innerHTML = highlightJsonToHtml(text);   // JSON 走语法高亮
        } else {
            pre.className = 'filter-' + kind;            // 其它类型按语义着色
            pre.textContent = text;
        }

        el.appendChild(head);
        el.appendChild(pre);
        el.classList.add('show');
    }

    function hideFilterOut() {
        var el = $('#filterOut');
        el.classList.remove('show');
        el.innerHTML = '';
    }

    var runFilterDebounced = debounce(runFilter, 260);

    function runFilter() {
        var input = $('#filterInput');
        var expr = input.value.trim();
        if (!expr) {
            state.filterExpr = '';
            state.filterText = '';
            state.filterValue = undefined;
            hideFilterOut();
            return;
        }
        state.filterExpr = expr;

        if (state.resultValue === undefined) {
            showFilterOut('当前没有可过滤的结果', true, '无法执行');
            return;
        }

        var value;
        try {
            value = buildFilterFn(expr)(state.resultValue);
        } catch (err) {
            showFilterOut((err && err.message) ? err.message : String(err), true, '表达式错误');
            return;
        }

        if (value === undefined) {
            showFilterOut('undefined（该路径不存在，或表达式没有返回值）', true, '无结果');
            return;
        }

        var text;
        if (typeof value === 'string' || typeof value === 'function') {
            text = String(value);
        } else {
            try {
                text = U.stringify(value, 2);
                if (text === undefined) text = String(value);
            } catch (e) {
                text = String(value);
            }
        }
        state.filterText = text;
        state.filterValue = value;
        var kind = U.isRawNumber(value) ? 'number'
            : ((value !== null && typeof value === 'object') ? 'json' : typeof value);
        showFilterOut(text, false, typeLabel(value) + ' · ' + text.length + ' 字符', kind);
    }

    /* ---------------- 查找 ---------------- */
    var findUI = {
        source: {
            bar: '#findSource', input: '#findSourceInput', count: '#findSourceCount'
        },
        result: {
            bar: '#findResult', input: '#findResultInput', count: '#findResultCount'
        }
    };

    function openFind(pane) {
        var other = pane === 'source' ? 'result' : 'source';
        closeFind(other);
        var conf = findUI[pane];
        $(conf.bar).classList.add('show');
        state.find[pane].open = true;
        state.activePane = pane;
        $(conf.input).focus();
        $(conf.input).select();
        runFind(pane);
    }

    function closeFind(pane) {
        var conf = findUI[pane];
        $(conf.bar).classList.remove('show');
        state.find[pane].open = false;
        state.find[pane].keyword = '';
        if (pane === 'result') clearResultHits();
        else clearSourceHighlights();
        state.hits[pane] = [];
        updateFindCount(pane, 0, 0);
    }

    function updateFindCount(pane, current, total) {
        var el = $(findUI[pane].count);
        el.textContent = total ? (current + 1) + '/' + total : '0/0';
        el.classList.toggle('empty', total === 0 && $(findUI[pane].input).value !== '');
    }

    /* --- 结果区：关键词高亮 --- */
    // 收集结果区所有可搜索文本节点（仅 .code-line 内）。替代每次重建的 TreeWalker + 每节点两次 closest()。
    function collectResultTextNodes() {
        state.searchNodes = [];
        var lines = resultEl.querySelectorAll('.code-line');
        Array.prototype.forEach.call(lines, function (line) {
            (function walk(n) {
                if (n.nodeType === 3) { state.searchNodes.push(n); return; }
                for (var i = 0; i < n.childNodes.length; i++) walk(n.childNodes[i]);
            })(line);
        });
    }

    // 增量清除：只还原上一次创建的 <mark>，并对受影响的父节点做局部 normalize，
    // 避免原来「全量 querySelectorAll('mark.find-hit') + 整树 normalize()」的开销。
    function clearResultHits() {
        var marks = state.lastResultMarks;
        if (!marks || !marks.length) return;
        var touched = [];
        Array.prototype.forEach.call(marks, function (mark) {
            var parent = mark.parentNode;
            if (!parent) return;
            parent.replaceChild(document.createTextNode(mark.textContent), mark);
            if (touched.indexOf(parent) === -1) touched.push(parent);
        });
        touched.forEach(function (p) { if (p.normalize) p.normalize(); });
        state.lastResultMarks = [];
    }

    function buildResultHits(keyword, caseSensitive) {
        clearResultHits();
        if (!keyword) { state.searchNodes = []; return []; }
        collectResultTextNodes();
        var needle = caseSensitive ? keyword : keyword.toLowerCase();
        var hits = [];
        state.searchNodes.forEach(function (node) {
            var text = node.nodeValue;
            var hay = caseSensitive ? text : text.toLowerCase();
            if (hay.indexOf(needle) === -1) return;
            var frag = document.createDocumentFragment();
            var pos = 0, idx;
            while ((idx = hay.indexOf(needle, pos)) !== -1) {
                if (idx > pos) frag.appendChild(document.createTextNode(text.slice(pos, idx)));
                var mark = document.createElement('mark');
                mark.className = 'find-hit';
                mark.textContent = text.slice(idx, idx + needle.length);
                frag.appendChild(mark);
                hits.push(mark);
                pos = idx + needle.length;
            }
            if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
            node.parentNode.replaceChild(frag, node);
        });
        state.lastResultMarks = hits;
        return hits;
    }

    /* --- 源区：索引定位 + 高亮层渲染 --- */
    function buildSourceHits(keyword, caseSensitive) {
        if (!keyword) return [];
        var text = srcEl.value;
        var hay = caseSensitive ? text : text.toLowerCase();
        var needle = caseSensitive ? keyword : keyword.toLowerCase();
        var hits = [];
        var pos = 0, idx;
        while ((idx = hay.indexOf(needle, pos)) !== -1) {
            hits.push(idx);
            pos = idx + needle.length;
        }
        return hits;
    }

    // 把源区所有命中渲染到高亮层（独立 div，与 textarea 叠放）。
    // 文字透明、仅 mark 上底色；currentIndex 标当前命中。彻底脱离 textarea 焦点/选区。
    function renderSourceHighlights(hits, keyword, currentIndex) {
        if (!srcHl) return;
        if (!hits.length || !keyword) { srcHl.textContent = ''; return; }
        var text = srcEl.value;
        var len = keyword.length;
        var html = '';
        var pos = 0;
        hits.forEach(function (hit, i) {
            html += escapeHtml(text.slice(pos, hit));
            html += '<mark class="find-hit' + (i === currentIndex ? ' current' : '') + '">'
                + escapeHtml(text.slice(hit, hit + len)) + '</mark>';
            pos = hit + len;
        });
        html += escapeHtml(text.slice(pos));
        srcHl.innerHTML = html;
    }

    function clearSourceHighlights() {
        if (srcHl) srcHl.textContent = '';
    }

    // 源区 textarea 滚动时，把高亮层同步到相同滚动位置
    function syncSourceHighlightScroll() {
        if (!srcHl) return;
        srcHl.scrollTop = srcEl.scrollTop;
        srcHl.scrollLeft = srcEl.scrollLeft;
    }

    function runFind(pane, keepIndex) {
        var conf = findUI[pane];
        var keyword = $(conf.input).value;
        var cs = state.find[pane].caseSensitive;
        state.find[pane].keyword = keyword;

        if (pane === 'result') {
            state.hits.result = buildResultHits(keyword, cs);
        } else {
            state.hits.source = buildSourceHits(keyword, cs);
            renderSourceHighlights(state.hits.source, keyword, 0);
        }

        var total = state.hits[pane].length;
        state.find[pane].index = keepIndex ? Math.min(state.find[pane].index, Math.max(total - 1, 0)) : 0;
        updateFindCount(pane, state.find[pane].index, total);
        if (total > 0) gotoHit(pane, state.find[pane].index);
    }

    function gotoHit(pane, index) {
        var hits = state.hits[pane];
        if (!hits.length) return;
        if (index < 0) index = hits.length - 1;
        if (index >= hits.length) index = 0;
        state.find[pane].index = index;

        if (pane === 'result') {
            Array.prototype.forEach.call(resultEl.querySelectorAll('mark.find-hit.current'), function (m) {
                m.classList.remove('current');
            });
            var mark = hits[index];
            ensureVisible(mark);            // 命中项若被折叠则自动展开
            mark.classList.add('current');
            if (mark.scrollIntoView) mark.scrollIntoView({ block: 'center' });
        } else {
            var pos = hits[index];
            var len = state.find.source.keyword.length;
            // 更新高亮层的当前命中（不抢 textarea 焦点，用户可连续输入）
            renderSourceHighlights(state.hits.source, state.find.source.keyword, index);
            // 光标位置仍同步到 textarea（不聚焦），滚动 textarea 使命中可见
            try { srcEl.setSelectionRange(pos, pos + len); } catch (e) { /* 忽略 */ }
            scrollSourceTo(pos, len);
        }
        updateFindCount(pane, index, hits.length);
    }

    // 把 textarea 滚动到当前命中可见。
    // 主用：高亮层 .src-hl 与 textarea 完全同构对齐，其中当前命中 <mark> 的 offsetTop
    // 就是精确的视觉 Y 坐标（天然覆盖软换行），据此算 textarea.scrollTop。
    // 兜底：若 offsetTop 拿不到（0 且确有位移需求），退化为 textarea 聚焦选区自动滚动。
    function scrollSourceTo(pos, len) {
        if (!srcHl) return;
        var mark = srcHl.querySelector('mark.find-hit.current');
        var padTop = parseFloat(getComputedStyle(srcEl).paddingTop) || 0;
        var lineH = parseFloat(getComputedStyle(srcEl).lineHeight) || 20;
        var targetY = null;
        if (mark && mark.offsetTop > 0) {
            targetY = mark.offsetTop - padTop - srcEl.clientHeight / 2 + (mark.offsetHeight || lineH) / 2;
        } else {
            // 兜底：数 \n 得到逻辑行号再乘行高（软换行时可能略偏，但至少有滚动）
            var text = srcEl.value;
            var line = 0;
            for (var i = 0; i < pos && i < text.length; i++) { if (text.charCodeAt(i) === 10) line++; }
            targetY = line * lineH + padTop - srcEl.clientHeight / 2;
        }
        if (targetY < 0) targetY = 0;
        srcEl.scrollTop = targetY;
        syncSourceHighlightScroll();
    }

    function stepFind(pane, delta) {
        gotoHit(pane, state.find[pane].index + delta);
    }

    function refreshResultFind() {
        if (!state.find.result.open || !state.find.result.keyword) return;
        state.hits.result = buildResultHits(state.find.result.keyword, state.find.result.caseSensitive);
        var total = state.hits.result.length;
        state.find.result.index = Math.min(state.find.result.index, Math.max(total - 1, 0));
        updateFindCount('result', state.find.result.index, total);
        if (total > 0) gotoHit('result', state.find.result.index);
    }

    function bindFind() {
        ['source', 'result'].forEach(function (pane) {
            var conf = findUI[pane];
            var input = $(conf.input);

            input.addEventListener('input', debounce(function () { runFind(pane); }, 120));
            input.addEventListener('keydown', function (event) {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    stepFind(pane, event.shiftKey ? -1 : 1);
                } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    closeFind(pane);
                }
            });

            Array.prototype.forEach.call($(conf.bar).querySelectorAll('[data-find]'), function (btn) {
                btn.addEventListener('click', function () {
                    var cmd = btn.getAttribute('data-find');
                    if (cmd === 'prev') stepFind(pane, -1);
                    else if (cmd === 'next') stepFind(pane, 1);
                    else if (cmd === 'close') closeFind(pane);
                    else if (cmd === 'case') {
                        state.find[pane].caseSensitive = !state.find[pane].caseSensitive;
                        btn.classList.toggle('on', state.find[pane].caseSensitive);
                        runFind(pane);
                    }
                });
            });
        });
    }

    /* ---------------- 主题 ---------------- */
    function setTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        $('#iconSun').style.display = theme === 'light' ? 'inline' : 'none';
        $('#iconMoon').style.display = theme === 'dark' ? 'inline' : 'none';
        try { localStorage.setItem('jsonToolTheme', theme); } catch (e) { /* 忽略存储失败 */ }
    }

    /* ---------------- 事件绑定 ---------------- */
    function bindEvents() {
        // 源文本输入：记录历史（支持撤销）、结束链式
        srcEl.addEventListener('input', onSourceInput);
        srcEl.addEventListener('focus', function () { state.activePane = 'source'; });
        srcEl.addEventListener('scroll', syncSourceHighlightScroll);

        // 操作条按钮
        Array.prototype.forEach.call(document.querySelectorAll('[data-action]'), function (btn) {
            btn.addEventListener('click', function () {
                var name = btn.getAttribute('data-action');
                if (typeof actions[name] === 'function') actions[name]();
            });
        });

        // 结果区操作
        $('#btnApply').addEventListener('click', actions.apply);
        $('#btnCopyResult').addEventListener('click', function () {
            copyText(state.resultText, '结果');
        });
        $('#btnCopyCompact').addEventListener('click', function () {
            var compact = compactOf(state.resultValue);
            if (compact === null) { toast('当前结果不是对象/数组，无法压缩复制', 'err'); return; }
            copyText(compact, '压缩 JSON');
        });
        $('#btnCopySource').addEventListener('click', function (event) {
            event.stopPropagation();
            openSourceCopyMenu(this);
        });
        document.addEventListener('click', function (event) {
            if (!event.target.closest || !event.target.closest('#copyMenu')) closeMenu();
        });
        $('#btnExport').addEventListener('click', actions.exportFile);
        $('#btnFullscreen').addEventListener('click', actions.fullscreen);
        $('#btnFindResult').addEventListener('click', function () { openFind('result'); });
        $('#btnFindSource').addEventListener('click', function () { openFind('source'); });
        $('#btnClear').addEventListener('click', actions.clear);
        $('#btnSample').addEventListener('click', actions.sample);
        $('#btnEmptySample').addEventListener('click', actions.sample);
        $('#btnUndo').addEventListener('click', undo);

        // 定位到源文本出错位置
        $('#btnLocateError').addEventListener('click', function () {
            if (state.errorIndex < 0) return;
            srcEl.focus();
            srcEl.setSelectionRange(state.errorIndex, Math.min(state.errorIndex + 1, srcEl.value.length));
        });

        // 主题
        $('#btnTheme').addEventListener('click', function () {
            var current = document.documentElement.getAttribute('data-theme');
            setTheme(current === 'dark' ? 'light' : 'dark');
        });

        // 全局快捷键
        document.addEventListener('keydown', function (event) {
            var mod = event.ctrlKey || event.metaKey;

            if (mod && event.key.toLowerCase() === 'f') {
                if (event.shiftKey) {
                    event.preventDefault();
                    actions.fullscreen();
                    return;
                }
                event.preventDefault();
                openFind(state.activePane);
                return;
            }

            if (mod && event.key === 'Enter') {
                event.preventDefault();
                actions.format();
                return;
            }

            if (mod && event.key.toLowerCase() === 's') {
                event.preventDefault();
                actions.exportFile();
                return;
            }

            if (mod && event.key.toLowerCase() === 'z') {
                if (event.shiftKey) return;   // Ctrl+Shift+Z 暂不处理

                // 撤销必须作用于「当前正在编辑的控件」：
                // 焦点在过滤框/查找框/CM6 等控件内时，交还它们各自的撤销栈
                if (isOtherInputFocused()) return;
                // 源文本框所属视图未激活时不介入
                if (!$('#view-format').classList.contains('active')) return;

                event.preventDefault();
                undo();
                return;
            }

            if (event.key === 'Escape') {
                if ($('#copyMenu').classList.contains('open')) { closeMenu(); return; }
                if (state.find.source.open) { closeFind('source'); return; }
                if (state.find.result.open) { closeFind('result'); return; }
                if (app.classList.contains('fullscreen')) app.classList.remove('fullscreen');
            }
        });

        resultEl.addEventListener('mousedown', function () { state.activePane = 'result'; });

        // JS 过滤：输入即执行（防抖），回车立即执行
        $('#filterInput').addEventListener('input', runFilterDebounced);
        $('#filterInput').addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();     // 避免触发全局的「格式化」
                runFilter();
            } else if (event.key === 'Escape') {
                event.stopPropagation();     // 只收起输入焦点，不关闭查找/全屏
                $('#filterInput').blur();
            }
        });
        $('#btnClearFilter').addEventListener('click', function () {
            $('#filterInput').value = '';
            state.filterExpr = '';
            hideFilterOut();
            $('#filterInput').focus();
        });

        // 折叠 / 展开：点击行号左侧箭头
        resultEl.addEventListener('click', function (event) {
            var tw = event.target.closest ? event.target.closest('.twisty') : null;
            if (!tw) return;
            var line = tw.closest('.code-line');
            if (!line || !line.hasAttribute('data-fold-id')) return;
            toggleFold(parseInt(line.getAttribute('data-fold-id'), 10));
        });
    }

    /* ---------------- 视图切换 ---------------- */
    function showView(name) {
        ['home', 'format', 'compare'].forEach(function (v) {
            $('#view-' + v).classList.toggle('active', v === name);
        });
        // 状态栏只在格式化视图显示
        document.querySelector('.statusbar').style.display = name === 'format' ? 'flex' : 'none';
        // 每次回到首页刷新问候语与金句
        if (name === 'home') { renderGreeting(); renderQuote(); }
    }

    function bindNavigation() {
        Array.prototype.forEach.call(document.querySelectorAll('[data-nav]'), function (btn) {
            btn.addEventListener('click', function () {
                showView(btn.getAttribute('data-nav'));
            });
        });
    }

    /* ---------------- JSON 对比 ---------------- */
    var D = window.JSONDiff;

    /* ---------- 对比输入区：CodeMirror 6 编辑器 ---------- */

    var C = window.CM6;                  // lib/cm6.min.js 暴露的全局
    var cmView = { left: null, right: null };

    /** 更新差异行的副作用（配合 diffLineField 使用） */
    var setDiffLines = C.StateEffect.define();

    /**
     * 差异行装饰：把差异行号集合渲染成整行背景
     * 跟随文档变化自动映射，无需重建 DOM
     */
    var diffLineField = C.StateField.define({
        create: function () { return C.Decoration.none; },
        update: function (deco, tr) {
            deco = deco.map(tr.changes);
            for (var i = 0; i < tr.effects.length; i++) {
                if (tr.effects[i].is(setDiffLines)) deco = C.Decoration.set(tr.effects[i].value);
            }
            return deco;
        },
        provide: function (f) { return C.EditorView.decorations.from(f); }
    });

    /** JSON 语法高亮：复用主题 CSS 变量，深浅色自动跟随 */
    var jsonHighlight = C.HighlightStyle.define([
        { tag: C.tags.propertyName, color: 'var(--tok-key)', fontWeight: '600' },
        { tag: C.tags.string, color: 'var(--tok-str)' },
        { tag: C.tags.number, color: 'var(--tok-num)' },
        { tag: [C.tags.bool, C.tags.null], color: 'var(--tok-lit)' },
        {
            tag: [C.tags.punctuation, C.tags.bracket, C.tags.brace, C.tags.separator],
            color: 'var(--tok-pun)'
        },
        { tag: C.tags.invalid, color: 'var(--err)' }
    ]);

    /** 编辑器主题：贴合界面配色 */
    var cmTheme = C.EditorView.theme({
        '&': { height: '100%', fontSize: '12.5px', backgroundColor: 'var(--code-bg)', color: 'var(--text-1)' },
        '.cm-content': {
            fontFamily: 'var(--font-mono)',
            lineHeight: '1.6',
            caretColor: 'var(--accent)',
            padding: '8px 0'
        },
        '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6' },
        '.cm-gutters': {
            backgroundColor: 'var(--code-bg)',
            color: 'var(--text-3)',
            border: 'none',
            borderRight: '1px solid var(--border)'
        },
        '.cm-activeLine': { backgroundColor: 'var(--surface-2)' },
        '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-2)' },
        '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
        '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection':
            { backgroundColor: 'var(--accent-soft)' },
        '.cm-foldPlaceholder': {
            backgroundColor: 'var(--surface-2)',
            border: '1px solid var(--border)',
            color: 'var(--text-2)',
            borderRadius: '3px',
            padding: '0 6px'
        },
        '.cm-diff-line.cm-diff-left': {
            backgroundColor: 'var(--err-soft)',
            boxShadow: 'inset 3px 0 0 var(--err)'
        },
        '.cm-diff-line.cm-diff-right': {
            backgroundColor: 'var(--ok-soft)',
            boxShadow: 'inset 3px 0 0 var(--ok)'
        }
    }, { dark: false });

    /** 创建一侧编辑器 */
    function createEditor(side, host) {
        return new C.EditorView({
            state: C.EditorState.create({
                doc: '',
                extensions: [
                    C.lineNumbers(),
                    C.foldGutter(),
                    C.history(),
                    C.drawSelection(),
                    C.indentOnInput(),
                    C.bracketMatching(),
                    C.highlightSpecialChars(),
                    C.syntaxHighlighting(jsonHighlight),
                    C.json(),
                    C.placeholder(side === 'left' ? '粘贴左侧 JSON…' : '粘贴右侧 JSON…'),
                    diffLineField,
                    cmTheme,
                    C.EditorView.lineWrapping,
                    C.keymap.of([].concat(C.defaultKeymap, C.historyKeymap, C.foldKeymap, [C.indentWithTab])),
                    C.EditorView.updateListener.of(function (upd) {
                        if (upd.docChanged) scheduleDocChange(side);
                    })
                ]
            }),
            parent: host
        });
    }

    /** 读取一侧内容 */
    function getDoc(side) {
        return cmView[side] ? cmView[side].state.doc.toString() : '';
    }

    /** 整篇替换内容（不指定 selection，光标由 CM6 自动映射） */
    function setDoc(side, text) {
        var view = cmView[side];
        if (!view) return;
        view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: text || '' }
        });
    }

    // 粘贴/输入后自动格式化：防抖，避免打字过程中反复重排
    var fmtTimers = { left: null, right: null };

    /** 内容变化后延迟处理：先尝试自动格式化，再重算差异标记 */
    function scheduleDocChange(side) {
        clearTimeout(fmtTimers[side]);
        fmtTimers[side] = setTimeout(function () {
            autoFormat(side);        // 若替换了文档，内部会刷新两侧标记
            applyDiffMarks(side);    // 兜底：内容改动后本侧标记也要跟上
        }, 400);
    }

    /** 若内容是合法对象/数组 JSON，则替换为缩进格式 */
    function autoFormat(side) {
        var view = cmView[side];
        if (!view) return;
        var text = view.state.doc.toString();
        if (!text.trim()) return;

        var parsed = U.parseTolerant(text);
        if (!parsed.ok) return;
        var v = parsed.value;
        if (v === null || typeof v !== 'object' || U.isRawNumber(v)) return;

        var pretty = U.stringify(v, 2);
        if (pretty === text) return;    // 已是格式化文本

        setDoc(side, pretty);
        refreshDiffMarks();             // 文档变了，差异行需重算
    }

    /**
     * 把差异行标记到编辑器
     * 整块差异标整块，值差异只标该行（与结果区语义一致）
     */
    function applyDiffMarks(side) {
        var view = cmView[side];
        if (!view) return;

        var doc = view.state.doc;
        var decos = [];

        if (state.cmpCompared && state.cmpDiffList.length) {
            var parsed = U.parseTolerant(doc.toString());
            var v = parsed.ok ? parsed.value : undefined;
            if (v !== null && typeof v === 'object') {
                var ranges = pathLineRange(v);
                var marked = {};
                state.cmpDiffList.forEach(function (d) {
                    var r = ranges[d.path];
                    if (!r) return;
                    if (d.kind === 'changed') {
                        marked[r.start] = true;               // 值不同：只标该行
                    } else {
                        for (var i = r.start; i <= r.end; i++) marked[i] = true;
                    }
                });

                // Decoration 必须按位置升序排列
                Object.keys(marked).map(Number).sort(function (a, b) { return a - b; })
                    .forEach(function (idx) {
                        var ln = idx + 1;                     // 0 基 → 1 基行号
                        if (ln >= 1 && ln <= doc.lines) {
                            decos.push(C.Decoration.line({ class: 'cm-diff-line cm-diff-' + side })
                                .range(doc.line(ln).from));
                        }
                    });
            }
        }

        view.dispatch({ effects: setDiffLines.of(decos) });
    }

    /** 两侧都重算差异行标记 */
    function refreshDiffMarks() {
        applyDiffMarks('left');
        applyDiffMarks('right');
    }

    /* ---------- 两栏滚动联动 ---------- */
    var cmScrollLock = false;
    var cmScrollRaf = { left: null, right: null };

    /** 把一侧滚动位置同步到对侧（值相同则不动，切断回弹） */
    function syncScrollTo(side) {
        var from = cmView[side];
        var to = cmView[side === 'left' ? 'right' : 'left'];
        if (!from || !to) return;

        var maxTop = Math.max(0, to.scrollDOM.scrollHeight - to.scrollDOM.clientHeight);
        var target = Math.min(from.scrollDOM.scrollTop, maxTop);
        if (target < 0) target = 0;

        if (Math.abs(to.scrollDOM.scrollTop - target) < 0.5 &&
            Math.abs(to.scrollDOM.scrollLeft - from.scrollDOM.scrollLeft) < 0.5) return;

        cmScrollLock = true;
        to.scrollDOM.scrollTop = target;
        to.scrollDOM.scrollLeft = from.scrollDOM.scrollLeft;
        cmScrollLock = false;
    }

    /** 绑定滚动联动：rAF 节流，每帧最多同步一次 */
    function bindEditorScroll(side) {
        var view = cmView[side];
        if (!view) return;
        view.scrollDOM.addEventListener('scroll', function () {
            if (cmScrollLock) return;
            if (cmScrollRaf[side]) return;
            cmScrollRaf[side] = requestAnimationFrame(function () {
                cmScrollRaf[side] = null;
                syncScrollTo(side);
            });
        }, { passive: true });
    }

    /** 创建两侧编辑器并绑定滚动联动 */
    function bindEditors() {
        cmView.left = createEditor('left', $('#cmpLeftHost'));
        cmView.right = createEditor('right', $('#cmpRightHost'));
        bindEditorScroll('left');
        bindEditorScroll('right');

        // 暴露实例，便于调试与自动化
        window.__cmView = cmView;
    }

    /**
     * 计算某个路径在格式化文本中的「行范围」
     * 返回 { path: { start, end } }，end 为容器闭合行（含）
     * 路径规则与 diff 内核一致：a.b / list[0]
     * 这样「整个对象缺失/新增」时可把整块都标记出来，而不是只标记 key 行
     */
    function pathLineRange(value) {
        var map = {};
        if (!value || typeof value !== 'object' || U.isRawNumber(value)) return map;
        var lines = U.stringify(value, 2).split('\n');
        var stack = [];      // [{ path, start }]
        var arrayIdx = {};

        lines.forEach(function (raw, idx) {
            var trimmed = raw.replace(/^\s+/, '');

            // 闭合行：结束栈顶容器（闭合行本身也算块的一部分）
            if (/^[}\]]/.test(trimmed)) {
                if (stack.length) {
                    var top = stack.pop();
                    if (map[top.path]) map[top.path].end = idx;
                }
                return;
            }

            var parent = stack.length ? stack[stack.length - 1].path : '';
            var m = /^"((?:[^"\\]|\\.)*)"\s*:/.exec(trimmed);
            var path;

            if (m) {
                path = parent ? parent + '.' + m[1] : m[1];
            } else if (stack.length) {
                path = parent + '[' + (arrayIdx[parent] || 0) + ']';
                arrayIdx[parent] = (arrayIdx[parent] || 0) + 1;
            } else {
                return;
            }

            map[path] = { start: idx, end: idx };

            // 容器开始（非空容器，如 "redis": {）；空容器 [] / {} 不压栈
            var isEmptyContainer = /[[{]\s*[\]}]$/.test(trimmed);
            var isContainerStart = /[{[]$/.test(trimmed) && !isEmptyContainer;
            if (isContainerStart) stack.push({ path: path, start: idx });
        });

        return map;
    }

    /** 值转短文本展示（截断超长内容） */
    function shortValue(value, maxLen) {
        var s;
        if (value === undefined) s = '(不存在)';
        else if (U.isRawNumber(value)) s = value.raw;
        // 原始类型一律用 String：不加任何引号，保证「复制」出来的内容干净
        // （数字 1 与 字符串 "1" 都会显示成 1，但二者的类型差异由 diff-subtype 标注区分，见 renderDiffList）
        else if (typeof value === 'object') s = U.stringify(value);     // 对象/数组：用 JSON 原文
        else s = String(value);                                        // 数字/布尔/字符串：原样、无引号
        if (maxLen && s.length > maxLen) s = s.slice(0, maxLen) + '…';
        return s;
    }

    /** 值的类型中文名（用于对比视图的「类型改变」标注） */
    function valueTypeName(v) {
        if (v === null) return '空值';
        if (v === undefined) return '不存在';
        if (U.isRawNumber(v)) return '数字';
        if (Array.isArray(v)) return '数组';
        var t = typeof v;
        if (t === 'number') return '数字';
        if (t === 'string') return '字符串';
        if (t === 'boolean') return '布尔';
        if (t === 'object') return '对象';
        return '未知';
    }

    var KIND_LABEL = { added: '新增', removed: '缺失', changed: '修改', nested: '深层' };

    /** 结果区空态：区分「待对比」「无差异」「筛选无结果」 */
    function buildDiffEmpty(filter) {
        var box = document.createElement('div');
        box.className = 'cmp-diff-empty';

        if (!state.cmpCompared) {
            // 尚未点击「开始对比」
            box.classList.add('pending');
            box.innerHTML =
                '<div class="cde-icon">' +
                '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke-width="1.5" ' +
                'stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M5 12h14M13 6l6 6-6 6"/></svg></div>' +
                '<div class="cde-title">粘贴两侧 JSON 后，点击「开始对比」</div>' +
                '<div class="cde-sub">将自动按 key 排序，并对比到第三层</div>';
            return box;
        }

        // 已对比：区分“全等”与“筛选无结果”
        box.innerHTML = '<div class="cde-icon">' +
            (filter === 'all'
                ? '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>'
                : '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>') +
            '</div>' +
            '<div class="cde-title">' +
            (filter === 'all' ? '两侧 JSON 完全一致，无差异' : '当前筛选类型下无差异') +
            '</div>';
        return box;
    }

    /* 值展示：真正的显示长度由 CSS 按列宽决定（单行 + 省略号），下面几个常量只管
       「往 DOM 里塞多少」与「要不要给复制按钮」，所以一律取保守值 ——
       宁可多塞几个字符，也不能让差异被截掉。 */
    var VALUE_MAX = 160;       // 一次最多写入 DOM 的字符数；更长的值从这里截断（尾部补 …）
    var VALUE_COPY_MIN = 16;   // 超过这个长度就给「复制」按钮

    /**
     * 按差异区间切片渲染文本：命中区间的字符包一层 .diff-hl
     * @param {HTMLElement} el 目标容器
     * @param {string} shown 实际展示的文本（可能是完整值的某个窗口）
     * @param {Array} ranges 差异区间 [[start, end), …]，相对完整文本；可为空
     * @param {number} offset shown 对应完整文本里的起始偏移（默认 0）
     */
    function appendHighlighted(el, shown, ranges, offset) {
        var base = offset || 0;
        var end = base + shown.length;
        var pos = base;
        (ranges || []).forEach(function (r) {
            var s = r[0], e = r[1];
            if (s < base) s = base;         // 区间起点在窗口之前
            if (e > end) e = end;           // 区间末尾超出窗口
            if (e <= s) return;
            if (s > pos) el.appendChild(document.createTextNode(shown.slice(pos - base, s - base)));
            var mark = document.createElement('span');
            mark.className = 'diff-hl';
            mark.textContent = shown.slice(s - base, e - base);
            el.appendChild(mark);
            pos = e;
        });
        if (pos < end) el.appendChild(document.createTextNode(shown.slice(pos - base)));
    }

    /**
     * 追加一个值单元格
     * @param {HTMLElement} parent 容器
     * @param {string} fullText 完整文本
     * @param {string} cls 样式类
     * @param {boolean} strike 是否加删除线（仅缺失场景使用）
     * @param {Array} ranges 差异区间（单段连续），相对 fullText
     */
    function appendValueCell(parent, fullText, cls, strike, ranges) {
        var cell = document.createElement('span');
        cell.className = 'val-cell ' + cls;
        if (strike) cell.classList.add('strike');

        var text = String(fullText === undefined || fullText === null ? '' : fullText);

        // 一律从头展示，前导不出现省略号：
        // 超过 VALUE_MAX 的部分截掉并在尾部补 …（显示层再由 CSS 单行省略兜底）。
        // 代价：超长值且差异落在可见范围之外时，橙块会被截掉——
        // 完整内容仍可通过悬浮 title 或「复制」拿到，属于可接受的取舍。
        var winEnd = Math.min(text.length, VALUE_MAX);
        var shown = text.slice(0, winEnd);

        var textEl = document.createElement('span');
        textEl.className = 'val-text';
        appendHighlighted(textEl, shown, ranges, 0);
        if (winEnd < text.length) textEl.appendChild(document.createTextNode('…'));
        textEl.title = text;      // 悬浮始终能看到全文，不管显示长度是多少
        cell.appendChild(textEl);

        // 较长的值提供复制按钮（复制完整值）
        if (text.length > VALUE_COPY_MIN) {
            var copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'val-copy';
            copyBtn.title = '复制完整内容（' + text.length + ' 字符）';
            copyBtn.textContent = '复制';
            copyBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                copyToClipboard(text).then(function (ok) {
                    toast(ok ? '已复制完整内容（' + text.length + ' 字符）' : '复制失败', ok ? 'ok' : 'err');
                });
            });
            cell.appendChild(copyBtn);
        }
        parent.appendChild(cell);
    }

    /** 追加 → 箭头 */
    function appendArrow(parent) {
        var arrow = document.createElement('span');
        arrow.className = 'val-arrow';
        arrow.textContent = '→';
        parent.appendChild(arrow);
    }

    /**
     * 取一对值的差异区间（带缓存）
     * 差异列表会因切换筛选反复重渲染，同一对值没必要重复做差分
     *
     * 口径是「单段连续」：从第一个不同的字符一直标到最后一个不同的字符，
     * 中间的公共字符也一并涂色 —— 不再用多段 LCS，避免出现 ⟦tr⟧u⟦e⟧ 这类断续标记。
     * 纯插入 / 纯删除时其中一侧区间为空，那一侧自然不产生橙块。
     *
     * @param {Object} item 差异项（缓存挂在它身上，随 cmpDiffList 一起丢弃）
     * @returns {{a: Array, b: Array}} 左右两侧的区间列表，各 0 或 1 段
     */
    function spansOfPair(item, left, right) {
        var cached = item.__spans;
        if (!cached || cached.left !== left || cached.right !== right) {
            var span = D.diffSpan(left, right);
            cached = {
                left: left, right: right,
                a: (span && span.aEnd > span.aStart) ? [[span.aStart, span.aEnd]] : [],
                b: (span && span.bEnd > span.bStart) ? [[span.bStart, span.bEnd]] : []
            };
            item.__spans = cached;
        }
        return cached;
    }

    /** 按当前筛选类型渲染差异列表 */
    function renderDiffList() {
        var el = $('#cmpDiffList');
        el.innerHTML = '';

        var list = state.cmpDiffList || [];
        var filter = state.cmpFilter;
        if (filter !== 'all') {
            list = list.filter(function (d) { return d.kind === filter; });
        }

        if (!list.length) {
            el.appendChild(buildDiffEmpty(filter));
            return;
        }
        list.forEach(function (d) {
            var item = document.createElement('div');
            item.className = 'cmp-diff-item ' + d.kind;

            var badge = document.createElement('span');
            badge.className = 'diff-badge';
            badge.textContent = KIND_LABEL[d.kind];

            var body = document.createElement('div');
            body.className = 'diff-detail';

            var pathEl = document.createElement('div');
            pathEl.className = 'diff-path';
            pathEl.textContent = d.path;

            // 左右分栏：左红右绿，长内容栏内滚动且左右联动
            var pair = document.createElement('div');
            pair.className = 'diff-pair';

            var leftCol = document.createElement('div');
            leftCol.className = 'diff-col side-left';
            var rightCol = document.createElement('div');
            rightCol.className = 'diff-col side-right';

            if (d.kind === 'changed') {
                // 修改：左旧值（红）、右新值（绿），都不划横线
                // 值内再定位一次差异区间，标出到底改的是哪一段
                var lv = shortValue(d.left);
                var rv = shortValue(d.right);
                var spans = spansOfPair(d, lv, rv);
                appendValueCell(leftCol, lv, 'val-old', false, spans.a);
                appendValueCell(rightCol, rv, 'val-new', false, spans.b);

                // 类型变化标注：区分「内容改变」与「类型改变」，
                // 让 数字1 与 字符串"1" 这种「显示成一样」的情况不再被误解（值本身不加引号，复制才干净）
                var lt = valueTypeName(d.left), rt = valueTypeName(d.right);
                var sub = document.createElement('span');
                sub.className = 'diff-subtype' + (lt !== rt ? ' type-changed' : '');
                sub.textContent = (lt !== rt)
                    ? ('类型改变（' + lt + '→' + rt + '）')
                    : '内容改变';
                pathEl.appendChild(sub);

            } else if (d.kind === 'removed') {
                // 缺失：左值划横线 → 右侧空；整值都是新增/消失，整段上色
                var lvText = shortValue(d.left);
                appendValueCell(leftCol, lvText, 'val-old', true, [[0, lvText.length]]);
                appendValueCell(rightCol, '空', 'val-empty');

            } else if (d.kind === 'added') {
                // 新增：左侧空 → 右新值
                var rvText = shortValue(d.right);
                appendValueCell(leftCol, '空', 'val-empty');
                appendValueCell(rightCol, rvText, 'val-new', false, [[0, rvText.length]]);

            } else { // nested
                appendValueCell(leftCol, '内容不同', 'val-old');
                appendValueCell(rightCol, '内容不同', 'val-new');
            }

            pair.appendChild(leftCol);
            pair.appendChild(rightCol);
            bindPairScroll(leftCol, rightCol);

            body.appendChild(pathEl);
            body.appendChild(pair);
            item.appendChild(badge);
            item.appendChild(body);
            el.appendChild(item);
        });
    }

    /** 让同一条差异的左右两栏滚动联动 */
    function bindPairScroll(leftCol, rightCol) {
        var lock = false;
        function sync(from, to) {
            if (lock) return;
            lock = true;
            to.scrollTop = from.scrollTop;
            to.scrollLeft = from.scrollLeft;
            lock = false;
        }
        leftCol.addEventListener('scroll', function () { sync(leftCol, rightCol); });
        rightCol.addEventListener('scroll', function () { sync(rightCol, leftCol); });
    }

    /** 对比输入规范化：合法 JSON 用其值，否则按纯文本对比（不报错） */
    function normalizeCompareSide(text) {
        var parsed = U.parseTolerant(text);
        if (parsed.ok) return { ok: true, value: parsed.value, isJson: true };
        // 非 JSON：按纯文本处理，便于对比普通字符串
        return { ok: true, value: text.trim(), isJson: false };
    }

    function renderCompare() {
        var leftText = getDoc('left');
        var rightText = getDoc('right');

        if (!leftText.trim() && !rightText.trim()) {
            toast('请先粘贴要对比的内容', 'err');
            return;
        }

        var lp = normalizeCompareSide(leftText);
        var rp = normalizeCompareSide(rightText);

        // 至少一侧是 JSON 才做结构化对比；否则按纯文本比较
        if (!lp.isJson && !rp.isJson) {
            var same = lp.value === rp.value;
            state.cmpDiffList = same ? [] : [{
                path: '(纯文本)',
                kind: 'changed',
                left: lp.value,
                right: rp.value
            }];
            state.cmpFilter = 'all';
            state.cmpCompared = true;
            // 文本模式不做排序替换，保留原文
            syncFilterActive();
            renderDiffList();
            updateCompareSummary(same
                ? { total: 0, added: 0, removed: 0, changed: 0, nested: 0 }
                : { total: 1, added: 0, removed: 0, changed: 1, nested: 0 });
            toast(same ? '两侧文本一致' : '对比完成（纯文本比较）', 'ok');
            return;
        }

        // 一侧 JSON、一侧纯文本：提示但不阻断
        if (!lp.isJson || !rp.isJson) {
            toast('一侧不是 JSON，将按纯文本整体比较', 'err');
            var lv = lp.isJson ? U.stringify(lp.value) : lp.value;
            var rv = rp.isJson ? U.stringify(rp.value) : rp.value;
            state.cmpDiffList = lv === rv ? [] : [{
                path: '(整体)', kind: 'changed', left: lv, right: rv
            }];
            state.cmpFilter = 'all';
            state.cmpCompared = true;
            syncFilterActive();
            renderDiffList();
            updateCompareSummary(state.cmpDiffList.length
                ? { total: 1, added: 0, removed: 0, changed: 1, nested: 0 }
                : { total: 0, added: 0, removed: 0, changed: 0, nested: 0 });
            return;
        }

        var result = D.compare(lp.value, rp.value);
        state.cmpDiffList = result.list;
        state.cmpFilter = 'all';
        state.cmpCompared = true;      // 标记已对比
        syncFilterActive();

        // 对比时把输入区内容替换为排序后的 JSON（两侧一致排序）
        var leftPretty = U.stringify(result.sortedLeft, 2);
        var rightPretty = U.stringify(result.sortedRight, 2);
        setDoc('left', leftPretty);
        setDoc('right', rightPretty);
        refreshDiffMarks();            // 内容已替换，重算差异行标记

        renderDiffList();
        updateCompareSummary(result.stats);
        toast('对比完成（已自动排序）', 'ok');
    }



    function updateCompareSummary(stats) {
        $('#cmpTotal').textContent = stats.total;
        $('#cmpAdded').textContent = stats.added;
        $('#cmpRemoved').textContent = stats.removed;
        $('#cmpChanged').textContent = stats.changed;
        $('#cmpNested').textContent = stats.nested;
    }

    function clearCompare() {
        setDoc('left', '');
        setDoc('right', '');
        state.cmpDiffList = [];
        state.cmpFilter = 'all';
        state.cmpCompared = false;     // 回到「待对比」状态
        syncFilterActive();
        renderDiffList();
        updateCompareSummary({ total: 0, added: 0, removed: 0, changed: 0, nested: 0 });
        refreshDiffMarks();            // 清除两侧差异行标记
    }

    /** 高亮当前选中的筛选按钮 */
    function syncFilterActive() {
        Array.prototype.forEach.call(document.querySelectorAll('.cmp-filter'), function (btn) {
            btn.classList.toggle('active', btn.getAttribute('data-filter') === state.cmpFilter);
        });
    }

    /* ---------------- 结果区拖动（调整 输入:结果 比例） ---------------- */
    function bindCompareDrag() {
        var drag = $('#cmpDrag');
        var inputs = document.querySelector('.cmp-inputs');
        var wrap = $('#cmpResultWrap');
        var dragging = false;

        drag.addEventListener('mousedown', function (e) {
            e.preventDefault();
            dragging = true;
            drag.classList.add('dragging');
            document.body.style.cursor = 'ns-resize';
            document.body.style.userSelect = 'none';
        });

        document.addEventListener('mousemove', function (e) {
            if (!dragging) return;
            var top = inputs.getBoundingClientRect().top;
            var wrapBottom = wrap.getBoundingClientRect().bottom;
            var total = wrapBottom - top;
            if (total <= 0) return;

            var inputH = e.clientY - top;
            var min = 100;
            if (inputH < min) inputH = min;
            if (inputH > total - min) inputH = total - min;

            var ratio = inputH / (total - inputH);   // 输入 : 结果
            inputs.style.flex = ratio + ' 1 0';
            wrap.style.flex = '1 1 0';
        });

        document.addEventListener('mouseup', function () {
            if (!dragging) return;
            dragging = false;
            drag.classList.remove('dragging');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        });
    }

    function bindCompare() {
        $('#btnCmpRun').addEventListener('click', renderCompare);
        $('#btnCmpClear').addEventListener('click', clearCompare);
        bindCompareDrag();
        bindEditors();      // 创建 CM6 编辑器并绑定滚动联动
        renderDiffList();   // 初始显示「点击开始对比」引导

        // 汇总条筛选：点击切换显示对应类型差异
        Array.prototype.forEach.call(document.querySelectorAll('.cmp-filter'), function (btn) {
            btn.addEventListener('click', function () {
                state.cmpFilter = btn.getAttribute('data-filter');
                syncFilterActive();
                renderDiffList();
            });
        });

        // 使用规则说明（悬浮显示）
        var rule = document.querySelector('.cmp-rule');
        rule.addEventListener('mouseenter', function (e) {
            var tip = document.createElement('div');
            tip.id = 'cmpRuleTip';
            tip.className = 'cmp-rule-tip';
            tip.innerHTML = '<b>对比规则</b><ul>' +
                '<li>对比前自动按 key 字母序排序（数组保持顺序）</li>' +
                '<li>精确比对到 <b>第三层</b>（如 a.b.c），更深层差异归并为「深层」</li>' +
                '<li>新增=右侧有左侧无 · 缺失=左侧有右侧无 · 修改=值不同</li>' +
                '<li>「修改」的值会再比对一次，把改动的那一段标<b>浅橙底色</b></li>' +
                '</ul>';
            document.body.appendChild(tip);
            var r = rule.getBoundingClientRect();
            tip.style.left = r.left + 'px';
            tip.style.top = (r.bottom + 8) + 'px';
        });
        rule.addEventListener('mouseleave', function () {
            var tip = document.getElementById('cmpRuleTip');
            if (tip) tip.remove();
        });
    }

    /* ---------------- 启动 ---------------- */
    function init() {
        var saved = null;
        try { saved = localStorage.getItem('jsonToolTheme'); } catch (e) { /* 忽略 */ }
        if (saved !== 'light' && saved !== 'dark') {
            saved = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        }
        setTheme(saved);

        bindFind();
        bindEvents();
        bindNavigation();
        bindCompare();
        refreshResultCopyButtons();   // 初始无结果，先置灰「复制压缩」
        showView('format');
        lastTypedValue = srcEl.value;   // 初始化输入基线，保证首次输入即可撤销
        updateUndoState();
        updateStats();
        showError('');
        setStatus('idle', '等待输入');

        renderGreeting();
        renderQuote();
    }

    /** 问候语文案池：按时段分类，作为首页大标题展示，力求简短有力 */
    var GREETINGS = {
        midnight: ['凌晨好', '夜深了', '该休息了'],
        dawn: ['清晨好', '早安', '新的一天'],
        morning: ['上午好', '早上好', '元气满满'],
        noon: ['中午好', '午间小憩', '记得吃饭'],
        afternoon: ['下午好', '午后时光', '保持专注'],
        evening: ['晚上好', '傍晚好', '今天辛苦了'],
        night: ['夜深了', '夜猫子出没', '早点休息']
    };
    var WEEKEND = ['周末愉快', '周末好', '周末也要放松'];

    /** 按当前时间取得时段 key */
    function timeSlot(d) {
        var h = d.getHours();
        if (h < 5) return 'midnight';
        if (h < 8) return 'dawn';
        if (h < 12) return 'morning';
        if (h < 14) return 'noon';
        if (h < 18) return 'afternoon';
        if (h < 23) return 'evening';
        return 'night';
    }

    /** 随机取一条，尽量不与上次相同 */
    function pickRandom(list, key) {
        if (list.length === 1) return list[0];
        var last = '';
        try { last = sessionStorage.getItem('jsonToolGreet_' + key) || ''; } catch (e) { /* 忽略 */ }
        var pick = list[Math.floor(Math.random() * list.length)];
        for (var i = 0; i < 6 && pick === last; i++) {
            pick = list[Math.floor(Math.random() * list.length)];
        }
        try { sessionStorage.setItem('jsonToolGreet_' + key, pick); } catch (e) { /* 忽略 */ }
        return pick;
    }

    /** 首页金句：从离线金句库随机取一条（尽量不与上次重复） */
    function renderQuote() {
        var box = $('#homeQuote');
        if (!box) return;
        var list = window.JSON_QUOTES || [];
        if (!list.length) { box.style.display = 'none'; return; }

        var last = '';
        try { last = sessionStorage.getItem('jsonToolQuote') || ''; } catch (e) { /* 忽略 */ }
        var pick = list[Math.floor(Math.random() * list.length)];
        for (var i = 0; i < 8 && pick.t === last; i++) {
            pick = list[Math.floor(Math.random() * list.length)];
        }
        try { sessionStorage.setItem('jsonToolQuote', pick.t); } catch (e) { /* 忽略 */ }

        box.style.display = '';
        box.querySelector('.hq-text').textContent = pick.t;
        var cite = box.querySelector('.hq-from');
        cite.textContent = pick.f ? ('—— ' + pick.f) : '';
        // 每次进入首页重新播放淡入动画
        box.classList.remove('quote-in');
        void box.offsetWidth;
        box.classList.add('quote-in');
    }

    /** 首页欢迎语：随时间段与日期变化，带随机性 */
    function renderGreeting() {
        var el = $('#homeGreet');
        if (!el) return;

        var now = new Date();
        var day = now.getDay();                       // 0=周日 6=周六
        var isWeekend = (day === 0 || day === 6);
        var slot = timeSlot(now);

        // 周末优先用周末文案，否则按时段
        var list = isWeekend ? WEEKEND.concat(GREETINGS[slot]) : GREETINGS[slot];
        var text = pickRandom(list, isWeekend ? 'weekend_' + slot : slot);

        // 拼接昵称
        var name = '';
        if (window.utools && typeof utools.getUser === 'function') {
            try {
                var user = utools.getUser();
                if (user && user.nickname) name = user.nickname;
            } catch (e) { /* 非 uTools 环境忽略 */ }
        }
        if (name) text += '，' + name;

        el.textContent = text;
    }

    init();
})();
