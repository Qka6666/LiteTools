import Foundation

struct CalculatorResult: Identifiable, Hashable {
    let id: String
    let expression: String
    let valueText: String
}

/// 极轻量安全数学表达式求值器（递归下降解析，零外部依赖，无 NSException 崩溃风险）
enum CalculatorEngine {
    static func evaluate(_ rawQuery: String) -> CalculatorResult? {
        let normalized = normalize(rawQuery)
        guard !normalized.isEmpty else { return nil }

        // 必须包含运算符或函数调用，避免纯数字（如 2026）误触发计算器
        let hasOperator = normalized.contains(where: { "+-*/^%".contains($0) })
        let hasFunction = ["sqrt(", "abs(", "round(", "floor(", "ceil("].contains(where: { normalized.contains($0) })
        guard hasOperator || hasFunction else { return nil }

        // 若只是单个负数（如 "-123"），不触发计算器
        if normalized.hasPrefix("-") {
            let rest = normalized.dropFirst()
            if !rest.contains(where: { "+-*/^%(".contains($0) }) {
                return nil
            }
        }

        var parser = Parser(normalized)
        guard let value = parser.parseExpression(), parser.isAtEnd else {
            return nil
        }
        guard value.isFinite, !value.isNaN else { return nil }

        let formatted = formatNumber(value)
        return CalculatorResult(
            id: "calc:\(normalized)=\(formatted)",
            expression: rawQuery.trimmingCharacters(in: .whitespacesAndNewlines),
            valueText: formatted
        )
    }

    private static func normalize(_ input: String) -> String {
        var s = input
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: "×", with: "*")
            .replacingOccurrences(of: "÷", with: "/")
            .replacingOccurrences(of: "（", with: "(")
            .replacingOccurrences(of: "）", with: ")")
            .replacingOccurrences(of: "，", with: "")
            .replacingOccurrences(of: ",", with: "")
            .replacingOccurrences(of: "π", with: "pi")
            .replacingOccurrences(of: "＝", with: "=")

        if s.hasSuffix("=") {
            s.removeLast()
        }
        return s.filter { !$0.isWhitespace }
    }

    private static func formatNumber(_ value: Double) -> String {
        // 消除 0.1 + 0.2 = 0.30000000000000004 等二进制浮点尾数误差
        let roundedTo10 = (value * 1_000_000_000_0).rounded() / 1_000_000_000_0
        let clean = abs(roundedTo10) < 1e-12 ? 0 : roundedTo10

        if abs(clean) >= 1e15 || (clean != 0 && abs(clean) < 1e-8) {
            return String(format: "%.6g", clean)
        }

        if clean.truncatingRemainder(dividingBy: 1) == 0 {
            return String(format: "%.0f", clean)
        }

        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        formatter.usesGroupingSeparator = false
        formatter.minimumFractionDigits = 0
        formatter.maximumFractionDigits = 8
        return formatter.string(from: NSNumber(value: clean)) ?? String(clean)
    }

    private struct Parser {
        private let chars: [Character]
        private var index: Int = 0

        init(_ text: String) {
            self.chars = Array(text)
        }

        var isAtEnd: Bool {
            index >= chars.count
        }

        private var current: Character? {
            index < chars.count ? chars[index] : nil
        }

        mutating func parseExpression() -> Double? {
            guard var left = parseTerm() else { return nil }
            while let op = current, op == "+" || op == "-" {
                index += 1
                guard let right = parseTerm() else { return nil }
                left = (op == "+") ? (left + right) : (left - right)
            }
            return left
        }

        private mutating func parseTerm() -> Double? {
            guard var left = parsePower() else { return nil }
            while let op = current, op == "*" || op == "/" {
                index += 1
                guard let right = parsePower() else { return nil }
                if op == "/" {
                    guard right != 0 else { return nil }
                    left /= right
                } else {
                    left *= right
                }
            }
            return left
        }

        private mutating func parsePower() -> Double? {
            guard var base = parseUnary() else { return nil }
            if current == "^" {
                index += 1
                guard let exp = parsePower() else { return nil } // 右结合
                base = pow(base, exp)
            }
            return base
        }

        private mutating func parseUnary() -> Double? {
            if current == "+" {
                index += 1
                return parseUnary()
            }
            if current == "-" {
                index += 1
                guard let v = parseUnary() else { return nil }
                return -v
            }
            return parsePostfix()
        }

        private mutating func parsePostfix() -> Double? {
            guard var value = parsePrimary() else { return nil }
            while current == "%" {
                index += 1
                value /= 100.0
            }
            return value
        }

        private mutating func parsePrimary() -> Double? {
            guard let ch = current else { return nil }

            if ch == "(" {
                index += 1
                guard let inner = parseExpression(), current == ")" else { return nil }
                index += 1
                return inner
            }

            if ch.isNumber || ch == "." {
                return parseNumber()
            }

            if ch.isLetter {
                return parseIdentifierOrFunction()
            }

            return nil
        }

        private mutating func parseNumber() -> Double? {
            let start = index
            var hasDot = false
            while let ch = current {
                if ch.isNumber {
                    index += 1
                } else if ch == "." && !hasDot {
                    hasDot = true
                    index += 1
                } else {
                    break
                }
            }
            let numStr = String(chars[start..<index])
            return Double(numStr)
        }

        private mutating func parseIdentifierOrFunction() -> Double? {
            let start = index
            while let ch = current, ch.isLetter {
                index += 1
            }
            let name = String(chars[start..<index])

            if current == "(" {
                index += 1
                guard let arg = parseExpression(), current == ")" else { return nil }
                index += 1
                switch name {
                case "sqrt":
                    guard arg >= 0 else { return nil }
                    return sqrt(arg)
                case "abs":
                    return abs(arg)
                case "round":
                    return arg.rounded()
                case "floor":
                    return floor(arg)
                case "ceil":
                    return ceil(arg)
                default:
                    return nil
                }
            }

            switch name {
            case "pi":
                return Double.pi
            case "e":
                return M_E
            default:
                return nil
            }
        }
    }
}
