# Tooling update qualification — 2 December 2026

CO-291 separates the safe tooling candidate from the failed Playwright update in
PR493. Update Biome 2.6.4 to 2.6.9 and es-module-lexer 3.0.4 to 3.0.5 while retaining
the existing exact Playwright 1.64.1 package and lock resolution. No runtime source,
lint rules, browser projects, assertions, retry policy or test deadlines change.

The original PR493 head `7364a4b72f339fbeb873fbb7e7182ee335eb9774` used Playwright
1.65.1. Native run `46358954032`, WebKit job `141649922876`, failed the Microsoft
operation test at the exact completion-URL assertion: expected the fixed callback
completion URL, received an empty URL and an assertion error. Protected WebKit job
`141649922762` also failed, with later fixture builds reporting an existing output
directory. Those results remain failures; their complete causal relationship is
not established by the ordinary-browser reproduction.

The unchanged two-test Microsoft operation suite was reproduced locally on Debian
13 / Node 24.22.3 using the matching Playwright browser downloads. Version 1.65.1
failed the same completion assertion (one failed, one passed). The existing 1.64.1
baseline passed both tests. This is a version-specific qualification failure, not
proof of a live Microsoft incident or a universal upstream defect. The local
browser prerequisites were supplied outside the repository; no project or CI
security configuration was changed.

Keep the 1.65.x upgrade unqualified under CO-291 until the same unchanged ordinary
and protected WebKit contracts pass with an understood correction. Do not waive
COOP isolation, exact callback, native cookie custody, at-most-once operation,
cleanup or role/customer/reset assertions to admit it. No Dependabot ignore rule
is introduced; future updates still require the complete gates.

The remaining two development-only updates use the existing locked install and
quality/security policies. Full candidate CI, independent review and Main checks
are still required. This note does not claim complete browser or release acceptance.

## Follow-up qualification and CI prerequisites

Playwright 1.65.2 was also tested with the same unchanged Microsoft operation
suite: one failed at the same completion-URL assertion, one passed. Its upstream
change updates bundled cross-spawn to 7.1.0; it does not qualify the browser contract.
[GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)
affects Windows command execution through vulnerable cross-spawn versions. The
retained Playwright bundle includes 7.0.6. Current CI uses Ubuntu and the local
probe used Debian; these checks do not approve Windows execution with untrusted
command arguments. A zero npm audit result does not cover every bundled dependency.
The upgrade and this platform-specific limitation remain open under CO-291.

The local full WebKit run on 1.64.1 recorded 614 passes and five layout failures.
The same five cases failed on the unchanged application baseline. A controlled
rerun kept the tests and application unchanged and excluded only the local host's
custom font preference: all five passed with the distribution's Noto Sans fallback.
This isolates a local font-sensitive result; it does not turn the original full
run into a pass or replace the native Ubuntu and physical Safari acceptance gates.
No font, assertion, viewport, retry or application source was changed.

Native CI run 46925562971, job 143620051320, exposed the runner's additional
us-west-2 Ubuntu mirror. The bounded prerequisite helper now recognizes that exact
host alongside the previously observed Azure and us-east-2 hosts. It prefers the
already configured official HTTPS archive only for one unambiguous exact match.
Regression tests execute the actual Python from every affected workflow, including
all known mirror pairs, duplicates, unknown regions, comments and malformed input.
No new repository, signing key, timeout or permissive host wildcard is introduced.
