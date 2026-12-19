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
- `npm run docs` validates comments and regenerates the reference.
  `npm run docs:check` installs source dependencies and checks freshness without modifying generated pages.
  `npm run check` runs that check in CI, separately from lint and unit tests.
  These commands need no Docker, SAM, or cloud credentials.
- The hook documents the Git index, not the working tree, and stages generated `docs/api` changes.
  It preserves existing unstaged or untracked documentation edits in the working tree.
  Stage source and documentation configuration changes together, then commit without path arguments.
- Keep each handler's full doc-comment on its exported destructuring binding;
  do not duplicate it on the factory-local implementation.
  TypeDoc renders the export, not the implementation inside the factory.
- Use TypeDoc's built-in `notDocumented` validation with warnings treated as errors.
  Keep `packagesRequiringDocumentation` set to the nested package `tower-backend-lambda`;
  TypeDoc otherwise silently skips its missing comments.
  Do not add custom validation plugins or restore the removed documentation-test framework.
- Keep the reference source-only: `readme` is `"none"`, with no `projectDocuments`.
  Write documentation inline and avoid private local file references.
- CI checks the PR merged with `main`.
  After incorporating changes from `main`, regenerate the reference and run `npm run check`
  so generated pages match the integrated source.
