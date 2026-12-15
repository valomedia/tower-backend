# AGENTS.md – tower-backend

## Repository Layout

- `src/` - npm package with lambda handlers for the SAM Backend.
- `tests/integration/` - HTTP tests against the full local development stack.
- `scripts/` - orchestration scripts for build, test, clean, and deploy.
- `config/` - paths and env file loading for the scripts 

## Root Commands

- `npm ci` - install dependencies.
- `npm start` - run the local development server.
- `npm run lint` - run lint.

## Testing

- `npm test` - run the normal test suite.
- `npm run test:integration` - run HTTP test against the local server.

## API Documentation

- `docs/api/` is generated; edit source doc-comments, not these Markdown files.
- Root `npm ci` installs `.githooks/pre-commit`.
  Run `npm --prefix src ci --include=dev` to install the documentation tooling.
- `npm run docs` regenerates the reference;
  `npm run docs:check` checks freshness without changing files and also runs during lint.
- `npm run test:docs` exercises validation and real Git hooks in disposable fixtures;
  it also runs during `npm test` and needs no Docker, SAM, or cloud credentials.
- The hook documents the Git index, not the working tree, and force-stages only generated `docs/api` changes.
  Staged `src` must be a real directory and `src/node_modules` must be absent from the index.
  All staged symlinks are rejected before linking tooling, including internal links and chains.
  Stage source and documentation configuration changes together.
  Path-limited/`--only` commits are rejected; use `git add <paths>` then `git commit` instead.
  `git commit -a` remains supported.
  Clear `assume-unchanged` and `skip-worktree` flags on generated pages before committing.
- All rendered project-owned declarations need doc-comments,
  including modules, parameters, nested members, and rendered constructors.
  Use an explicit documented constructor, inherit its documentation, or hide it with `@hideconstructor`.
  Document each exported handler binding, not just the implementation inside its factory.
- Keep `packagesRequiringDocumentation` set to the nested package `tower-backend-lambda`.
  TypeDoc otherwise silently skips its missing comments.
  `scripts/typedoc-validation.mjs` additionally checks members nested inside parameter types
  and index-signature parameters, plus source-less declarations skipped by built-in validation
  (including synthetic constructors and mapped return properties).
  Synthetic members inherit ownership from the nearest source-backed symbol;
  never skip an external symbol to reach a project-owned ancestor.
  Document index keys with `@param key` on the index signature's comment.
  Inline callback/constructor types use their containing parameter or property comment;
  their own arguments still need comments.
  Normalize inline constructor comments at converter resolve-end;
  the application validation event runs after TypeDoc's built-in validation.
  Locate anonymous constructors with `makeRecursiveVisitor` through union/array/tuple wrappers,
  without entering other declarations or following named references.
  For wrapped constructors, document arguments on the inner constructor type;
  TypeDoc does not distribute the outer owner's `@param` tags through wrappers.
- Keep the reference source-only: `readme` must be `"none"` and `projectDocuments` must be empty.
  Configured Markdown inputs, including staged documents and README autodiscovery, are rejected.
  Check at `Application.EVENT_BOOTSTRAP_END`, after TypeDoc reloads options but before file loading.
  Throw on invalid configuration; logging alone does not stop event dispatch.
  This also blocks recursive frontmatter `children`, which bypass `processDocumentTags`.
- File includes (`{@include ...}` and `{@includeCode ...}`) and `@document` tags are rejected before reading targets.
  Write documentation inline rather than reading files outside the staged inputs.
  Keep the include guard at TypeDoc's shared `includePlugin.checkIncludeTagsParts` boundary:
  creation-event guards and validation run too late.
  Guard `@document` at `converter.processDocumentTags`, before it loads documents or recursive children.
- Local media copying is disabled, even for staged assets.
  Validation rejects `project.files.getMediaPaths()` before Markdown rendering can copy files,
  including paths escaping through the installed-tooling symlink.
  Links to rendered declarations and external URLs remain supported.
  Run the file-import and media regressions when upgrading TypeDoc or its Markdown plugin.
