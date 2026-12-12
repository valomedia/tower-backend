# AGENTS.md - tower-backend-lambda

## Scope

- Applies to `src/`.
- Lamda handlers for the AWS SAM backend for Tower.

## Local Architecture

- `handlers.ts` defines and exports the Lambda handlers
- `local.ts` mocks for local testing
- `dependencies.ts` injects dependencies
- `*.test.ts` unit tests
