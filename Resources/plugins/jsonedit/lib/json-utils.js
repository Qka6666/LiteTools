/**
 * JSON 内核：宽松解析、非标准修复、格式化与各类字符串转换
 * 纯逻辑，无 DOM 依赖；挂载到 window.JSONUtils
 */
(function (global) {
    'use strict';

    var SAMPLE = {
        "userId": 1024,
        "name": "张三",
        "email": "zhangsan@example.com",
        "active": true,
        "balance": 129.50,
        "tags": ["admin", "beta", "2026"],
        "profile": {
            "city": "Beijing",
            "links": { "github": "https://github.com", "site": null }
        },
        "auditLog": [
            { "op": "login", "at": "2026-09-07T10:12:00", "ok": true },
            { "op": "export", "at": "2026-09-07T10:15:32", "ok": false }
        ],
        "settings": { "theme": "auto", "notify": true, "limit": 50 }
    };

    var BARE_KEY = /[A-Za-z_$\u4e00-\u9fa5]/;
    var BARE_KEY_BODY = /[A-Za-z0-9_$\-\u4e00-\u9fa5]/;

    /**
     * 三个扫描器（relaxQuotes / fixStructure / recover）共用的搬运策略：
     * 逐字符 out += c 会让 V8 堆出海量 ConsString（recover 火焰图里 64% 时间在 GC，
     * 1.5MB 输入光拼接就 95ms），所以扫描时先不动，攒够 BUF_CHUNK 再整段 slice；
     * 只有要改写或丢弃某个位置时才 flush 补齐欠账。
     *   div = out 与原文最后一次对齐的下标，[div, i) 这段还没搬进 out。
     */
    var BUF_CHUNK = 8192;

    /** 尾部回退时最多尝试的裁剪候选数 */
    var CUT_LIMIT = 64;

    /** 字面量前缀匹配（提升到模块级，避免每个 token 都新建 RegExp） */
    var LITERAL_RE = /^(true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;

    /** 是否空白字符，取值范围与 /\s/ 完全一致；接受字符或码点 */
    function isSpace(ch) {
        var c = typeof ch === 'number' ? ch : ch.charCodeAt(0);
        if (c === 32 || (c >= 9 && c <= 13)) return true;
        if (c < 160) return false;
        if (c === 160 || c === 0x1680 || c === 0x2028 || c === 0x2029 ||
            c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff) return true;
        return c >= 0x2000 && c <= 0x200a;
    }

    /** 从 p 起跳过连续空白，返回首个非空白下标 */
    function skipSpace(src, p, n) {
        while (p < n && isSpace(src.charCodeAt(p))) p++;
        return p;
    }

    /* ---------------- 无损数值 ---------------- */

    /**
     * 超出 Number.MAX_SAFE_INTEGER 的整数（常见于雪花 ID / 订单号）
     * JSON.parse 会四舍五入成另一个数，这里保留原始字面量，序列化时原样输出。
     */
    function RawNumber(raw) {
        this.raw = raw;
    }
    RawNumber.prototype.toString = function () { return this.raw; };
    RawNumber.prototype.valueOf = function () { return Number(this.raw); };

    function isRawNumber(value) {
        return value instanceof RawNumber;
    }

    /**
     * 把大整数字面量替换成不可能与原文冲突的占位字符串，交给原生 JSON.parse，
     * 再由 reviver 还原为 RawNumber。先用原生 parse 校验一次，保证报错位置/文案不受替换影响。
     */
    function parseLossless(text) {
        var value = JSON.parse(text);
        var prefix = '\u007fJN';
        var wrapped = null;
        // 占位符不仅要避开原文，还要避开「转义后解码出来的字符串值」（如原文 "\u007fJN0"）
        while (true) {
            wrapped = protectBigInts(text, prefix);
            if (!wrapped || !hasPlaceholderCollision(value, wrapped.map)) break;
            prefix += '\u007f';
        }
        if (!wrapped) return value;
        return JSON.parse(wrapped.text, function (key, val) {
            if (typeof val === 'string' && Object.prototype.hasOwnProperty.call(wrapped.map, val)) {
                return new RawNumber(wrapped.map[val]);
            }
            return val;
        });
    }

    /** 解析后的字符串值里是否出现占位符（出现则换一个前缀重来） */
    function hasPlaceholderCollision(value, map) {
        var stack = [value];
        while (stack.length) {
            var v = stack.pop();
            if (typeof v === 'string') {
                if (Object.prototype.hasOwnProperty.call(map, v)) return true;
            } else if (v && typeof v === 'object') {
                for (var k in v) {
                    if (Object.prototype.hasOwnProperty.call(v, k)) stack.push(v[k]);
                }
            }
        }
        return false;
    }

    /** 扫描字符串外部的大整数并替换为占位串；没有大整数时返回 null */
    function protectBigInts(text, prefix) {
        var out = '';
        var div = 0;
        var i = 0;
        var n = text.length;
        var inStr = false;
        var map = {};
        var count = 0;
        while (text.indexOf(prefix) !== -1) prefix += '\u007f';

        while (i < n) {
            var c = text.charCodeAt(i);

            if (inStr) {
                if (c === 92) { i += 2; continue; }
                if (c === 34) inStr = false;
                i++;
                continue;
            }

            if (c === 34) { inStr = true; i++; continue; }

            if (c === 45 || (c >= 48 && c <= 57)) {
                var start = i;
                if (c === 45) i++;
                while (i < n) {
                    var d = text.charCodeAt(i);
                    if (d < 48 || d > 57) break;
                    i++;
                }
                var intEnd = i;
                var plainInt = true;

                if (i < n && text.charCodeAt(i) === 46) {
                    plainInt = false;
                    i++;
                    while (i < n && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) i++;
                }
                if (i < n) {
                    var e = text.charCodeAt(i);
                    if (e === 101 || e === 69) {
                        plainInt = false;
                        i++;
                        var sign = text.charCodeAt(i);
                        if (sign === 43 || sign === 45) i++;
                        while (i < n && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) i++;
                    }
                }

                if (plainInt) {
                    var raw = text.slice(start, intEnd);
                    if (!Number.isSafeInteger(Number(raw))) {
                        if (div < start) out += text.slice(div, start);
                        var tag = prefix + (count++);
                        map[tag] = raw;
                        out += '"' + tag + '"';
                        div = intEnd;
                    }
                }
                continue;
            }

            if (div + BUF_CHUNK < i) { out += text.slice(div, i); div = i; }
            i++;
        }

        if (!count) return null;
        if (div < n) out += text.slice(div, n);
        return { text: out, map: map };
    }

    /**
     * 与 JSON.stringify 行为一致的序列化，额外支持 RawNumber（输出原始字面量）。
     * space 支持数字或字符串，语义与原生一致。
     */
    function stringify(value, space) {
        var gap = '';
        if (typeof space === 'number') {
            var num = Math.min(10, Math.max(0, Math.floor(space)));
            gap = num ? new Array(num + 1).join(' ') : '';
        } else if (typeof space === 'string') {
            gap = space.slice(0, 10);
        }

        var stack = [];

        function format(val, depth) {
            if (isRawNumber(val)) return val.raw;

            if (val === null) return 'null';
            var type = typeof val;
            if (type === 'number') return isFinite(val) ? String(val) : 'null';
            if (type === 'boolean') return val ? 'true' : 'false';
            if (type === 'string') return JSON.stringify(val);
            if (type === 'bigint') return String(val);
            if (type !== 'object') return undefined;
            if (typeof val.toJSON === 'function') {
                var json = val.toJSON();
                if (json !== val) return format(json, depth);
            }

            if (stack.indexOf(val) !== -1) {
                throw new TypeError('Converting circular structure to JSON');
            }
            stack.push(val);

            var step = gap ? new Array(depth + 2).join(gap) : '';
            var pad = gap ? new Array(depth + 1).join(gap) : '';
            var out;

            if (Array.isArray(val)) {
                if (!val.length) {
                    out = '[]';
                } else {
                    var items = [];
                    for (var i = 0; i < val.length; i++) {
                        var item = format(val[i], depth + 1);
                        items.push(item === undefined ? 'null' : item);
                    }
                    out = gap
                        ? '[\n' + step + items.join(',\n' + step) + '\n' + pad + ']'
                        : '[' + items.join(',') + ']';
                }
            } else {
                var keys = Object.keys(val);
                var pairs = [];
                for (var k = 0; k < keys.length; k++) {
                    var child = format(val[keys[k]], depth + 1);
                    if (child === undefined) continue;
                    pairs.push(JSON.stringify(keys[k]) + (gap ? ': ' : ':') + child);
                }
                out = !pairs.length ? '{}'
                    : gap
                        ? '{\n' + step + pairs.join(',\n' + step) + '\n' + pad + '}'
                        : '{' + pairs.join(',') + '}';
            }

            stack.pop();
            return out;
        }

        return format(value, 0);
    }

    /**
     * 第一步：规范化书写形式
     * - 去掉字符串外的 // 与 /* 注释
     * - 单引号字符串转为双引号字符串（内部双引号转义、内部换行转义）
     * 按码点扫描 + 分块搬运（见 BUF_CHUNK 处的说明）
     */
    function relaxQuotes(text) {
        var out = '';
        var div = 0;
        var i = 0;
        var n = text.length;
        var inStr = false;
        var q = 0;

        while (i < n) {
            var c = text.charCodeAt(i);
            var next = text.charCodeAt(i + 1);

            if (!inStr) {
                if (c === 47 && next === 47) {                  // //
                    if (div < i) { out += text.slice(div, i); div = i; }
                    i += 2;
                    while (i < n && text.charCodeAt(i) !== 10) i++;
                    div = i;
                    continue;
                }
                if (c === 47 && next === 42) {                  // /*
                    if (div < i) { out += text.slice(div, i); div = i; }
                    i += 2;
                    while (i < n && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) i++;
                    i += 2;
                    div = i < n ? i : n;
                    continue;
                }
                if (c === 34 || c === 39) {                     // " '
                    if (div < i) { out += text.slice(div, i); div = i; }
                    out += '"';
                    div = i + 1;
                    inStr = true;
                    q = c;
                    i++;
                    continue;
                }
                if (div + BUF_CHUNK < i) { out += text.slice(div, i); div = i; }
                i++;
                continue;
            }

            // 字符串内部
            if (div + BUF_CHUNK < i) { out += text.slice(div, i); div = i; }
            if (c === 92) {                                     // \
                if (div < i) { out += text.slice(div, i); div = i; }
                if (next === q) {
                    out += (q === 34 ? '\\"' : "'");            // \' 在单引号串中保留为 '
                } else {
                    out += text[i] + (i + 1 < n ? text[i + 1] : '');
                }
                div = i + 2;
                i += 2;
                continue;
            }
            if (c === q) {
                if (div < i) { out += text.slice(div, i); div = i; }
                out += '"';
                div = i + 1;
                inStr = false;
                i++;
                continue;
            }
            if (c === 34 && q === 39) {
                if (div < i) { out += text.slice(div, i); div = i; }
                out += '\\"';
                div = i + 1;
                i++;
                continue;
            }
            if (c === 10) {
                if (div < i) { out += text.slice(div, i); div = i; }
                out += '\\n';
                div = i + 1;
                i++;
                continue;
            }
            i++;
        }
        if (div < n) out += text.slice(div, n);
        return out;
    }

    /**
     * 第二步：修正结构问题
     * - 删除对象/数组尾随逗号
     * - 为无引号键补上双引号
     */
    function fixStructure(text) {
        var out = '';
        var div = 0;
        var i = 0;
        var n = text.length;
        var inStr = false;

        /** 把 [div, p) 原样搬进 out（div 之前的字符要么已搬走，要么属于将被改写/丢弃的位置） */
        function take(p) {
            if (div < p) { out += text.slice(div, p); div = p; }
        }

        /** 攒够 BUF_CHUNK 才搬运一次，避免逐字符拼接堆出 ConsString */
        function takeChunk(pos) {
            if (div + BUF_CHUNK < pos) { out += text.slice(div, pos); div = pos; }
        }

        while (i < n) {
            var c = text.charCodeAt(i);

            if (inStr) {
                if (c === 92) { take(i); i += 2; continue; }   // \x 转义对整体保留
                if (c === 34) { take(i + 1); inStr = false; i++; continue; }
                takeChunk(i);
                i++;
                continue;
            }

            if (c === 34) { take(i + 1); inStr = true; i++; continue; }

            // 尾随逗号：,{ws}] 或 ,{ws}}
            if (c === 44) {
                var j = skipSpace(text, i + 1, n);
                if (text.charCodeAt(j) === 125 || text.charCodeAt(j) === 93) {
                    take(i);                                     // 到这个逗号为止，逗号不进 out
                    div = i + 1;
                    i++;
                    continue;
                }
            }

            // 无引号键：{ 或 , 之后紧跟标识符且以 : 结束
            if (c === 123 || c === 44) {
                var k = skipSpace(text, i + 1, n);
                if (k < n && BARE_KEY.test(text[k])) {
                    var m = k;
                    while (m < n && BARE_KEY_BODY.test(text[m])) m++;
                    var p = skipSpace(text, m, n);
                    if (text.charCodeAt(p) === 58) {
                        take(i + 1);                             // 连同 { 或 , 一起搬走
                        out += '"' + text.slice(k, m) + '":';
                        div = p + 1;                             // 跳过裸键与冒号
                        i = p + 1;
                        continue;
                    }
                }
            }

            takeChunk(i);
            i++;
        }
        take(n);
        return out;
    }

    /** 完整修复流程：原文 -> 标准 JSON 文本 */
    function repair(text) {
        var relaxed = relaxQuotes(text);
        var fixed = fixStructure(relaxed);
        try {
            JSON.parse(fixed);
            return { ok: true, text: fixed, changed: fixed !== text };
        } catch (err) {
            return { ok: false, text: fixed, changed: fixed !== text, error: err.message };
        }
    }

    /**
     * 宽松解析：标准 JSON 优先，失败则自动修复后重试
     * 返回 { ok, value, mode: 'valid'|'repaired'|'empty', error }
     */
    function parse(text) {
        if (!text || !text.trim()) {
            return { ok: false, mode: 'empty', error: '内容为空' };
        }
        try {
            return { ok: true, mode: 'valid', value: parseLossless(text) };
        } catch (e1) {
            var r = repair(text);
            if (r.ok) {
                return { ok: true, mode: 'repaired', value: parseLossless(r.text), repairedText: r.text };
            }
            return { ok: false, mode: 'invalid', error: e1.message };
        }
    }

    /* ---------------- 容错解析（不完整 JSON 恢复） ---------------- */

    /** 由字符下标换算行号与列号 */
    function lineCol(text, index) {
        var before = text.slice(0, Math.max(0, index));
        var line = before.split('\n').length;
        var lastNl = before.lastIndexOf('\n');
        return { line: line, column: index - lastNl };
    }

    /**
     * 扫描式恢复：在尽量不丢弃内容的前提下把残缺 JSON 修补成合法文本
     * 可处理：末尾截断、未闭合字符串、缺少闭合符、值缺失、多余逗号、
     *         闭合符不匹配、非法字符（跳过并记录位置）
     * 返回 { ok, value, text, fixes, error:{ index, line, column, message } }
     */
    function recover(raw) {
        var text = fixStructure(relaxQuotes(raw));

        // 前置判断：只有以 { 或 [ 开头的文本才做“结构恢复”
        // 否则裸字符串（如 user_name_123）会被扫描器截断成 123 / null，属于误解析
        var head = text.replace(/^\s+/, '').charAt(0);
        if (head !== '{' && head !== '[') {
            return {
                ok: false, value: undefined, text: text, fixes: [],
                error: { index: 0, line: 1, column: 1, message: '不是对象或数组，无法作为 JSON 结构解析' }
            };
        }

        var out = '';
        var div = 0;
        var stack = [];
        var fixes = [];
        var error = null;
        var i = 0;
        var n = text.length;
        var inStr = false;
        var strStart = 0;
        var escaped = false;
        var lastToken = '';
        var cuts = [];          // 可用于「丢弃尾部」的裁剪候选，只留最近的若干个

        function flushAt(p) {
            if (div < p) { out += text.slice(div, p); div = p; }
        }
        function note(index, message) {
            if (error) return;
            var pos = lineCol(text, index);
            error = { index: index, line: pos.line, column: pos.column, message: message };
        }
        function addFix(msg) {
            if (fixes.indexOf(msg) === -1) fixes.push(msg);
        }
        /** 记录一个裁剪候选：把 out 裁到 keep 处、再补上 closers 即可能成为合法 JSON */
        function addCut(keep, closers) {
            if (closers.length > 64 || keep <= 0) return;
            cuts.push({ len: keep, closers: closers });
            if (cuts.length > CUT_LIMIT) cuts.shift();
        }
        function missingClosers() {
            var miss = '';
            for (var s = stack.length - 1; s >= 0; s--) {
                miss += stack[s].ch === 123 ? '}' : ']';
            }
            return miss;
        }

        while (i < n) {
            var c = text.charCodeAt(i);

            // 字符串内部原样输出
            if (inStr) {
                if (div + BUF_CHUNK < i) { out += text.slice(div, i); div = i; }
                if (escaped) { escaped = false; i++; continue; }
                if (c === 92) { escaped = true; i++; continue; }
                if (c === 34) {
                    inStr = false;
                    lastToken = 'value';
                    // 字符串值结束处是最常见的可裁剪点（截断多半发生在 "key":"value", 之后）
                    addCut(out.length + (i - div) + 1, missingClosers());
                }
                i++;
                continue;
            }

            if (c === 34) {
                flushAt(i);
                out += '"';
                div = i + 1;
                inStr = true;
                strStart = i;
                i++;
                continue;
            }

            if (c === 123 || c === 91) {             // { [
                flushAt(i + 1);                      // 连这个开符一起搬走
                stack.push({ ch: c, index: i });
                lastToken = c === 123 ? '{' : '[';
                i++;
                continue;
            }

            if (c === 125 || c === 93) {             // } ]
                var want = c === 125 ? 123 : 91;
                var top = stack[stack.length - 1];
                if (top && top.ch === want) {
                    flushAt(i);
                    if (lastToken === ':') {         // 「键后面直接闭合」补 null
                        out += 'null';
                        addFix('补全缺失的值');
                    }
                    flushAt(i + 1);                  // 搬走这个闭合符
                    stack.pop();
                    var closedLen = out.length;
                    lastToken = 'value';
                    addCut(closedLen, missingClosers());
                    i++;
                    continue;
                }
                if (top) {
                    // 闭合符与栈顶不匹配：先补一个正确的闭合符，当前这个留给下一轮按新栈顶处理
                    note(i, '闭合符号不匹配（此处应为 ' + (top.ch === 123 ? '}' : ']') + '）');
                    flushAt(i);
                    out += (top.ch === 123 ? '}' : ']');
                    stack.pop();
                    addFix('修正不匹配的闭合符号');
                    lastToken = 'value';
                    addCut(out.length + 1, missingClosers());   // +1 是下一轮会搬进来的原闭合符
                    continue;
                }
                note(i, '出现了多余的 ' + text[i]);
                addFix('移除多余的 ' + text[i]);
                flushAt(i);
                div = i + 1;                         // 丢弃这个多余闭合符
                i++;
                continue;
            }

            if (c === 58) {                          // :
                if (div + BUF_CHUNK < i) { out += text.slice(div, i); div = i; }
                lastToken = ':';
                i++;
                continue;
            }

            if (c === 44) {                          // ,
                flushAt(i);
                if (lastToken === ':' || lastToken === ',') {
                    out += 'null';
                    addFix('补全缺失的值');
                }
                out += ',';
                div = i + 1;
                lastToken = ',';
                i++;
                continue;
            }

            if (isSpace(c)) {
                if (div + BUF_CHUNK < i) { out += text.slice(div, i); div = i; }
                i++;
                continue;
            }

            // 字面量窗口取 512：够覆盖任何现实长度的数字/关键字，
            // 又不至于像 text.slice(i) 那样为每个 token 造出尾串视图
            var m = LITERAL_RE.exec(text.slice(i, i + 512));
            if (m) {
                flushAt(i);
                out += m[1];
                div = i + m[1].length;
                i += m[1].length;
                lastToken = 'value';
                addCut(out.length, missingClosers());
                continue;
            }

            note(i, '无法识别的字符 “' + text[i] + '”');
            flushAt(i);
            div = i + 1;                            // 丢弃无法识别的字符
            i++;
        }
        flushAt(n);

        // 收尾：补全未闭合的结构
        if (inStr) {
            note(strStart, '字符串未闭合');
            flushAt(n);
            out += '"';
            div = n;
            addFix('补全未闭合的字符串');
            lastToken = 'value';
        }
        if (lastToken === ':') {
            flushAt(n);
            out += 'null';
            div = n;
            addFix('补全缺失的值');
        }
        if (lastToken === ',') {
            // 与原来的 out.replace(/,\s*$/, '') 等价：跳掉尾部空白，再吃掉紧邻的那一个逗号
            var keep = out.length;
            while (keep > 0 && isSpace(out.charAt(keep - 1))) keep--;
            if (keep > 0 && out.charAt(keep - 1) === ',') keep--;
            out = out.slice(0, keep);
            addFix('移除末尾多余的逗号');
        }

        var missCount = stack.length;
        var missing = [];
        for (var mi = stack.length - 1; mi >= 0; mi--) {
            missing.push(stack[mi].ch === 123 ? '}' : ']');
        }
        if (missing.length) {
            out += missing.join('');
        }
        if (missCount) {
            addFix('补全缺少的闭合符 ' + missing.join(''));
            if (!error) {
                var pos = lineCol(text, Math.max(0, n - 1));
                error = {
                    index: Math.max(0, n - 1),
                    line: pos.line,
                    column: pos.column,
                    message: '内容在末尾被截断，缺少 ' + missing.length + ' 个闭合符（' + missing.join('') + '）'
                };
            }
        }

        // 解析；仍失败则逐步丢弃尾部，保留尽可能多的已解析内容
        var value = null;
        var ok = false;
        var finalText = out;
        try {
            value = parseLossless(out);
            ok = true;
        } catch (e) {
            // 逐步丢弃尾部，保留尽可能多的已解析内容。
            // 只回退到扫描时记下的「裁剪候选」（容器闭合处 / 字面量结束处）：
            // 原来逐字符回退最多 500 次全量 JSON.parse，600KB 输入要 1.8 秒，
            // 且窗口外的 JSON 一律救不回来；候选点让尝试次数与输入长度无关。
            for (var k = cuts.length - 1; k >= 0; k--) {
                var cand = cuts[k];
                var piece = out.slice(0, cand.len).replace(/,\s*$/, '') + cand.closers;
                try {
                    value = parseLossless(piece);
                    ok = true;
                    finalText = piece;
                    break;
                } catch (e2) { /* 继续回退 */ }
            }
            if (ok) addFix('丢弃尾部无法解析的内容');
        }

        if (!ok && !error) {
            var ep = lineCol(text, Math.max(0, n - 1));
            error = {
                index: Math.max(0, n - 1),
                line: ep.line,
                column: ep.column,
                message: '存在无法识别的语法'
            };
        }
        return { ok: ok, value: value, text: finalText, fixes: fixes, error: error };
    }

    /**
     * 递归展开「字符串里套着的 JSON」
     * 接口返回常见 "data":"{\"code\":0}" —— 展开后可直接查看/折叠
     * 仅当解析结果是对象或数组时才替换，避免把 "123" / "true" 之类的字符串改掉
     */
    function expandNestedJson(value, depth, stats) {
        if (depth > 12 || value === null || value === undefined || isRawNumber(value)) return value;

        if (Array.isArray(value)) {
            for (var i = 0; i < value.length; i++) {
                value[i] = expandNestedJson(value[i], depth + 1, stats);
            }
            return value;
        }

        if (typeof value === 'object') {
            Object.keys(value).forEach(function (k) {
                value[k] = expandNestedJson(value[k], depth + 1, stats);
            });
            return value;
        }

        if (typeof value === 'string') {
            var s = value.replace(/^\s+/, '');
            var head = s.charAt(0);
            if (head !== '{' && head !== '[') return value;
            var inner = null;
            try { inner = parseLossless(s); } catch (e) { return value; }
            if (inner === null || typeof inner !== 'object') return value;
            stats.count++;
            return expandNestedJson(inner, depth + 1, stats);
        }

        return value;
    }

    /** 统一套用嵌套展开，并回写展开数量 */
    function withExpand(result) {
        var stats = { count: 0 };
        result.value = expandNestedJson(result.value, 0, stats);
        result.expanded = stats.count;
        return result;
    }

    /**
     * 容错解析入口
     * mode: valid（标准） / repaired（非标准写法已修正） / partial（残缺，已补全） / invalid（无法解析）
     * expanded: 自动展开的「字符串中的嵌套 JSON」数量
     */
    function parseTolerant(text) {
        if (!text || !text.trim()) {
            return { ok: false, mode: 'empty', error: { message: '内容为空' } };
        }
        try {
            return withExpand({ ok: true, mode: 'valid', value: parseLossless(text), fixes: [] });
        } catch (e1) { /* 继续尝试恢复 */ }

        var r = recover(text);
        if (!r.ok) {
            // 再尝试：文本可能本身是「已转义的 JSON」，如 {\"a\":1}
            var unescaped = unescapeJson(text);
            if (unescaped !== text) {
                try {
                    return withExpand({
                        ok: true, mode: 'escaped', value: parseLossless(unescaped),
                        unescapedText: unescaped, fixes: [], error: null                    });
                } catch (e2) {
                    var r2 = recover(unescaped);
                    if (r2.ok) {
                        return withExpand({
                            ok: true, mode: 'escaped', value: r2.value,
                            unescapedText: unescaped, fixes: r2.fixes || [], error: r2.error
                        });
                    }
                }
            }
            return { ok: false, mode: 'invalid', error: r.error || { message: '无法解析为 JSON' } };
        }
        var structural = r.fixes.some(function (f) {
            return f.indexOf('补全') > -1 || f.indexOf('移除') > -1 ||
                   f.indexOf('修正') > -1 || f.indexOf('丢弃') > -1;
        });
        return withExpand({
            ok: true,
            mode: structural ? 'partial' : 'repaired',
            value: r.value,
            recoveredText: r.text,
            fixes: r.fixes,
            error: r.error
        });
    }

    /* ---------------- 字符串转换 ---------------- */

    function escapeJson(str) {
        return str
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')
            .replace(/\n/g, '\\n')
            .replace(/\r/g, '\\r')
            .replace(/\t/g, '\\t');
    }

    function unescapeJson(str) {
        return str.replace(/\\(u[0-9a-fA-F]{4}|.)/g, function (match, group) {
            switch (group) {
                case 'n': return '\n';
                case 'r': return '\r';
                case 't': return '\t';
                case 'b': return '\b';
                case 'f': return '\f';
                case '0': return '\0';
            }
            if (/^u[0-9a-fA-F]{4}$/.test(group)) {
                return String.fromCharCode(parseInt(group.slice(2), 16));
            }
            return group;
        });
    }

    function urlEncode(str) {
        return encodeURIComponent(str);
    }

    function urlDecode(str) {
        try {
            return decodeURIComponent(str.replace(/\+/g, ' '));
        } catch (err) {
            return str;
        }
    }

    function cn2Unicode(str) {
        return str.replace(/[\u0080-\uffff]/g, function (ch) {
            var code = ch.charCodeAt(0);
            return '\\u' + ('0000' + code.toString(16)).slice(-4);
        });
    }

    function unicode2Cn(str) {
        return str.replace(/\\u[0-9a-fA-F]{4}/g, function (m) {
            return String.fromCharCode(parseInt(m.slice(2), 16));
        });
    }

    function pretty(value) {
        return stringify(value, 2);
    }

    function minifyValue(value) {
        return stringify(value);
    }

    global.JSONUtils = {
        SAMPLE: SAMPLE,
        sampleText: function () { return stringify(SAMPLE, 2); },
        parse: parse,
        parseLossless: parseLossless,
        stringify: stringify,
        isRawNumber: isRawNumber,
        repair: repair,
        parseTolerant: parseTolerant,
        recover: recover,
        lineCol: lineCol,
        pretty: pretty,
        minify: minifyValue,
        escapeJson: escapeJson,
        unescapeJson: unescapeJson,
        urlEncode: urlEncode,
        urlDecode: urlDecode,
        cn2Unicode: cn2Unicode,
        unicode2Cn: unicode2Cn
    };
})(window);
