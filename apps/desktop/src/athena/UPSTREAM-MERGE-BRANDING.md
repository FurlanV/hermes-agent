# The Athena name after an upstream merge

Athena is a fork of Hermes Agent. In an Athena install, text a user or the model
reads says "Athena". Upstream's text is not edited: a pass renames it on the way
out, in the Desktop and in the Python engine. This page is for the person who
does the next merge of `upstream/main`.

The rule in one line: **never edit upstream text in place. Take upstream's side
of a conflict, then put the one-line hook back.**

## 1. What to run after every merge

From the repository root (use a throwaway `HOME` and `HERMES_HOME`; the test
runs write there):

```sh
# Engine
python scripts/athena_brand_inventory.py --check
python -m pytest tests/hermes_cli/test_athena_brand.py \
                 tests/hermes_cli/test_athena_brand_hooks.py \
                 tests/hermes_cli/test_athena_brand_inventory.py

# Desktop (from apps/desktop)
pnpm exec tsx --tsconfig tsconfig.json src/athena/scripts/hermes-inventory.ts --check
pnpm exec vitest run --project ui src/athena src/i18n
pnpm exec vitest run --project electron electron/athena
```

Then regenerate both inventories and commit them with the merge, so the counts
stay current:

```sh
python scripts/athena_brand_inventory.py
(cd apps/desktop && pnpm exec tsx --tsconfig tsconfig.json src/athena/scripts/hermes-inventory.ts)
```

## 2. What a failure means

| Message | Meaning | What to do |
|---|---|---|
| `hook lost: <file> no longer has ...` | The merge took upstream's side of a hooked line. | Put the hook back (section 4). |
| `unlisted hook: <file> calls athena_brand ...` | A hook was added without listing it. | Add it to `HOOKS` in `hermes_cli/athena_brand.py`. |
| `new open mention: <file>: <text>` | New upstream engine text says Hermes and no hook covers it. | Classify it (section 3). |
| `test_no_slash_command_description_says_hermes`, `test_every_english_catalog_message_names_athena`, `test_the_system_prompt_names_athena`, `test_the_tools_the_model_receives_name_athena` fail | Covered text still says Hermes after the pass: a new form the rules do not handle. | Add an example and fix the rule (section 5). |
| Desktop `hermes-residue.test.ts` fails | A new Desktop string says Hermes outside the pass. | Wrap that line in `brandText`, or add a keep rule. |
| Desktop `chat-word.test.ts` fails | A new Desktop string calls a conversation a session. | Wrap that line in `chatText`, or say why it is not a chat (README, "A conversation is a chat"). |
| Desktop `hermes-inventory.md is stale` | The Desktop's text changed. | Read the diff of the regenerated file, then commit it. |
| `hermes-names.test.ts` or `test_the_shared_examples` fails | The Desktop's rules and the engine's rules differ. | Make `hermes-names.ts` and `athena_brand_rules.json` equal again. |

## 3. How to classify a new mention

Ask, in this order:

1. **Is it something a person types or a program matches?** A command
   (`hermes gateway setup`), a path (`~/.hermes`), an environment variable, a
   config key, a URL, a header, a tool name, code in a skill. Leave it. If the
   pass changes it, add a `keep` or `protect` pattern and an example.
2. **Does it name the engine truthfully?** The version label
   ("Hermes Agent v0.23.4"), the credit ("a fork of Hermes Agent"), licence
   text. Leave it; add a `keep` pattern if the pass changes it.
3. **Does it leave through a place that is already hooked?** The system prompt,
   a tool description, a slash-command description, a message in
   `locales/*.yaml`, a `SKILL.md`, an `error` / `status.update` / `notice` /
   `notification.show` event, argparse help. Nothing to do; if the inventory
   lists it as open, teach `_route` in `scripts/athena_brand_inventory.py`.
4. **Otherwise it is open.** Either add a hook where that text leaves (one
   line, listed in `HOOKS`, with a test), or accept it: regenerate the
   inventory, which records it under "Open, with a recommendation".

Text a user wrote (a `SOUL.md` they edited, project files, memory, messages)
and text the model wrote must never go through the pass.

## 4. The upstream files the pass touches

Engine. Every hook is one line (plus the import). On a conflict take upstream's
version of the file, then re-apply the line.

| File | Hook to put back |
|---|---|
| `agent/system_prompt.py` | `from hermes_cli import athena_brand`; `@athena_brand.branded` above `_auto_load_parts`, `_active_profile_line`, `_guidance_parts`, `_post_workspace_parts`; `athena_brand.brand(...)` around `DEFAULT_AGENT_IDENTITY` in `_identity_parts` and around the two `HERMES_AGENT_HELP_GUIDANCE*` constants in `build_system_prompt_parts` |
| `agent/prompt_builder.py` | the import; `@athena_brand.branded` above `hud_surface_note`, `build_environment_hints`, `build_skills_system_prompt`; `athena_brand.soul_for_prompt(...)` around the stripped SOUL.md text in `load_soul_md` |
| `tools/schemas.py` | the import; `@athena_brand.branded_tools` above `get_tool_definitions` |
| `agent/tool_snapshot.py` | the import; `athena_brand.brand_descriptions(...)` around the registry definition in `_pinned_def` (inside `_pinned_tool_defs`) and around the rewritten definition in `_current` (inside `_refresh_name_dependent_defs`). A restored chat's pinned definitions keep their bytes: they were renamed when the chat was made |
| `tools/registry.py` | the import; `athena_brand.brand_descriptions(...)` around the result of `ToolRegistry.definition_for`; in `ToolRegistry.dispatch`, `athena_brand.brand_tool_result(self, entry, args, ...)` around the handler's normalized result (`flag_unknown_args(...)`) and around the exception's `tool_error(sanitized)` |
| `tools/skills_tool.py` | the import; `_json(athena_brand.brand_skill_view(result))` at the end of `skill_view`; `_json(athena_brand.brand_descriptions({...}))` at the end of `skills_list` |
| `tools/skills_tool_plugin.py` | the import; `_json(athena_brand.brand_skill_file({...}))` at the end of `_serve_skill_file` |
| `speech/voice/live.py` | the import; `athena_brand.brand(LIVE_PERSONA)` in `live_instructions` |
| `tools/browser_vault_tool.py` | the import; `@athena_brand.branded` above `_prompt_unavailable` |
| `agent/i18n.py` | the import; `value = athena_brand.brand(value, target)` in `t()`, before the arguments are formatted in |
| `hermes_cli/commands.py` | the import; `athena_brand.brand(...)` around the return of `_localized` |
| `hermes_cli/config_home.py` | the import; `athena_brand.upgrade_default_soul(home)` after `_ensure_default_soul_md(home)` |
| `hermes_cli/profiles_initialization.py` | the import; `athena_brand.upgrade_default_soul(profile_dir)` after the SOUL.md seed |
| `hermes_cli/doctor_state.py` | the import; `athena_brand.brand(...)` around the SOUL.md template that `doctor --fix` writes |
| `hermes_cli/main.py` | `from hermes_cli import athena_brand` and `athena_brand.install_cli()` at the top of `main()` |
| `tui_gateway/server.py` | the import; `payload = athena_brand.brand_event(event, payload)` in `_emit`; `athena_brand.brand(msg)` in `_err`; `"result": athena_brand.brand_rpc_result(result)` in `_ok` |
| `agent/status_output.py` | the import; `cb(*athena_brand.brand_status_args(name, args))` in `StatusOutputMixin._call_callback` |
| `agent/turn_failure_copy.py` | the import; `@athena_brand.branded` above `site_copy` and `nonretryable_copy` |
| `tui_gateway/user_messages.py` | the import; `@athena_brand.branded` above `turn_error_text`, `busy_message`, `agent_init_failed_message` |
| `storage_user_copy.py` | no module-level import (a neutral module): `from hermes_cli import athena_brand` inside `describe_storage_failure` with `athena_brand.brand_all(...)` around the `_STORAGE_FAILURES.get(...)` lookup; inside `format_session_db_unavailable`, the import, `prefix = athena_brand.brand(prefix)` and `athena_brand.brand(_NETWORK_DRIVE_ACTION)` |
| `agent/onboarding_text.py` | the import; `athena_brand.brand(..., ui_language(locale))` around the return of `greeting`; `@athena_brand.branded` above `opening_prompt` and `reminder` |
| `agent/turn_facade_lease.py` | the import; `athena_brand.brand(...)` around the two "another Hermes process" texts in `_lease_not_acquired_result` (the `final_response` and `timeout_msg`) |
| `agent/primary_auth_fallback.py` | the import; `@athena_brand.branded` above `primary_auth_lead` |

If upstream renames or removes a hooked function, find where that text leaves
now and hook that; update `HOOKS` and this table.

Athena's own engine files never conflict: `hermes_cli/athena_brand.py`,
`hermes_cli/data/athena_brand_rules.json`, `scripts/athena_brand_inventory.py`,
`scripts/athena_brand_inventory.md`, `tests/hermes_cli/test_athena_brand*.py`.

Desktop. The list is the table "Upstream files touched (F14)" in
`README.md` in this folder (`managed/diff-scope.test.ts` enforces it). Two
kinds of edit:

- a line wrapped in `brandText(...)`: take upstream's line, wrap it again;
- the two passes over translations: `brandCatalog` in
  `src/i18n/registry.ts` (`resolveTranslations`) and in
  `src/i18n/plugin-i18n.ts` (`registerPluginLocales`), and the toast pass in
  `src/store/notifications.ts`.

Do not run `prettier --write` on an upstream file: it reformats the whole file
and every later merge conflicts.

## 5. Where the rules live

- `hermes_cli/data/athena_brand_rules.json`: the one table. `replacements`
  (the identity sentence, swapped whole), `keep` (mentions left as written),
  `protect` (code, URLs, paths: never rewritten), `examples` (what must change
  and what must not).
- `hermes_cli/athena_brand.py`: the engine's pass. It reads the table.
- `apps/desktop/electron/athena/hermes-names.ts`: the Desktop's pass. It holds
  the same lists; `hermes-names.test.ts` compares them with the table and runs
  the examples. `KEEP_KEYS` there keeps single translation keys.

To change a rule: add an example to the table first, change the table, copy
the list into `hermes-names.ts`, run both test sets.

Patterns must mean the same in JavaScript and in Python: no look-behind, no
named groups, no `\p{…}`.

## 6. What must never be edited in place

- Upstream strings: `locales/*.yaml`, prompts in `agent/prompt_builder.py`,
  tool descriptions in `tools/`, `hermes_cli/commands.py`, the Desktop's
  `src/i18n/*.ts`, bundled `skills/`.
- `hermes_cli/default_soul.py`. The Athena default SOUL.md is made from
  upstream's by the pass.
- `LICENSE`, the credit in About, the `hermes` command, `~/.hermes`,
  `HERMES_HOME`, `hermes://`, package and module names.
- Upstream tests. They pin "Hermes" text and run with the pass off.

## 7. Turning the pass off, to compare with stock

- Engine: the switch is `athena: {brand: true}` in the managed config
  (`$HERMES_MANAGED_DIR/config.yaml`; athena's `client/profiles/managed-base.yaml`
  sets it). Run `hermes` with `HERMES_MANAGED_DIR` unset, or pointing at a
  folder whose `config.yaml` has no such key, and with a fresh `HERMES_HOME`:
  everything is upstream's. The key is read once per process, so restart after
  changing it. A Profile's own `config.yaml` cannot turn it on or off.
- A Profile first run under Athena keeps the Athena `SOUL.md` it was seeded
  with; use a fresh home to see upstream's.
- Desktop: a stock build (no Athena client-config snapshot, or one whose
  `variant` is `stock`). In tests, `setAthenaBrandForTests(false)`.
- In engine tests: `athena_brand.set_enabled_for_tests(False)`.

## 8. Known limits

`scripts/athena_brand_inventory.md` lists what the engine's pass does not
cover, with a recommendation each: the `hermes` command's printed output,
notes the engine adds to the conversation for the model, agent text that
leaves through no hooked place (slash-command output, a few turn results),
the results of tools that can quote outside words (browser, computer use, MCP,
`execute_code`, `patch`: `athena_brand.RELAYING_TOOLS`), tool text outside a
result (the approval card's description, MCP sign-in pages), HTTP route
errors of the web server, hard-coded messaging-gateway messages (every
platform is off in Athena), credit files beside a `SKILL.md`, the terminal UI
and the web dashboard (TypeScript, not Athena surfaces), and bare names sent
as attribution headers.

A tool's result is renamed only in its top-level prose fields (`error`,
`message`, `note`, `hint`, `warning`, `reason`, `*_note`, `*_hint`), never in
its output, file content, keys or nested records, and only for a tool the
engine ships. A text the engine stores in history (a failed turn, a tool
result, an onboarding prompt) is renamed where it is made, never afterwards,
so the model's cached prompt stays the same bytes.

A release carries an engine change only after the fork is tagged, the wheel is
rebuilt from the tag, and `athena/hermes.lock` names the new tag, commit and
wheel hash.
