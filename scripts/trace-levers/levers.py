#!/usr/bin/env python3
"""Rank token-spend levers from an ai-traces DuckDB (ai-traces schema).

Usage: levers.py [--db ~/.ai-traces/traces.duckdb] [--days 30] [--json]
Needs the duckdb module (the traces venv has it: ~/.ai-traces/.venv/bin/python levers.py).
Prints aggregate numbers only, never prompt text.
"""
import argparse, json, os, sys

try:
    import duckdb
except ImportError:
    sys.exit("levers.py: needs duckdb; run it with ~/.ai-traces/.venv/bin/python")

ap = argparse.ArgumentParser()
ap.add_argument("--db", default=os.path.expanduser("~/.ai-traces/traces.duckdb"))
ap.add_argument("--days", type=int, default=30)
ap.add_argument("--json", action="store_true")
a = ap.parse_args()
c = duckdb.connect(a.db, read_only=True)
D = int(a.days)

def one(sql):
    return c.execute(sql).fetchone()

WIN = f"c.ts >= now() - interval {D} day and c.model like 'claude%'"
X = f"""with x as (select c.*, p.cache_write_5m pw5, p.cache_write_1h pw1, p.cache_read pr, p.output po,
  epoch(c.ts - lag(c.ts) over w) gap, row_number() over w rn, lag(c.message_id) over w prev_msg
  from calls c join prices p on p.model = c.model_key where {WIN}
  window w as (partition by c.session_id, coalesce(c.agent_id,'') order by c.ts))"""

total, side = one(X + " select sum(cost_usd), sum(cost_usd) filter (where is_sidechain) from x")
cw, cr, outc = one(X + " select sum(cache_write_5m_tokens*pw5+cache_write_1h_tokens*pw1)/1e6, sum(cache_read_tokens*pr)/1e6, sum(output_tokens*po)/1e6 from x")
opus_side, opus_side_ctx = one(X + " select sum(cost_usd), avg(prompt_tokens) from x where is_sidechain and model like 'claude-opus%'")
expiry = one(X + " select sum(cache_write_5m_tokens*pw5+cache_write_1h_tokens*pw1)/1e6 from x where is_sidechain and rn>1 and gap>300")[0]
big_ctx, big_ctx_calls = one(X + " select sum(cost_usd), count(*) from x where prompt_tokens>=200000")
small_ctx_rate = one(X + " select avg(cost_usd) from x where prompt_tokens between 50000 and 200000")[0]
big_ctx_rate = one(X + " select avg(cost_usd) from x where prompt_tokens>=200000")[0]
big_out = one(f"""select count(*), sum(r.result_chars) from tool_calls t join tool_results r using(tool_use_id)
  where t.ts >= now() - interval {D} day and r.result_chars > 10000""")
rereads = one(f"""select coalesce(sum(n-1),0) from (select count(*) n from tool_calls where tool_name='Read'
  and ts >= now() - interval {D} day group by session_id, agent_id, input->>'file_path' having n>1)""")[0]

f = lambda v: float(v or 0)
levers = [
    {"lever": "Opus subagents: move mechanical cards to Sonnet",
     "spend": f(opus_side), "detail": f"avg context {int(f(opus_side_ctx)/1000)}k; Sonnet is half the price per token",
     "est_saving": f(opus_side) * 0.5 * 0.5},  # half the cards move, half the price
    {"lever": "Contexts past 200k: hand off to a fresh agent",
     "spend": f(big_ctx), "detail": f"{big_ctx_calls} calls at ${f(big_ctx_rate):.3f}/call vs ${f(small_ctx_rate):.3f} under 200k",
     "est_saving": f(big_ctx) - f(big_ctx_calls) * f(small_ctx_rate)},
    {"lever": "Subagent waits over 5 min: cache expires, full rewrite",
     "spend": f(expiry), "detail": "wait in 240 s chunks so the 5-minute cache stays warm",
     "est_saving": f(expiry) * 0.9},
    {"lever": "Tool results over 10k chars: cap output",
     "spend": None, "detail": f"{big_out[0]} results, {f(big_out[1])/1e6:.1f}M chars carried in context", "est_saving": None},
    {"lever": "Re-reads of an unchanged file", "spend": None, "detail": f"{int(rereads)} repeat Reads", "est_saving": None},
]
summary = {"days": D, "claude_cost": f(total), "subagent_share": f(side) / f(total) if total else 0,
           "cost_by_class": {"cache_write": f(cw), "cache_read": f(cr), "output": f(outc)}, "levers": levers}

if a.json:
    print(json.dumps(summary, indent=1)); sys.exit()
print(f"Last {D} days: ${summary['claude_cost']:,.0f} on Claude; subagents {summary['subagent_share']:.0%}")
print("By class: " + ", ".join(f"{k} ${v:,.0f}" for k, v in summary["cost_by_class"].items()))
for l in sorted(levers, key=lambda l: -(l["est_saving"] or 0)):
    s = f"${l['est_saving']:,.0f}" if l["est_saving"] is not None else "-"
    print(f"- {l['lever']}: save ~{s} [simulated]. {l['detail']}")
