/**
 * 轻量级纯 JSON 词法高亮器（替代 118 KB 的全量 highlight.min.js）
 * 输出完全兼容 Highlight.js JSON 语法类名：
 *   hljs-attr / hljs-string / hljs-number / hljs-literal / hljs-punctuation
 */
;(function (global) {
  'use strict'

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }

  function highlightJson(text) {
    var src = String(text == null ? '' : text)
    var n = src.length
    var out = []
    var i = 0
    while (i < n) {
      var ch = src[i]
      if (ch === '"') {
        var start = i++
        while (i < n) {
          var c = src[i++]
          if (c === '\\') { if (i < n) i++ }
          else if (c === '"') break
          else if (c === '\n' || c === '\r') break
        }
        var token = src.slice(start, i)
        // 向后跳过空白判断是否为对象键名（紧跟 ':'）
        var j = i
        while (j < n && (src[j] === ' ' || src[j] === '\t')) j++
        var cls = src[j] === ':' ? 'hljs-attr' : 'hljs-string'
        out.push('<span class="' + cls + '">' + esc(token) + '</span>')
        continue
      }
      if ((ch >= '0' && ch <= '9') || (ch === '-' && i + 1 < n && src[i + 1] >= '0' && src[i + 1] <= '9')) {
        var ns = i++
        while (i < n && /[0-9eE.+\-]/.test(src[i])) i++
        out.push('<span class="hljs-number">' + esc(src.slice(ns, i)) + '</span>')
        continue
      }
      if ((ch === 't' && src.slice(i, i + 4) === 'true' && !/[a-zA-Z0-9_$]/.test(src[i + 4] || '')) ||
          (ch === 'f' && src.slice(i, i + 5) === 'false' && !/[a-zA-Z0-9_$]/.test(src[i + 5] || '')) ||
          (ch === 'n' && src.slice(i, i + 4) === 'null' && !/[a-zA-Z0-9_$]/.test(src[i + 4] || ''))) {
        var len = ch === 'f' ? 5 : 4
        out.push('<span class="hljs-literal">' + src.slice(i, i + len) + '</span>')
        i += len
        continue
      }
      if (ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === ':' || ch === ',') {
        out.push('<span class="hljs-punctuation">' + ch + '</span>')
        i++
        continue
      }
      out.push(esc(ch))
      i++
    }
    return out.join('')
  }

  global.hljs = {
    highlight: function (text) {
      return { value: highlightJson(text) }
    },
  }
})(window)
