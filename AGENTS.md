# AGENTS.md – Tower Backend

## Project Overview

This repository is the AWS SAM backend for Tower.
The Lambda source is TypeScript under `src/`,
and the infrastructure template is `template.yaml`.

Runtime resources include API Gateway, Lambda, DynamoDB, S3, SES,
and Azure Communication Services integration.

## Layout

- `src/handlers.ts` defines and exports the Lambda handlers
  in an immediately invoked function expression with injected dependencies;
  `src/dependencies.ts` selects cloud services or the gated mocks in `src/local.ts`.
- `src/helpers.ts` and `src/types.ts` contain shared helper logic and data shapes.
- `src/**/*.test.ts` contains Node test-runner unit tests beside the modules they test.
- `tests/integration/` contains HTTP tests against the full local development stack.
- `template.yaml` defines the SAM application and handler wiring.
- `compose.yaml` defines the storage containers of the local development server.
- `scripts/` contains root orchestration scripts for build, test, clean, and deploy.
- `config/paths.js` and `config/env.js` centralize script paths and env-file loading.
- `build/` and `build-test/` are generated outputs and must not be hand-edited.

## Dependency Model

There are two npm projects:

- The repository root contains orchestration dependencies used by `scripts/`.
- `src/package.json` contains Lambda runtime dependencies and TypeScript/test dependencies.

Run root commands from the repository root.
The root test and build scripts install dependencies in `src/` as needed.
Do not move Lambda dependencies into the root package unless the runtime/build layout changes too.

## Common Commands

- `npm ci` installs the root script dependencies.
- `npm test` installs `src` dependencies, compiles tests with `src/tsconfig.test.json`,
  and runs `node --test` against `build-test/unit/`, never integration tests.
- `npm run test:integration` starts the local server, compiles `tsconfig.integration.json`,
  and runs serial Node tests from `build-test/integration/`, then awaits server cleanup.
  Requires Docker with Compose and SAM; stop any existing local server first.
  To typecheck without Docker/SAM after installing `src` dependencies:
  `node src/node_modules/typescript/bin/tsc -p tsconfig.integration.json --noEmit`.
- `npm run lint` installs `src` dependencies and runs ESLint against source and integration TypeScript.
- `npm run build` installs `src` dependencies,
  prepares production dependencies in `build/`,
  and compiles `src/handlers.ts` using the root `tsconfig.json`.
- `npm run clean` empties `build/`.
- `npm run deploy -- --config development` deploys the development configuration.
- `npm run deploy -- --config production` deploys the production configuration.

Before handing off code changes, run at least `npm test` and `npm run build`
when the change can affect TypeScript, tests, handlers, package files, or the SAM template.

## TypeScript and JavaScript Conventions

- TypeScript is compiled with `strict`, `noImplicitAny`, `moduleResolution: node16`,
  and `module: node16`.
- Keep Lambda source in `src/` as TypeScript modules using existing import style.
- Keep root/config/scripts code as CommonJS JavaScript.
- Preserve the existing API Gateway proxy response shape returned by `response()`.
- Prefer small helper functions in `src/helpers.ts` for behavior that can be tested without AWS services.
- Use AWS SDK v3 command/client patterns consistently with the existing handlers.

## Configuration and Secrets

Tracked `.env`, `.env.development`, and `.env.production` files provide default configuration values.
Local overrides use `.env.local`, `.env.<config>.local`, `.secrets`,
and `.secrets.<config>`, which are ignored by git.

Never commit secrets, access keys, or deployment-only local configuration.
Do not read or print secret files unless the task explicitly requires it.

## Local Development

- `npm start` builds the handlers and starts `sam local start-api` on the unmodified `template.yaml`
  with disposable DynamoDB Local and S3Mock containers from `compose.yaml`.
  It requires Docker with Compose and SAM; it does not deploy resources.
- `scripts/local.js` owns startup, cleanup, and the browser adapter; it has no configuration.
  Do not generate or rewrite a template: pass local values with `--parameter-overrides`,
  or through SAM's environment, which overrides same-named function variables.
  Derive routes and table schemas from `template.yaml`; do not maintain a second copy.
  SAM resolves a table's `!Ref` to its logical ID, so that is the local table name.
- The adapter supplies the Basic challenge SAM omits on gateway errors and owns CORS:
  it echoes the request's origin and requested headers, since credentialed requests forbid `*`.
  It also strips the `/api` prefix tower-staff uses; SAM serves the routes at the root.
  Point browsers at the adapter (3002), not internal SAM (3003).
  Keep routing and authorization in SAM.
- `compose.yaml` owns the storage containers, their health checks, the `tower-local` network, and the bucket.
  `src/local.ts` hardcodes the matching endpoints (`dynamodb:8000`, `127.0.0.1:4569`); change them together.
  Compose reads `.env` by default, so the launcher passes an empty `--env-file`.
  Never load deployment env/secrets files in the local launcher.
- SDK bootstrap requests need `throwOnRequestTimeout: true`;
  Smithy's `requestTimeout` otherwise only warns.
- Local mode is `AWS_SAM_LOCAL=true`, which SAM sets in every local container:
  every `sam local` run uses the mocks and accepts any password.
  Select dependencies before creating clients; keep local-mode branches out of application handlers.
  Keep cloud-service mocks and local-only variables out of the deployment template.
  The launcher gives SAM dummy AWS credentials so that functions never receive real ones.
- Local functions use the Docker host's architecture through the `Architecture` parameter.
  The emulated runtime needs more than `MemorySize` to initialise and is killed on Apple silicon.
- `.devcontainer/docker/devcontainer.json` is the opt-in Docker-in-Docker configuration.
  It is privileged and forwards 3002 and 4569; presigned image URLs need 4569 on the same host port.
  SAM bind-mounts `build/` by path, so it must share a filesystem with its Docker daemon.
  Do not go back to the host socket: that needs path mapping, which breaks for volume-backed workspaces
  and mounts an empty `/var/task`, so every invocation fails with 500.
  The feature's named volumes survive rebuilds; `onCreateCommand` prunes the nested daemon on each one.
  Keep Docker access out of the standard devcontainer.
- Keep SAM API/runtime and storage ports on loopback.
- Outside the devcontainer the Docker daemon is shared.
  Cleanup removes only the compose project and SAM Lambda containers attached to its network.
  Never remove unrelated containers or prune shared Docker resources.
- `npm run test:integration` exercises the adapter, SAM routing/authorization, handlers,
  DynamoDB Local, and S3Mock; it does not contact real ACS or send email.
  CI installs SAM and runs it through the existing reusable workflow's integration inputs.
  Keep queue scenarios serial and renew between cold invocations: requests expire after 30 seconds.
  Never overlap keepalive with begin/cancel, because renewal can recreate a removed request.
  Poll read assertions for eventual consistency, not non-idempotent writes.
- SAM CLI 1.171.0 turns authorizer `Unauthorized` rejections into HTTP 502 instead of API Gateway's 401.
  Malformed-token rejection is covered in `src/local.test.ts`;
  integration tests retain strict missing-header 401 and valid-Basic principal checks.
  Do not accept 5xx responses or change production authentication to accommodate this emulator limitation.

## Deployment Safety

Deployment requires authenticated `aws` and `sam` CLIs and can change AWS resources.
Do not run `npm run deploy`, `sam deploy`, or equivalent deployment commands
unless the user explicitly asks for a deployment.

The deployment script packages the application into the configured S3 bucket
and deploys the CloudFormation stack named by the environment configuration.

## Generated Files and Artifacts

Do not hand-edit or commit generated output under:

- `build/`
- `build-test/`
- `node_modules/`
- `src/node_modules/`

Package-lock files are source files for reproducible installs.
Update the root lockfile with root dependency changes,
and update `src/package-lock.json` with Lambda dependency or test dependency changes.
