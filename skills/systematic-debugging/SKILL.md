---
name: systematic-debugging
description: Rigorous root-cause debugging protocol. Isolate, reproduce, formulate hypotheses, test minimally, and eliminate regressions.
---

# Systematic Debugging Skill

Use this skill when investigating bugs, crashes, build errors, or unexpected runtime behaviors.

## Protocol:
1. **Reproduce & Isolate**: Create a minimal reproducible test case, script, or curl command demonstrating the bug.
2. **Examine Evidence**: Check log files, stack traces, and relevant code lines before modifying anything.
3. **Hypothesis Generation**: State 2–3 plausible root causes ranked by probability.
4. **Minimal Interventions**: Apply the smallest surgical change required to fix the issue. Avoid speculative large-scale rewrites.
5. **Verify & Guard**: Re-run the reproduction test to prove the fix, then verify neighboring test suites to prevent regressions.
