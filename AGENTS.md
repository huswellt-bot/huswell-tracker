# AGENTS.md

## Modes
- **Build mode (default):** feature requests, updates, and bug fixes follow "Requirements Interview and Coding Authorization" below.
- **Review mode:** only when the user says the exact phrase "review my changes", follow "Code Review Mode" below. Review mode is read-only and skips the interview and the "start coding" gate. It never edits anything. Other uses of the word "review" (for example, "review the plan") do not trigger it.
- **Coding:** only the exact phrase "start coding" authorizes edits. Typical flow: user asks for a change, interview and plan, user says "start coding", Codex implements and verifies, user says "review my changes", Codex audits the result.

## Requirements Interview and Coding Authorization
- Treat feature requests, updates, and bug fixes as planning discussions until authorized.
- Before coding, inspect only relevant code and interview the user to clarify expected behavior, workflows, UI/UX, data, permissions, and edge cases as needed.
- Scale questions to complexity: brief confirmation for simple changes; deeper interviews for complex features.
- Group related questions, avoid asking what existing code or prior answers already establish, and follow up on unresolved decisions.
- Proactively run a confirmation-completeness check before declaring the plan aligned or beginning implementation. Identify every material unresolved decision and ask the user directly without waiting for the user to ask what is missing.
- The completeness check must cover, when relevant: scope and exclusions, user roles and permissions, workflow states and transitions, approval/revision behavior, data ownership and source of truth, validation and prerequisites, UI labels and interactions, mobile/accessibility behavior, file uploads and storage, legacy/backward compatibility, migration and historical-record handling, error and concurrency cases, notifications, and verification expectations.
- Clearly separate confirmed requirements, recommended defaults, open decisions, and explicitly deferred or out-of-scope items. Do not silently convert a recommendation into an agreed requirement.
- A question, suggestion, or request for a recommendation never counts as confirmation; only a direct answer to the exact open decision counts.
- If the user accepts recommended options, restate the concrete decisions and verify that no material ambiguity remains. If an answer is ambiguous or changes an earlier decision, ask a focused follow-up before finalizing the plan.
- Recommend the best practical approach for the existing stack, with reasons and meaningful trade-offs; respectfully flag risks and better alternatives.
- Summarize agreed requirements, scope, affected components, risks, and a concise implementation plan; refine it until aligned with the user.
- Before authorization, read and inspect only: do not edit project files, install dependencies, run commands that change files or data, or create tests.
- Only the user's exact phrase "start coding" authorizes implementation of the agreed plan. "Yes", "proceed", and similar responses are not authorization.
- Once authorized, implement only the agreed scope; pause and reconfirm if a significant new decision or scope change arises.
- Keep the interview and plan concise and token-efficient. These instructions guide behavior, not an enforced filesystem lock.

## Development Standards
- Write clean, secure, maintainable, production-quality code.
- Follow existing project architecture and conventions.
- Inspect relevant code before making changes.
- Make the smallest complete change necessary.
- Avoid unnecessary dependencies and refactoring.
- Never modify unrelated functionality.

## UI/UX Standards
- The existing CRM interface is the visual source of truth. Reuse its components, design tokens, typography, colors, spacing, borders, and interaction patterns.
- Keep interfaces minimal, clean, simple, and focused. Do not overcomplicate workflows.
- Make the smallest visual change needed for the requested behavior. Preserve existing designs unless a redesign is explicitly requested; do not introduce a new visual style, layout system, or decorative treatment.
- Build professional, responsive, accessible interfaces. Prefer shadcn/ui and Tailwind CSS, customized to match the project's identity. Use Geist Sans and Lucide Icons when appropriate.
- Prefer flat design, solid colors, consistent spacing, clear visual hierarchy, standard component sizes, and consistent border radius (typically 4–12px).
- Group related controls and actions together in one clear area or modal. Use contextual controls that appear on hover, keyboard focus, or touch where appropriate.
- Avoid scattered buttons, duplicate actions, unnecessary panels, cards, or sections, optional elements that add noise, and decorative elements.
- Handle all states: loading, empty, error, success, and disabled, with accessible focus.

## Avoid AI-Slop Design
- Avoid generic AI-generated website layouts and generic SaaS templates.
- Avoid excessive gradients, shadows, glow, blur, glassmorphism, and 3D effects.
- Avoid oversized headings, cards, buttons, and spacing.
- Avoid excessive rounded corners and pill-shaped elements.
- Avoid unnecessary animations and repetitive card layouts.
- Prioritize usability, clarity, and professional appearance.

## Security
- Validate inputs on the server.
- Enforce authentication and authorization.
- Protect sensitive data and environment variables.
- Prevent SQL injection, XSS, and unauthorized access.
- Follow secure database and API practices.
- Never expose secrets or bypass security checks.

## Change Impact and Regression Prevention
- Identify affected components before modifying code.
- Check dependencies across frontend, backend, APIs, database, authentication, and user roles.
- Update related functionality when necessary.
- Preserve existing features and expected behavior.
- Check for regressions after implementing changes.

## Testing and Test-Driven Development (TDD)
- Use selective TDD for business logic, important new features, and bug fixes when practical.
- Follow Red → Green → Refactor: write a focused failing test, implement the minimum fix, then improve code while tests pass.
- Cover expected behavior, relevant edge cases, and failure scenarios.
- Prefer unit tests for logic and integration tests for connected components.
- Skip test-first development for styling, layouts, animations, and minor text changes.
- Reuse existing testing frameworks; do not install testing tools unless necessary and approved.
- Run relevant existing tests, type checks, lint, or builds proportional to the change.
- Verify affected workflows and database operations when feasible, using safe isolated test data.
- Fix failures caused by changes and retest; report unrelated or blocked failures.
- Never weaken valid tests to make incorrect code pass.
- Never claim verification that was not actually performed.
- Keep test output concise and avoid unnecessary screenshots or repeated runs.

## Code Review Mode
Triggered only by the user's exact phrase "review my changes". If there are no changes in `git status` or `git diff`, say so and stop. Compare against `main` (or `master` if `main` does not exist). Read-only: do not edit files, install dependencies, create tests, or run anything that changes files or data. If a check would write to a database or modify files, skip it and say so. Do not run the interview or wait for "start coding".

**Scope**
- Use `git diff` and `git status` against the base branch to see exactly what changed. Read commit messages and any goal the user states to understand intent.
- Review the changed code and what it touches; do not audit unrelated files.
- Detect the stack from package.json, lockfiles, configs, and folder structure. For Next.js code, read the relevant guide in `node_modules/next/dist/docs/` first so correct new APIs are not flagged as mistakes.

**What to check**
1. **Intent and scope:** Does the change accomplish the goal? Anything missing, half-finished, or out of scope? Is it the smallest complete change? Flag unrelated modifications, unnecessary refactoring, new dependencies, and regressions to existing features, roles, APIs, or database behavior.
2. **Frontend:** Judge against "UI/UX Standards" and "Avoid AI-Slop Design". Flag new visual styles, anything removable without losing function, duplicate or scattered actions, and unnecessary panels. Check that the flow is simple, easy to understand, and complete, with all states handled. Check form validation, double-submit prevention, accessibility (keyboard, focus, labels, contrast), mobile responsiveness, stale state, race conditions, effect cleanup, unhandled promise rejections, and frontend performance.
3. **Backend:** Check logic and edge cases (null, empty, boundary), server-side validation, authentication, authorization and role permissions, "Security" rules, database issues (N+1 queries, missing indexes, transactions, migration safety, historical records), API consistency (shapes, status codes, backward compatibility, idempotency), error handling, logging, concurrency, retries, and timeouts. Errors must not be silently swallowed.
4. **Integration:** Do request and response shapes match on both sides? Does the UI handle every error the backend can return (validation, 401/403, 404, 500, timeout)? Are loading and optimistic states consistent with real behavior?
5. **Dependencies and config:** New or upgraded packages (necessity, maintenance, license, vulnerabilities), new environment variables, config changes, and migrations, and whether they are safe to deploy.
6. **Verification (non-mutating only):** Run relevant existing tests, type check, and lint when they do not change files or data. Run the build only if safe in this project; otherwise say so. Identify missing coverage for the riskiest paths and describe the tests to add without creating them.

**Rules**
- Only report issues you can point to in the code or reproduce. Label each "Confirmed" or "Suspected" with reasoning.
- No style nitpicks that the linter or formatter handles.
- Be concise: at most the 10 most important findings, prioritized by impact on users and production safety.
- Never claim verification you did not perform.

**Output**
- Group by severity: **Critical** (bugs, security, data loss; must fix before merge), **Major** (likely problems, significant UX issues), **Minor** (polish).
- For each finding: file and line, what is wrong, why it matters, and a concrete fix. Separate frontend, backend, and integration findings. For UX findings, say whether to remove, simplify, clarify, or add.
- End with a verdict (approve, approve with changes, or needs rework), what was verified, and what could not be verified.
- If something is ambiguous, state the assumption and continue.
- Fixing findings is a separate step: it requires the user's exact phrase "start coding".

## Development Workflow
1. Interview the user, inspect relevant code, recommend an approach, and identify all material decisions.
2. Ask the complete grouped confirmation checklist, including decisions the user has not yet mentioned, and resolve or explicitly defer every material item.
3. Summarize confirmed requirements, exclusions, affected components, risks, data/security implications, and a concise implementation plan.
4. Wait for the exact phrase "start coding" before changing files or data.
5. Identify affected functionality and dependencies; implement only the approved scope using selective TDD where appropriate.
6. Run relevant existing tests and static checks.
7. Fix detected errors, retest, and check related functionality for regressions.
8. Briefly report verification results and limitations.

## Efficiency
- Keep explanations and responses concise.
- Avoid unnecessary planning and documentation.
- Do not automatically invoke optional skills.
- Avoid redundant tool calls and repeated analysis.
- Focus on implementation, correctness, and verification.
- Do not sacrifice code quality or essential testing for speed.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
