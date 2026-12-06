# Clio Skill Engine

Clio uses progressive disclosure in the shared `core/ai` layer. Only metadata is sent at first. Skill instructions are trusted files bundled under `core/ai/skills/<id>/SKILL.md`; the application loads an exact allowlisted ID, not an arbitrary path or workspace file.

- Editor agent: request `read_skill` with `data: {"name":"test-authoring"}` (encoded as a JSON string), then continue with the existing action loop. Discovery is separate from mutations and bounded to three rounds.
- Student tutor: request `[[CLIO_SKILLS:learning-guide]]` in the existing text/JSON reply; discovery is internal, not published. Up to two extra discovery rounds. Explicit @ tools pre-load their matching skills without an extra API round. Normal structured proposals, local validation and independent review remain intact.
- Editor quick authoring: the selected task loads exactly its own instructions (no extra discovery request).
- Every request creates an isolated session. Loaded skills are retained for that request, deduplicated, role-filtered and bounded. The provider-neutral protocol works with existing structured output adapters, including CLI and local model adapters; it does not require native function calling. Existing actions remain validated by the current schemas and application policy, not by Skill instructions.
- The initial prompt still contains identity, authorization, student answer protection, scope, and minimal output protocol. Legacy models may answer directly using that minimal protocol. No arbitrary skill installation or model-selected code execution is supported.
- Skill files are included by the existing electron-builder core/**/* rule.
- Add a new bundled Skill by registering metadata in skill-engine.cjs, creating the corresponding SKILL.md, and adding role/loader and integration tests.

Run `node --test tests/ai-skills.test.cjs tests/ai-agent.test.cjs tests/ai-assist.test.cjs` and the full npm test suite. Compare request token counts and response latency on real models; fewer initial prompt tokens do not guarantee lower total API cost.

## Tool runtime and routing

The tool registry dynamically narrows the teacher operation enum and the student structured reply fields. Basic teacher reads are always available; mutations require their corresponding Skill and test/IDE fields add their own dependencies. The existing scope, approval and workspace validation are authoritative. Student explicit @ requests expose only the selected tools and the existing independent review remains mandatory. Compatibility providers that ignore schemas can return an undeclared proposal; the host loads its allowed Skill and requires a fresh model response before validation/approval/review.

Routing: autonomous for most hosted models, assisted lexical matching for selected smaller model families, automatic keyword routing for Ollama. Invalid, duplicate-only or exhausted discovery switches to a bounded relevant-skill fallback. If a model continues discovery after it is disabled, teacher processing stops safely; student processing uses the existing rewrite budget. Skill loading emits UI notes; request estimates include system, messages and schema, shown separately from the history budget (not provider billing tokens). This is not a live-model benchmark.

## Strict regeneration
Inactive tool proposals are discarded and regenerated with the actual Skill content before approval, execution or independent review. Discovery and regeneration have separate bounded budgets. Follow-up routing uses recent user intent and teacher active problem state. Fallback loads relevant unloaded skills rather than the entire catalog. Input-token estimates now accumulate generation and review calls separately. Real model benchmarks remain unverified.

Bundled Skill front matter declares version, roles, dependencies and tool bindings. The parser accepts a restricted YAML subset (inline arrays), validates role identity against the catalog, rejects invalid dependencies/cycles, resolves each root atomically and caches contents. Tool handlers and policy gates remain explicit code. Skill read events are retained in chat history, and cumulative input estimates include answer and review calls. No live-model benchmark or model-specific context capacity validation is claimed.

## Teacher feature coverage

The existing problem-authoring, test-authoring and external-ide skills cover project files/folders, per-file student permissions, registered library links, NuGet configuration, assessment modes, identity confirmation, official-only tests and stored database definitions. Assessment fields are visible only in the selected settings section and require test-authoring before mutation. Registered libraries expose metadata only, never embedded binary data. The teacher UI says `참고한 스킬` (loaded instructions), not `참고한 AI 기능` (executed tools).

Gradebook/identity verification actions, submission import/export, publishing, program execution, new library installation and live database operations are not implemented by the teacher chat agent. Do not advertise these as executable tools without a separately authorized handler and tests.

## Student editor learning skills (first expansion)

The @ picker exposes AI diagnosis, code relationships, conceptual execution flow, inline questions, and bookmarks in addition to the original three tools. New skills use a scoped annotations schema, validated existing source ranges, and the same independent answer review. Relationship and flow proposals require at least two distinct valid ranges and are displayed in numbered order through the existing shared Clio cursor animation; no actual debugger or semantic graph is implied. Each annotation is read-only and reuses existing saved-hint and replay behavior. Dedicated graph edges, actual runtime variable tracing, folding and further study widgets remain follow-up work.

### Student skills, second expansion

Added @집중 (non-destructive dimming of unrelated lines; explicit exit), @힌트 (2–4 reviewed source-linked hints, revealed one at a time), and @체크리스트 (2–6 reviewed self-check items with independent student checkboxes). Cards are transient to the current chat view; only displayed editor hints use existing local restoration. Review includes all undisplayed hints before publication. Clicking an item uses the existing animated cursor batch. Same-file relation/flow groups use host-generated group IDs and ordered SVG edges between consecutive visible anchors; edges update on scroll, layout, model change, and disposal. Cross-file/offscreen edges are not drawn. Focus does not modify folding state or source code. Runtime tracing remains unimplemented.

### Third student expansion
@변수 uses a bounded, deterministic integer snippet simulator, not actual execution; values are computed by the host and included in the independent review. No eval, shell, arbitrary expressions, function calls, loops, input or runtime values. Unsupported snippets do not invent results. @구조 produces a clickable AI structure overview (not a compiler-generated relationship graph). @개념 creates plain-text untrusted Monaco hover descriptions. @오류추적 uses only explicitly attached, bounded student-screen diagnostics; diagnostic text is untrusted and the source locations must be present in the visible snapshot. Visual cards visit source locations through the animated cursor. Runtime debugger and true code folding/compare remain follow-up work.

### Fourth student expansion
@비교 compares one small changed hunk against the preceding successful request in the same in-memory tutor chat, not a fabricated previous version. Both code ranges are validated and included in independent review; pure deletion, large hunks, missing baseline, and unchanged code are not visualized. The baseline resets when opening another chat or starting a new one. @이해도, @복습, @연습 create source-linked self-study cards without grades or answer keys, reviewed like other actions. Cards are persisted in the existing student/problem-scoped seven-day tutor transcript, not automatically sent back to the model or replayed on restore. Hint reveal and checkbox flags use bounded seven-day local progress entries keyed by card UUID; they are not official grades. Actual debugging, longitudinal mistake statistics, and real code folding remain follow-up work.

Comparison is disabled when the student excludes a code selection, and only complete visible file snapshots may be compared; truncated files are not treated as edits.
