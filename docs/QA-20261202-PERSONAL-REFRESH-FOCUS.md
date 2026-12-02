# Personal request refresh focus

Tracking: CO-310; product acceptance remains coordinated in CO-320.

## Scope

Keyboard activation of Refresh replaces the personal-request projection after
its asynchronous reads complete. The detached control previously left focus on
the document body. The current change carries the explicit originating control
into the existing refresh operation and checks that it still owns focus just
before committing the replacement. Only that current successful projection
focuses the equivalent new control, including the empty-list path.

The existing generation, active-surface, session-lock and authority checks run
before this handoff. Navigation or another chosen control prevents focus theft.
Failed harmless reads retain the old projection/control; authority failures keep
their existing error focus. Mutation/card and submission-notice focus contracts
remain in place. No API, role, persistence, storage, copy, styling, dependency or
animation change is included. The browser remains a presentation boundary.

## Verification scope

Eleven additional native-browser cases cover DE/EN empty, list and calendar
projections, a delayed read with another focused control, navigation, a harmless
503 and authority failures 401/403. The existing out-of-order refresh case also
checks current-control focus and refusal to steal focus after a late old result.
The six positive cases use Tenant Admin capabilities and existing personal
request APIs, with 390/1366 widths. Mutations remain mocked and asserted absent.

The candidate must execute the normal repository check, dependency audit,
complete Chromium/WebKit CI and permanent three-customer/two-reset gates before
acceptance. Test definitions and source inspection do not establish browser or
deployment acceptance. Physical Safari and complete CO-310 role/BOLA/product
acceptance remain separate. This work does not change the qualified CO-84
R1378/F9479 deployment selection.

## Design coverage

Reviewed source: automatic-engineering-design-skills
`3f7f7bcd7dc5949b9867119a353d480eb87f9f71`; its complete 20-entry catalog was
assessed against the application's current requirements.

| Skills | Status | Applied decision or concrete exclusion |
| --- | --- | --- |
| pavurel-app-design | Applied | Existing Employee ownership, native controls, API and lifecycle contracts retained. |
| impeccable | Applied | Operate mode; loading, empty, retained-error, successful and restricted-access focus states reviewed. Reference-only guidance; no external engine. |
| design-taste-frontend | Applied | Existing typography, grouping, copy, spacing and visible focus retained. Operational-app overrides exclude marketing assets, palettes and page compositions. No helper-generated visual claim. |
| emil-design-eng, apple-design | Applied | Immediate keyboard response, predictable continuity and user agency; no decorative transition or input delay. |
| break-ui | Applied | Empty/single data, delayed and out-of-order reads, authority loss, DE/EN and narrow/wide test inputs use existing synthetic boundaries. |
| mobile-native | Applied | Existing zoom, touch and responsive controls retained; browser profiles remain distinct from physical-device evidence. |
| 21st-design-research | Applied | Focused metadata search on 2 December 2026 for accessible asynchronous refresh returned candidates 47681, 43717 and 19947. Existing native control remains the fit; no code/assets retrieved or installed, no licensing assumption. |
| pick-ui-library | Applied | Native DOM focus and the existing refresh lifecycle need no library or additional runtime. |
| review-animations, find-animation-opportunities | Applied | Review prioritizes semantic focus and interruption. Rejected additional list/refresh motion: frequent operational action, no orientation benefit, avoid delay. |
| pavurel-web-design | Not applicable | Authenticated Customer interaction, not a marketing surface. |
| prototype | Not applicable | No unresolved design alternatives; deterministic focus-repair contract. |
| animate, animation-performance, animation-vocabulary, improve-animations | Not applicable | No motion implementation, motion-property selection, measured animation problem or broader motion audit. |
| ask-sonner | Not applicable | No Sonner integration; existing native notification contract retained. |
| animate-expo, write-swift | Not applicable | Native web modules; no Expo/React Native or Swift code. |

Guidance coverage does not replace the outstanding native-browser, review,
merge/Main or deployment gates.
