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

Keep the 1.65.1 upgrade unqualified under CO-291 until the same unchanged ordinary
and protected WebKit contracts pass with an understood correction. Do not waive
COOP isolation, exact callback, native cookie custody, at-most-once operation,
cleanup or role/customer/reset assertions to admit it. No Dependabot ignore rule
is introduced; future updates still require the complete gates.

The remaining two development-only updates use the existing locked install and
quality/security policies. Full candidate CI, independent review and Main checks
are still required. This note does not claim complete browser or release acceptance.
