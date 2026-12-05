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
