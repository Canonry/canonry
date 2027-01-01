# Ask Aero beside the report

**Put Ask Aero in the project top bar.** Keep the full report width until the operator opens chat. A side panel lets them compare Aero’s explanation with the actual chart, change filters and follow evidence without losing their place.

## What the screens show

I inspected 21 web and six iOS screen previews returned by Mobbin.

- **Closest match.** [Searchable](https://mobbin.com/screens/fe920289-4e95-4bfb-aef7-54134b16b4af?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) keeps an AI visibility report and chart readable beside chat. A highlighted passage reappears above the operator’s prompt. Show the exact scope Aero received on each turn. The centered window in [Seline](https://mobbin.com/screens/33f047c0-7e1c-4f29-a65b-a25189a5e5ff?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) covers much of the chart.
- **Progress and follow-up.** [Linktree on web](https://mobbin.com/screens/e7d73ed0-bdd0-447e-ad29-7cd8b9a4f518?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) shows retrieval steps and a dated summary alongside Insights. [Linktree on iOS](https://mobbin.com/screens/edd2228e-e0cc-475c-b8c7-69c812572ed5?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) uses a near-full-height sheet with a title, Close, collapsed Analysis, a jump-to-latest control and bottom composer. [Shopify on iOS](https://mobbin.com/screens/35165828-f5df-478b-8b2e-73cf8025107b?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) folds completed steps above the store snapshot.
- **Action review.** [Wix](https://mobbin.com/screens/35f261f5-eab7-4824-8575-661043bd2341?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) shows the proposed post and timing in a separate review dialog with Cancel and Confirm. Use that review structure for a project-wide check, with Canonry’s existing controls.

## Interaction contract

1. **Desktop.** Open a right panel beside the report when at least 720px, without its gutters, remain for it. The panel is 400px wide and grows to 480px once the report has the column of a 1400px window. Keep the report interactive. Show project, New conversation, History, Expand and Close. Keep model controls available to eligible operators. Fold completed tool calls into one disclosure and pin the composer.
2. **Narrow screens.** Open the panel over the report, at most 480px wide and as wide as a phone, with the composer above the keyboard. Close or Escape restores the report, filters, scroll and trigger focus. Retain the same conversation through resize. Close hides it. Stop interrupts the turn and keeps partial text. Retry keeps the original report context and any new draft. Remove Retry when a different conversation becomes active.
3. **Scope.** Above the composer show, for example, **Meridian Hotels · SoHo · US travellers · Non-brand**. Reveal applied engine, model, provider location and dates on demand. Freeze the selection when sent. Filters affect the next turn. Switching project resets the draft. Activity and Search Console get **Project-wide** context.
4. **Evidence.** Offer an editable starter like “Which queries lost citations but kept a mention?” Send only on request. Give the measurement date, class, counts and comparison limits. Keep report links returned by Aero available for checking the answer. A selected answer’s full prose and sources are outside the current view contract.

## Implementation and limits

1. Reuse one project-keyed `AeroBarHost` and `AeroBar`. Move setup and retry states into the panel. Keep the trigger in the top bar and the composer inside the panel. Preserve streaming, history, slash commands, Copy as CLI, isolated viewers, managed read-only mode, scripted demo and embed exclusion.
2. Use `AeroViewProvider` and `aero-view.ts` for effective scope. The existing `aero_inspect_view` tool supplies a base-path-aware report link. `visibilityReportFirstPageQuery` omits the selected answer. `agentVisibilityEvidence` omits its text and sources. Attaching an exact answer or guaranteeing a persistent source button requires a validated observation reference in the shared contract, stream and history.
3. Use read-only analyst turns and route writes through existing review forms. The dashboard always submits read-only turns, including when an older browser preference says `all`. For eligible operators, `/run-sweep` points to AI Visibility for review. Sending that command does not launch a check. Inline approval needs a single-use server proposal tied to the actor, project, action, inputs and revision. Stop cannot undo dispatched work.


## Scope and verification

The composer shows the project and the effective selection. Open the scope detail to review recorded identifiers. Simple tracked queries show **All queries** because the editor lists the entire basket. Advanced tracking keeps the selected scope and class. The market intersection from a visibility report does not apply to query administration. Agent Readiness carries its scan and selected node. SEO can supply a saved refresh, region and market, or a trend for an exact profile. Local search text and unsent changes are outside those contracts.

Verify with an isolated operator fixture and the read-only scripted demo. Stage a starter, edit it and confirm no turn began. Send once, resize the window, close and reopen the panel, then change projects. Check that a stale conversation cannot receive the prompt. Confirm that the demo offers only scripted responses and that managed operators cannot run a sweep from chat. Check an embedded view separately.
