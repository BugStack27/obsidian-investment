#!/usr/bin/env python3
"""Read-only planner for `fund-record` blocks in fund investment notes.

Input: a fund note path + extracted transaction rows (JSON).
Output: which rows may be appended, which are duplicates, and where each new
row must be inserted. This script NEVER writes to the note.

Usage:
  python plan_trades.py --note <note.md> --rows <rows.json>
"""

import argparse
import json
import re
import sys
from datetime import date
from decimal import Decimal, InvalidOperation

TYPES = ("buy", "sell", "dividend")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
FENCE_OPEN_RE = re.compile(r"^```fund-record(?=\s|$)")
FENCE_CLOSE_RE = re.compile(r"^```\s*$")

# Statuses that must never reach the note. Checked before any other rule: a
# cancelled or unsettled order has no business in the ledger even when its
# type/amount/shares look perfectly valid.
CANCELLED_STATUS = ("撤销", "撤单", "取消", "已退款", "退款", "退回", "失败", "未成交", "已拒绝", "作废")
# 「交易进行中」不含「确认」二字，必须单列。用户 2026-11-27 明确：进行中可录入，
# 因此这里只出告警不拦截；拦截清单只保留撤销/失败一类。
PENDING_STATUS = ("进行中", "交易中", "在途", "确认中", "待确认", "未确认", "处理中", "待处理", "待支付", "已受理")


def status_block_reason(status):
    s = str(status or "").strip()
    if not s:
        return None
    for kw in CANCELLED_STATUS:
        if kw in s:
            return f"CANCELLED_STATUS: 状态「{s}」为撤销/失败，非有效成交，禁止入库"
    return None


def status_warning(status):
    s = str(status or "").strip()
    if not s:
        return None
    for kw in PENDING_STATUS:
        if kw in s:
            return f"PENDING_STATUS: 状态「{s}」尚未确认，已按用户要求录入，需次日核对是否成交"
    return None


def norm_amount(raw):
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    for ch in (",", "，", "¥", "￥", " ", "\u00a0"):
        s = s.replace(ch, "")
    neg = s.startswith("-")
    if s[:1] in "+-":
        s = s[1:]
    try:
        d = Decimal(s)
    except InvalidOperation:
        return None
    return -d if neg else d


def fmt_amount(d):
    s = format(d, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s or "0"


def parse_existing(line):
    parts = line.split(",")
    if len(parts) < 3:
        return None
    t = parts[0].strip()
    d = parts[1].strip()
    if t not in TYPES or not DATE_RE.match(d):
        return None
    amt = norm_amount(parts[2])
    shares_raw = parts[3].strip() if len(parts) > 3 else ""
    shares_val = norm_amount(shares_raw)
    # 卖出行常写成 `sell,date,,份额,,`（金额留空），不能因为没有金额就当作非记录：
    # 它仍是锚点/顺序的一部分，漏掉会把新行插到时间序前面。
    if amt is None and shares_val is None:
        return None
    return {
        "type": t,
        "date": d,
        "amount": amt,
        "shares": shares_raw,
        "shares_val": shares_val,
    }


def rec_key(rec):
    if rec.get("amount") is not None:
        return (rec["date"], rec["amount"])
    return (rec["date"], ("shares", rec.get("shares_val")))


def locate_block(lines):
    for i, line in enumerate(lines):
        if FENCE_OPEN_RE.match(line.rstrip("\r\n")):
            j = i + 1
            while j < len(lines) and not FENCE_CLOSE_RE.match(lines[j].strip()):
                j += 1
            closed = j < len(lines)
            return i, (j if closed else None), closed
    return None, None, False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--note", required=True, help="path to the fund note (.md)")
    ap.add_argument("--rows", required=True, help="path to extracted rows JSON")
    args = ap.parse_args()

    with open(args.note, encoding="utf-8") as f:
        text = f.read()
    lines = text.split("\n")

    with open(args.rows, encoding="utf-8") as f:
        payload = json.load(f)
    rows = payload.get("rows", []) if isinstance(payload, dict) else payload

    warnings = []
    result = {
        "note": args.note,
        "block_found": False,
        "to_add": [],
        "blocked": [],
        "skipped": [],
        "conflicts": [],
        "warnings": warnings,
        "insertion_groups": [],
        "existing_record_count": 0,
    }

    open_idx, close_idx, closed = locate_block(lines)
    if open_idx is None:
        warnings.append("NO_FUND_RECORD_BLOCK: 该笔记没有 fund-record 代码块，需先确认是否新建块")
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    if not closed:
        warnings.append("BLOCK_NOT_CLOSED: 未找到闭合围栏，按文件末尾处理")

    result["block_found"] = True
    result["fence_open_line"] = open_idx + 1
    result["fence_open_text"] = lines[open_idx]
    end_idx = close_idx if closed else len(lines)
    result["fence_close_line"] = (close_idx + 1) if closed else None

    # existing records: absolute line no (1-based) -> parsed
    existing = []
    for i in range(open_idx + 1, end_idx):
        rec = parse_existing(lines[i])
        if rec:
            rec["line_no"] = i + 1
            rec["text"] = lines[i]
            existing.append(rec)
    result["existing_record_count"] = len(existing)

    by_key = {}
    for rec in existing:
        by_key.setdefault(rec_key(rec), []).append(rec)

    today = date.today()
    seen_in_input = {}
    planned = []

    for idx, row in enumerate(rows):
        seq = row.get("seq", idx + 1)
        raw_type = str(row.get("type", "")).strip().lower()
        type_map = {
            "买入": "buy", "申购": "buy", "定投": "buy", "加仓": "buy", "认购": "buy",
            "卖出": "sell", "赎回": "sell", "减仓": "sell",
            "分红": "dividend", "红利": "dividend", "现金分红": "dividend",
        }
        t = type_map.get(raw_type, raw_type)
        d = str(row.get("date", "")).strip()
        amt = norm_amount(row.get("amount"))
        shares_raw = str(row.get("shares", "") or "").strip()
        shares = norm_amount(shares_raw)
        fee = norm_amount(row.get("fee"))
        note = str(row.get("note", "") or "").strip().replace(",", " ")

        status = str(row.get("status", "") or "").strip()
        block_reason = status_block_reason(status)
        if block_reason is None:
            if t not in TYPES:
                block_reason = "BAD_TYPE: 交易类型无法映射为 buy/sell/dividend"
            elif not DATE_RE.match(d):
                block_reason = "BAD_DATE: 日期不是 YYYY-MM-DD"
            elif amt is None and shares is None:
                block_reason = "EMPTY_VALUE: 金额与份额都为空"
            elif t == "sell" and shares is None:
                block_reason = "SELL_WITHOUT_SHARES: 卖出缺少份额，插件不会减少持仓（仅金额不足以入库）"
            elif t == "buy" and amt is None:
                block_reason = "BUY_WITHOUT_AMOUNT: 买入缺少金额"
        if block_reason:
            result["blocked"].append({"seq": seq, "date": d, "type": t, "status": status,
                                      "amount": fmt_amount(amt) if amt is not None else "",
                                      "reason": block_reason})

            continue
        sw = status_warning(status)
        if sw:
            warnings.append(f"{sw} seq={seq} date={d}")
        if d > today.isoformat():
            warnings.append(f"FUTURE_DATE: seq={seq} date={d} 晚于今天 {today.isoformat()}，建议与用户核对")

        key = (d, amt) if amt is not None else (d, ("shares", shares))
        if key in by_key:
            same = by_key[key]
            if any(r["type"] == t for r in same):
                result["skipped"].append({
                    "seq": seq, "date": d, "type": t,
                    "amount": fmt_amount(amt) if amt is not None else "",
                    "reason": "DUPLICATE_EXISTING",
                    "matched_line_no": same[0]["line_no"],
                    "matched_text": same[0]["text"],
                })
            else:
                result["conflicts"].append({
                    "seq": seq, "date": d, "type": t,
                    "amount": fmt_amount(amt) if amt is not None else "",
                    "reason": "SAME_DAY_SAME_AMOUNT_DIFF_TYPE",
                    "existing_lines": [r["text"] for r in same],
                })
            continue
        if key in seen_in_input:
            result["skipped"].append({
                "seq": seq, "date": d, "type": t,
                "amount": fmt_amount(amt) if amt is not None else "",
                "reason": "DUPLICATE_IN_INPUT", "matched_seq": seen_in_input[key],
            })
            continue

        seen_in_input[key] = seq
        amt_s = fmt_amount(amt) if amt is not None else ""
        shares_s = fmt_amount(shares) if shares is not None else ""
        fee_s = fmt_amount(fee) if fee is not None else ""
        line = f"{t},{d},{amt_s},{shares_s},{fee_s},{note}"
        planned.append({"seq": seq, "date": d, "type": t,
                        "amount": amt_s, "shares": shares_s,
                        "fee": fee_s, "line": line})

    # anchor: last existing record whose date <= new date; else before first record
    planned.sort(key=lambda r: r["date"])  # stable: keeps input order within a date
    groups = {}
    for rec in planned:
        anchor = None
        for ex in existing:
            if ex["date"] <= rec["date"]:
                anchor = ex
            else:
                break
        if anchor:
            gk = ("after", anchor["line_no"])
            if gk not in groups:
                groups[gk] = {"position": "after", "anchor_line_no": anchor["line_no"],
                              "anchor_text": anchor["text"], "new_lines": []}
            groups[gk]["new_lines"].append(rec["line"])
        else:
            first = existing[0] if existing else None
            if first:
                gk = ("before", first["line_no"])
                if gk not in groups:
                    groups[gk] = {"position": "before", "anchor_line_no": first["line_no"],
                                  "anchor_text": first["text"], "new_lines": []}
                groups[gk]["new_lines"].append(rec["line"])
            else:
                # 块内无记录：锚到块内最后一行非空内容（通常是注释行），而不是围栏行
                anchor_idx = open_idx
                for k in range(end_idx - 1, open_idx, -1):
                    if lines[k].strip():
                        anchor_idx = k
                        break
                gk = ("after", anchor_idx + 1)
                if gk not in groups:
                    groups[gk] = {"position": "after", "anchor_line_no": anchor_idx + 1,
                                  "anchor_text": lines[anchor_idx], "new_lines": []}
                groups[gk]["new_lines"].append(rec["line"])

    result["to_add"] = planned
    result["insertion_groups"] = list(groups.values())
    result["summary"] = {
        "input_rows": len(rows),
        "to_add": len(planned),
        "skipped_duplicate": sum(1 for x in result["skipped"] if x["reason"] == "DUPLICATE_EXISTING"),
        "skipped_input_duplicate": sum(1 for x in result["skipped"] if x["reason"] == "DUPLICATE_IN_INPUT"),
        "blocked": len(result["blocked"]),
        "conflicts": len(result["conflicts"]),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
