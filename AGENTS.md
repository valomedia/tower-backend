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
