# Clio Skill Engine

> **Clio Lens** (클리오 렌즈) is the product name for the student-facing interactive code visualization system built on these skills: the ten student @ skills (주석, 하이라이트, 하이라이트+메모, 연결, 집중, 힌트, 체크리스트, 변수, 오류추적, 비교). Brand structure: ClassTime (platform) → Clio AI (learning and teaching assistant) → Clio Lens (interactive code visualization). Use "Clio Lens" in student UI and website copy that refers to these skills as a group.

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

## Consolidated student skill catalog

The picker offers ten skills: @주석, @하이라이트, @하이라이트+메모, @연결, @집중, @힌트, @체크리스트, @변수, @오류추적, @비교. Nine redundant experimental skills were removed from the catalog, tool bindings, picker, schemas, bundled SKILL files and renderer. AI diagnosis, inline questions, bookmarks and concept explanations use the existing note skill (including hover). Flow and conceptual structure use @연결. Understanding checks, review plans and practice exercises use ordinary tutor dialogue and, where interactive progress is useful, @체크리스트. No separate implementation is required. Existing independent answer protection remains mandatory.

@연결 connects distinct visible source anchors in order, with same-file SVG edges. It is conceptual, not a real debugger or verified semantic graph. @집중 dims unrelated lines by default and optionally hides surrounding lines temporarily. @힌트 reveals 2–4 reviewed hints sequentially; @체크리스트 offers 2–6 self-check items. @변수 calculates bounded straight-line integer snippets, not actual runtime values. @오류추적 explicitly attaches bounded current student-screen diagnostics, not teacher tests. @비교 compares bounded actual changed hunks, including deletions with a valid neighboring anchor, with a previous complete visible snapshot of the same chat; excluded/truncated snapshots, large hunks and absent baselines are unsupported. Cards restore from the existing student/problem-scoped seven-day transcript; hint reveal and check flags persist locally, without automatic action replay. All source-linked interactions use the existing Clio cursor animation. True debugging and longitudinal analytics are not implemented; avoid adding new standalone skills for behaviors that existing skills already cover.

### Display management
The existing ten skills are unchanged. The student composer includes a current-problem display manager with individual navigation, hide/show, deletion, group deletion and confirmed clear-all. Hidden state is saved with the existing student/problem-scoped editor hints; clearing removes editor view state only, not source comments or reviewed chat cards. A card can explicitly create its display again. Navigation uses the existing cursor work batch when a new display is mounted. Skill picker rows include icons; search still uses the @ token, category and description.

### Focus and relation refinements
@집중 retains dimming by default. The display manager offers optional compact view, hiding unrelated lines with two context lines on each side through a distinct Monaco hidden-area source. A toolbar expand button removes only Clio's temporary hiding. Switching files, editing code, removing focus or visiting an out-of-range anchor releases compact focus; it is not persisted. @연결 presents ordered cross-file navigation cards, and visible same-file edges use a contrast halo and endpoint dots. Cross-file edges are not drawn across editors. Clicking a relation node uses a serialized existing cursor batch; already-mounted anchors reveal their position and animate the cursor to the anchor without duplicating the selection. The batch cancellation path resolves pending visits.

### Comparison and variable card refinements
Comparison computes deterministic line-LCS hunks in a complete visible file (up to 300 lines, six hunks, five lines per side, 800 chars per side). Any invalid range refuses the whole comparison. Pure deletion uses a validated adjacent current line as its cursor anchor and an explicitly empty after value; no synthetic source. Fully empty files and blank-only/unverifiable hunks remain unsupported. Cards show change type and original/current line numbers. Trace cards display the original statement and changed values, still a bounded simulation, not actual debugger data. No runtime sandbox or toolchain permissions changed.

### Integration hardening
Cancelling a pending question no longer invalidates earlier chat-card callbacks. Chat switches wait for approved editor work to settle. Cursor batches settle cancelled visits and in-flight selections/comments; interrupted actions must not report success. Explicit multi-tool requests may load all ten tools subject to the existing 12,000-token skill budget and fail safely if a requested skill cannot load. No new tools or runtime execution privileges are introduced.

### Final review limits
Annotation proposals are bounded to 16 total per response and retain each skill's own count limits; oversized proposals are regenerated rather than silently truncated. Skill history preserves up to 11 loaded skill identifiers (ten student tools and the common guide). The separate generation/review and token budgets remain in force. This does not add skills or allow arbitrary execution.

### Animated skill picker previews
Hovering a student @ skill (or navigating with arrow keys) opens an immediate, side-positioned example popup. Each of the ten tools has a synthetic demonstration using Clio cursor/icon styles, selection colors, note styles and actual study/visual/relation card renderers. It performs no AI request or real source edits and persists no demo progress (no group ID). Animation stops on row leave, menu close, search refresh, scroll, resize or context change; reduced-motion preference shows a static completed example. Preview is illustrative, not a recording of a live Monaco editor.

Preview motion uses sequential measured-target stages, carrying the last rendered point into the next stage. Dropped frames cannot skip stages. Card height is reserved before revealing hints; popup placement remains stable during playback. No hover delay. Code selections, note drawing, click targets and typing caret use their local scene coordinates rather than hard-coded path endpoints. Each skill has its own duration and pauses.

### Korean typing composition
Actual Clio note/comment animations and picker previews share a display-only two-set Hangul composition sequence, with initial/medial/final strokes, compound vowels/finals and provisional 받침 migration. Korean strokes use a bounded per-key duration. Non-Hangul text retains the previous character timing; reduced-motion skips the animation. The final note/comment is the exact original string; temporary frames never enter the student's source or the OS input method.

### Shared note drawing and connectors
Live notes and picker previews use shared CSS-pixel rectangle/perimeter and connector geometry, matching stage durations. Clio draws the whole note outline, moves to the nearest highlight boundary, draws the connector to the note edge, then types using the existing Hangul sequence. Automatic and dragged notes keep their connector attached when scrolling/resizing; overlapping rectangles suppress zero-length lines. Relation edges use the right boundary of the visible selection and the same outward cubic path in both renderers. Offscreen notes and canceled work clean up their overlays.

### Animated relationship curves
Code-to-code relation edges remain hidden until the destination highlight lands. Clio then travels to the first highlight endpoint and traces the shared cubic curve. Each frame uses a de Casteljau partial path and its exact tip, with the destination dot appearing only at completion. Restored/reduced-motion relations are static; offscreen or cross-file pairs do not draw through invisible code. Live and preview note connectors use a 2px stroke at 85% opacity (15% transparency), purple normally and matching blue for relationship notes.

### Separate student and AI preview cursors
The hover preview's neutral white student pointer clicks actual demo card controls (hint reveal, checklist checks and code-view buttons, trace next and code-view, compare code-view). Clio's purple pointer stays on its own motion track, then moves to the relevant code; checkbox toggling itself does not trigger AI navigation. Both pointers are simulated inside the inert popup; no real mouse events or student workspace edits are sent. Reduced motion renders the final state without pointers.

### Inspection fixes (2026-12-07)
- Compressed student tutor history labels earlier turns as `학생`/`Clio`, not `교사`/`AI`, so an old student message is never shown to the model as a teacher instruction. The teacher agent's labels are unchanged.
- When every requested tool depends on host data that does not exist (`@오류추적` without in-range diagnostics, `@비교` without a bounded change in a complete visible file, or a masked selection), the tutor returns the fixed host notice without generation or review calls. If any other tool is also requested, the normal generation and independent review path still runs.
- An unreadable review response (malformed JSON, missing fields or refusal) is re-requested once for the same candidate. If it is still unreadable, the tutor fails closed as before and publishes nothing.
