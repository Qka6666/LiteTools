/**
 * JSON 对比内核：排序 + 逐层差异（含第三层）+ 字符级差分（多段 LCS）
 * 纯逻辑，无 DOM 依赖；挂载到 window.JSONDiff
 */
(function (global) {
    'use strict';

    var U = global.JSONUtils;

    function isRawNumber(value) {
        return !!(U && U.isRawNumber && U.isRawNumber(value));
    }

    /** 优先使用 JSONUtils 的无损序列化（大整数原样输出） */
    function encode(value) {
        return (U && U.stringify) ? U.stringify(value) : JSON.stringify(value);
    }

    /**
     * 精确比对的层数：
     * 该层以内的基础值差异会精确报出；达到该层的对象/数组若整体不同，
     * 归并为一条「深层」差异（不再继续展开）
     * 3 表示：a / a.b / a.b.c 三层都会被精确比对
     */
    var MAX_DEPTH = 3;

    /**
     * 递归对对象 key 按字母序排序（数组保持元素顺序不变）
     * 返回排序后的新值（不修改原对象）
     */
    function sortJson(value) {
        if (value === null || value === undefined || isRawNumber(value)) return value;
        if (Array.isArray(value)) {
            return value.map(sortJson);
        }
        if (typeof value === 'object') {
            var out = {};
            Object.keys(value).sort().forEach(function (k) {
                out[k] = sortJson(value[k]);
            });
            return out;
        }
        return value;
    }

    /** 序列化为稳定字符串，用于判断“值是否相同” */
    function stableString(value) {
        return encode(sortJson(value));
    }

    /** 大整数按原始字面量比较，避免两边都被舍入成同一个数 */
    function rawEqual(left, right) {
        return isRawNumber(left) && isRawNumber(right) && left.raw === right.raw;
    }

    /**
     * 逐层对比（深度上限由 MAX_DEPTH 控制）
     * 返回 { list, stats }：
     *   list: 差异项数组，每项 { path, kind, left, right }
     *     path: 差异节点路径（如 "app.host"）
     *     kind: 'added'（仅右侧有）/ 'removed'（仅左侧有）/ 'changed'（值不同）/ 'nested'（更深层内容不同）
     *   stats: { total, added, removed, changed, nested }
     */
    function diffToLevel(left, right, path, depth, out) {
        if (!out) out = { list: [], stats: { total: 0, added: 0, removed: 0, changed: 0, nested: 0 } };
        if (!path) path = '';
        if (depth === undefined) depth = 0;

        if (isRawNumber(left) || isRawNumber(right)) {
            if (!rawEqual(left, right)) push(out, path, 'changed', left, right);
            return out;
        }

        var aIsArr = Array.isArray(left);
        var bIsArr = Array.isArray(right);

        // 类型不一致 → 直接视为“值不同”
        if (aIsArr !== bIsArr || typeof left !== typeof right) {
            push(out, path, 'changed', left, right);
            return out;
        }

        if (left === null || right === null || typeof left !== 'object') {
            // 基础值
            if (left !== right) push(out, path, 'changed', left, right);
            return out;
        }

        if (aIsArr) {
            // 数组：保持顺序，逐元素对比（元素路径用 [i]）
            var len = Math.max(left.length, right.length);
            for (var i = 0; i < len; i++) {
                var p = path + '[' + i + ']';
                if (i >= left.length) { push(out, p, 'added', undefined, right[i]); continue; }
                if (i >= right.length) { push(out, p, 'removed', left[i], undefined); continue; }
                diffNode(left[i], right[i], p, depth + 1, out);
            }
            return out;
        }

        // 对象：按 key 排序后对比
        var keys = Object.keys(sortJson(left));
        var rkeys = Object.keys(sortJson(right));
        var all = {};
        keys.forEach(function (k) { all[k] = true; });
        rkeys.forEach(function (k) { all[k] = true; });

        Object.keys(all).sort().forEach(function (k) {
            var p = path ? (path + '.' + k) : k;
            var inL = k in left;
            var inR = k in right;
            if (!inL && inR) { push(out, p, 'added', undefined, right[k]); return; }
            if (inL && !inR) { push(out, p, 'removed', left[k], undefined); return; }
            diffNode(left[k], right[k], p, depth + 1, out);
        });

        return out;
    }

    /**
     * 对比单个节点：
     * - 基础值（非对象/数组）：任意深度都判 changed
     * - 对象/数组：
     *   - depth < MAX_DEPTH：继续递归展开
     *   - depth >= MAX_DEPTH：只判断整体是否相等，不等则标 nested（归并到该层节点）
     */
    function diffNode(left, right, path, depth, out) {
        if (isRawNumber(left) || isRawNumber(right)) {
            if (!rawEqual(left, right)) push(out, path, 'changed', left, right);
            return;
        }

        var aObj = (left !== null && typeof left === 'object');
        var bObj = (right !== null && typeof right === 'object');

        // 至少一侧是基础值 → 直接比较值
        if (!aObj || !bObj) {
            if (stableString(left) !== stableString(right)) {
                push(out, path, 'changed', left, right);
            }
            return;
        }

        // 两侧都是对象/数组
        if (depth >= MAX_DEPTH) {
            if (stableString(left) !== stableString(right)) {
                push(out, path, 'nested', left, right);
            }
            return;
        }
        diffToLevel(left, right, path, depth, out);
    }

    function push(out, path, kind, left, right) {
        out.list.push({ path: path, kind: kind, left: left, right: right });
        out.stats.total++;
        out.stats[kind]++;
    }

    /**
     * 便捷入口：排序 + 对比，返回 { sortedLeft, sortedRight, list, stats }
     */
    function compare(leftText, rightText) {
        var sortedLeft = sortJson(leftText);
        var sortedRight = sortJson(rightText);
        var result = diffToLevel(sortedLeft, sortedRight);
        return {
            sortedLeft: sortedLeft,
            sortedRight: sortedRight,
            list: result.list,
            stats: result.stats
        };
    }

    /* ==================== 字符级差分（多段 LCS） ==================== */

    /**
     * 单对文本 LCS 的 DP 单元上限（n×m，按码点计）。
     * 超过则不做字符级细分，把中间段整体作为一个差异块返回：
     * 宁可粗一点，也不能让长文本把内存打爆。
     * 1_000_000 单元 ≈ 4MB（Int32Array），单次毫秒级。
     */
    var CHAR_LCS_LIMIT = 1000000;

    /**
     * 拆成码点序列，并记录每个码点起始处的 UTF-16 偏移。
     * 差分必须跑在码点上：「😀」与「🔥」的高位代理都是 \uD83D，
     * 按码元差分会把代理对从中间切开，渲染时就变成两个「�」。
     */
    function toCodePoints(str) {
        var codes = [], offs = [];
        for (var i = 0; i < str.length;) {
            var cp = str.codePointAt(i);
            codes.push(cp);
            offs.push(i);
            i += cp > 0xFFFF ? 2 : 1;      // 星平面字符占两个码元
        }
        offs.push(str.length);             // 尾哨兵：码点下标 codes.length 对应末尾偏移
        return { codes: codes, offs: offs };
    }

    /** 追加一个区间到某侧的区间列表，相邻区间自动合并 */
    function pushRange(list, start, end) {
        if (end <= start) return;
        var last = list.length ? list[list.length - 1] : null;
        if (last && last[1] >= start) {
            if (end > last[1]) last[1] = end;
            return;
        }
        list.push([start, end]);
    }

    /**
     * 记入一个差异块，并做 D5「段内收紧」：
     * 两侧都有内容时，去掉区间两端两侧相同的字符，
     * 收缩到 [段内首个差异位, 段内末个差异位]。
     * 坐标均为码点坐标（已含公共前缀偏移），区间半开 [start, end)；
     * 结果先收进 list，最后由调用方统一映射回 UTF-16 偏移。
     */
    function pushBlock(list, aStart, aEnd, bStart, bEnd, ac, bc) {
        while (aStart < aEnd && bStart < bEnd && ac[aStart] === bc[bStart]) {
            aStart++; bStart++;
        }
        while (aEnd > aStart && bEnd > bStart && ac[aEnd - 1] === bc[bEnd - 1]) {
            aEnd--; bEnd--;
        }
        if (aEnd <= aStart && bEnd <= bStart) return;   // 收紧后已无差异
        list.push({ aStart: aStart, aEnd: aEnd, bStart: bStart, bEnd: bEnd });
    }

    /**
     * 单对文本的字符级差分：输出多段互相独立的差异区间。
     *
     * 注意：差异列表当前用的是 diffSpan（单段连续口径）。本函数保留为
     *       「精确到字符」的多段口径，暂未被界面调用 —— 它能只标真正变化的字符，
     *       代价是会被中间夹着的相同字符打断（⟦tr⟧u⟦e⟧）。
     *
     * 步骤：公共首尾裁剪 → 中间段 LCS（DP + 回溯）→ 连续非匹配字符收成一个差异块
     *      → 每块按 D5 收紧 → 拆成左右两侧的区间列表。
     * 公共前后缀裁剪是 LCS 的等价优化（不改变最优解），能让常见场景的 DP 规模骤降：
     * 两个 token 只差几个字符时，中间段通常只有个位数长度。
     * 全程按「码点」而非「码元」运算，区间边界天然落在字符边界上。
     *
     * @param {string} leftText  左侧文本
     * @param {string} rightText 右侧文本
     * @returns {{blocks: Array, a: Array, b: Array}}
     *   blocks: [{ aStart, aEnd, bStart, bEnd, type }]，type ∈ change | insert | delete
     *           坐标与 a / b 一致，都是 UTF-16 偏移、半开区间
     *   a / b:  各自的差异区间列表，元素为 [start, end)
     */
    function diffChars(leftText, rightText) {
        var a = (leftText === undefined || leftText === null) ? '' : String(leftText);
        var b = (rightText === undefined || rightText === null) ? '' : String(rightText);

        var out = { blocks: [], a: [], b: [] };
        if (a === b) return out;

        var A = toCodePoints(a);
        var B = toCodePoints(b);
        var ac = A.codes, bc = B.codes;

        // 公共前缀 / 后缀（码点级）
        var maxPre = Math.min(ac.length, bc.length);
        var pre = 0;
        while (pre < maxPre && ac[pre] === bc[pre]) pre++;

        // 公共后缀（不能与前缀重叠）
        var maxSuf = Math.min(ac.length, bc.length) - pre;
        var suf = 0;
        while (suf < maxSuf && ac[ac.length - 1 - suf] === bc[bc.length - 1 - suf]) suf++;

        var an = ac.length - suf, bn = bc.length - suf;   // 中间段 = [pre, an) / [pre, bn)
        var am = ac.slice(pre, an);
        var bm = bc.slice(pre, bn);

        var pBlocks = [];      // 码点坐标的差异块，最后统一映射回码元偏移

        // 一侧为空（纯插入/纯删除），或中间段过大 → 整体作为一个差异块
        if (!am.length || !bm.length || am.length * bm.length > CHAR_LCS_LIMIT) {
            pushBlock(pBlocks, pre, an, pre, bn, ac, bc);
        } else {
            // 中间段 LCS：dp[i][j] = am[0..i) 与 bm[0..j) 的 LCS 长度
            var n = am.length, m = bm.length, w = m + 1;
            var dp = new Int32Array((n + 1) * w);
            for (var i = 1; i <= n; i++) {
                var rowCur = i * w, rowPrev = rowCur - w;
                var ca = am[i - 1];
                for (var j = 1; j <= m; j++) {
                    if (ca === bm[j - 1]) {
                        dp[rowCur + j] = dp[rowPrev + j - 1] + 1;
                    } else {
                        var up = dp[rowPrev + j], lf = dp[rowCur + j - 1];
                        dp[rowCur + j] = up >= lf ? up : lf;
                    }
                }
            }

            // 回溯出编辑序列（1=匹配 2=仅左侧有 3=仅右侧有），再反转成正向
            var ops = [];
            var pi = n, pj = m;
            while (pi > 0 || pj > 0) {
                if (pi > 0 && pj > 0 &&
                    am[pi - 1] === bm[pj - 1] &&
                    dp[pi * w + pj] === dp[(pi - 1) * w + pj - 1] + 1) {
                    ops.push(1); pi--; pj--;
                } else if (pi > 0 && (pj === 0 || dp[(pi - 1) * w + pj] >= dp[pi * w + pj - 1])) {
                    ops.push(2); pi--;
                } else {
                    ops.push(3); pj--;
                }
            }
            ops.reverse();

            // 连续的「非匹配」字符收成一个差异块（匹配字符是块与块之间的分界）
            var ai = 0, bi = 0, runA = -1, runB = -1;
            for (var k = 0; k < ops.length; k++) {
                if (ops[k] === 1) {
                    if (runA >= 0 || runB >= 0) {
                        pushBlock(pBlocks, pre + runA, pre + ai, pre + runB, pre + bi, ac, bc);
                        runA = -1; runB = -1;
                    }
                    ai++; bi++;
                } else {
                    if (runA < 0 && runB < 0) { runA = ai; runB = bi; }
                    if (ops[k] === 2) ai++; else bi++;
                }
            }
            if (runA >= 0 || runB >= 0) {
                pushBlock(pBlocks, pre + runA, pre + ai, pre + runB, pre + bi, ac, bc);
            }
        }

        // 码点坐标 → UTF-16 偏移（边界一定落在字符边界上，不会切开代理对）
        pBlocks.forEach(function (blk) {
            var aStart = A.offs[blk.aStart], aEnd = A.offs[blk.aEnd];
            var bStart = B.offs[blk.bStart], bEnd = B.offs[blk.bEnd];
            out.blocks.push({
                aStart: aStart, aEnd: aEnd, bStart: bStart, bEnd: bEnd,
                type: (aEnd > aStart && bEnd > bStart) ? 'change' : (aEnd > aStart ? 'delete' : 'insert')
            });
            pushRange(out.a, aStart, aEnd);
            pushRange(out.b, bStart, bEnd);
        });

        return out;
    }

    /* ==================== 差异区间定位（单段连续） ==================== */

    /**
     * 单段差异定位：从「第一个不同的字符」连续标到「最后一个不同的字符」。
     *
     * 与 diffChars 的分工：
     *   diffChars —— LCS 多段，只标真正变化的字符；但会被中间夹着的公共字符打断，
     *                如 `true → null` 切成 ⟦tr⟧u⟦e⟧ / ⟦n⟧u⟦ll⟧，观感是断续的；
     *   diffSpan  —— 单段连续，中间夹着的公共字符也一并落在区间内，
     *                观感上「改了哪一整段」一目了然，代价是区间可能比实际改动略宽。
     * 差异列表用的是后者（lib/index.js）。
     *
     * 全程按「码点」运算，代理对不会被切开；两侧完全相同时返回 null。
     *
     * @param {string} leftText  左侧文本
     * @param {string} rightText 右侧文本
     * @returns {{aStart:number, aEnd:number, bStart:number, bEnd:number, type:string}|null}
     *   区间为 UTF-16 偏移、半开 [start, end)，可直接用于 slice；
     *   type ∈ change | insert | delete；纯插入 / 纯删除时其中一侧是空区间 [x, x)
     */
    function diffSpan(leftText, rightText) {
        var a = (leftText === undefined || leftText === null) ? '' : String(leftText);
        var b = (rightText === undefined || rightText === null) ? '' : String(rightText);
        if (a === b) return null;

        var A = toCodePoints(a), B = toCodePoints(b);
        var ac = A.codes, bc = B.codes;

        // 公共前缀
        var maxPre = Math.min(ac.length, bc.length);
        var pre = 0;
        while (pre < maxPre && ac[pre] === bc[pre]) pre++;

        // 公共后缀（不能与前缀重叠）
        var maxSuf = Math.min(ac.length, bc.length) - pre;
        var suf = 0;
        while (suf < maxSuf && ac[ac.length - 1 - suf] === bc[bc.length - 1 - suf]) suf++;

        var aStart = A.offs[pre], aEnd = A.offs[ac.length - suf];
        var bStart = B.offs[pre], bEnd = B.offs[bc.length - suf];

        return {
            aStart: aStart, aEnd: aEnd, bStart: bStart, bEnd: bEnd,
            type: (aEnd > aStart && bEnd > bStart) ? 'change'
                : (aEnd > aStart ? 'delete' : 'insert')
        };
    }

    global.JSONDiff = {
        sortJson: sortJson,
        diffToLevel: diffToLevel,
        diffToLevel2: diffToLevel,   // 兼容旧名
        compare: compare,
        stableString: stableString,
        MAX_DEPTH: MAX_DEPTH,
        diffChars: diffChars,
        diffSpan: diffSpan,
        CHAR_LCS_LIMIT: CHAR_LCS_LIMIT
    };
})(window);
