---
id: S55-T5
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: false
depends_on:
  - S55-T1
allowed_paths:
  - tests/functions/provider-cache.test.ts
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

`tests/functions/provider-cache.test.ts:527` ("failed and non-storable first responses leave no caller pending") fails intermittently in the **full** suite: settled 1 of 2 at line 542. It passes 15/15 when run alone. It has failed in 2 of about 6 full-suite runs on a loaded machine.

This test guards the "no caller pending" hang class, which cost a full night in S54. So the **first job is diagnosis**: decide whether a caller really can stay pending in `scripts/lib/provider-cache.ts` (`cachedFetch`), or whether this is test timing. You may change only the test file. Spend few tokens.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Step 1: diagnose (required, report the evidence)

1. **Reproduce.** Run the full suite (`npm run test:functions`) up to 50 times, or until you have 3 failures. Also run the file alone 50 times. Record the counts.
2. **Instrument temporarily.** For example, add per-caller labels in the test, or a scratch copy of the test under `/tmp`. Record which caller stays pending and in which case: status 0, a 200 with an error body, or a 500.
3. **Read `cachedFetch`.** Check whether any code path can leave a caller unsettled, for example:
   - a waiter registered after the first request settled;
   - an early return without resolving or rejecting;
   - an `await` on a promise that is never settled;
   - a timer the test's `FakeTime` does not drive, such as a real `setTimeout` or a timer created before `FakeTime` was installed.

   S54-T13 removed the single-flight `inFlight` map, so concurrent identical calls are independent. Confirm that.
4. **Check for leaks.** Check whether an earlier test in the same file leaves timers or `FakeTime` installed, or a global `fetch` stub, so that this test runs against the wrong clock.

## Step 2: decide

- **The code can leave a caller pending:** STOP. Change nothing. Report `blocked` with the exact path, a minimal reproduction and the proposed code fix. That fix gets its own brief.
- **It is test timing or leakage only:** make the test deterministic without weakening what it guards.
  - Use its own `FakeTime`, restored in `finally`, and no real timers.
  - Await settlement explicitly instead of relying on one fixed `tickAsync(1000)`. For example, tick in steps until both promises settle, with a bounded loop that fails the test if they never settle.
  - Keep both assertions: both callers settle, and nothing is stored.
  - A caller that really stays pending must still fail the test, and must not hang it.
- Change no other test, and no code.

# Acceptance criteria

1. The report contains the diagnosis evidence: the run counts, which caller stayed pending, and the root cause, with the code path that rules out a real hang.
2. If changed, the test passes in 30 consecutive full-suite runs. Report the count.
3. The test still fails when `cachedFetch` is made to drop a caller. Show this with a temporary local mutation that you then revert, not committed.
4. All verification commands pass, and `s55-check-diff.py` exits 0.
